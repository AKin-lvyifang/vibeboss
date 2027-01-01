import { sha256, sha512 } from "@noble/hashes/sha2";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

interface Archive {
  readonly url: string;
  readonly path: string;
  readonly checksum: string | undefined;
  readonly maxBytes: number;
  readonly resumeInterrupted?: boolean;
  readonly fallbackUrl?: string;
  readonly exactBytes?: number | null;
  /** null keeps the per-request and idle deadlines but allows a continuously progressing transfer. */
  readonly timeout: Duration.Input | null;
  readonly progress?: (bytes: number, total: number | null) => Effect.Effect<void>;
}

class DownloadError extends Schema.TaggedError<DownloadError>()("AgentDownloadError", {
  reason: Schema.Literals(["network", "size", "checksum"]),
  interruptedBody: Schema.optional(Schema.Literals(["dropped", "stalled"])),
  cause: Schema.optional(Schema.Defect()),
}) {}

// Only public, canonical release paths. Never forward a query, fragment, or embedded credentials.
const githubAsset =
  /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/download\/([\w.+-]+)\/([\w.+-]+)$/u;
const release = Schema.Struct({
  tag_name: Schema.String,
  assets: Schema.Array(
    Schema.Struct({ name: Schema.String, digest: Schema.optional(Schema.NullOr(Schema.String)) }),
  ),
});

function alternatives(url: string) {
  const parsed = URL.parse(url);
  if (!parsed || parsed.username || parsed.password || /[?#]/u.test(url)) return [];
  if (githubAsset.test(url)) return ["https://gh-proxy.org/" + url, "https://gh-proxy.com/" + url];
  if (url.startsWith("https://storage.googleapis.com/antigravity-public/")) {
    return [
      url.replace("storage.googleapis.com", "storage-download.googleapis.com"),
      url.replace(
        "storage.googleapis.com/antigravity-public",
        "antigravity-public.storage.googleapis.com",
      ),
    ];
  }
  if (url.startsWith("https://registry.npmmirror.com/")) {
    return [url.replace("registry.npmmirror.com", "registry.npmjs.org")];
  }
  return [];
}

export const makeAgentDownload = Effect.fn("AgentDownload.make")(function* () {
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const fs = yield* FileSystem.FileSystem;

  const officialDigest = Effect.fn("AgentDownload.officialDigest")(
    function* (url: string) {
      const match = githubAsset.exec(url);
      if (!match) return undefined;
      const [, repo, tag, file] = match;
      const response = yield* http
        .get(`https://api.github.com/repos/${repo}/releases/tags/${tag}`)
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
      const data = yield* response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(release)));
      if (data.tag_name !== tag) return undefined;
      const digest = data.assets.find((asset) => asset.name === file)?.digest;
      return digest?.match(/^sha256:([\da-f]{64})$/iu)?.[1];
    },
    Effect.scoped,
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() => undefined),
  );

  const attempt = Effect.fn("AgentDownload.attempt")(function* (
    archive: Archive,
    url: string,
    checksum: string | undefined,
    canSwitch: Effect.Effect<boolean> | undefined,
    resumeFrom: number,
  ) {
    const response = yield* http
      .get(url, resumeFrom > 0 ? { headers: { range: `bytes=${resumeFrom}-` } } : undefined)
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.timeout("12 seconds"),
        Effect.mapError((cause) => new DownloadError({ reason: "network", cause })),
      );
    if (response.headers["content-type"]?.toLowerCase().includes("text/html")) {
      return yield* new DownloadError({ reason: "network" });
    }
    const resumed = response.status === 206;
    if (
      resumed &&
      (!resumeFrom || !response.headers["content-range"]?.startsWith(`bytes ${resumeFrom}-`))
    ) {
      return yield* new DownloadError({ reason: "network" });
    }
    const offset = resumed ? resumeFrom : 0;
    const length = Number(response.headers["content-length"]) + offset;
    const total =
      archive.exactBytes ??
      (Number.isSafeInteger(length) && length > 0 && length <= archive.maxBytes ? length : null);
    const hash = checksum?.length === 128 ? sha512.create() : sha256.create();
    let bytes = offset;
    const start = yield* Clock.currentTimeMillis;
    let last = start;
    if (archive.progress) yield* archive.progress(offset, total);
    yield* response.stream.pipe(
      Stream.mapError(
        (cause) => new DownloadError({ reason: "network", cause, interruptedBody: "dropped" }),
      ),
      Stream.timeoutOrElse({
        duration: "20 seconds",
        orElse: () =>
          Stream.fail(new DownloadError({ reason: "network", interruptedBody: "stalled" })),
      }),
      Stream.tap((chunk) =>
        Effect.gen(function* () {
          const firstChunk = bytes === offset && chunk.byteLength > 0;
          bytes += chunk.byteLength;
          if (bytes > archive.maxBytes) return yield* new DownloadError({ reason: "size" });
          if (!resumed) hash.update(chunk);
          const now = yield* Clock.currentTimeMillis;
          // Switch only during a slow start. Do not discard a nearly completed download.
          if (
            canSwitch &&
            now - start >= 20_000 &&
            bytes < 2 * 1024 * 1024 &&
            (!total || bytes < total / 4) &&
            (yield* canSwitch)
          ) {
            return yield* new DownloadError({ reason: "network", interruptedBody: "stalled" });
          }
          if (
            archive.progress &&
            ((archive.resumeInterrupted && firstChunk) || now - last >= 250 || bytes === total)
          ) {
            last = now;
            yield* archive.progress(bytes, total);
          }
        }),
      ),
      Stream.run(fs.sink(archive.path, { flag: resumed ? "a" : "w", mode: 0o600 })),
    );
    if (resumed && checksum) {
      yield* fs
        .stream(archive.path)
        .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))));
    }
    if (
      bytes === 0 ||
      (archive.exactBytes != null && bytes !== archive.exactBytes) ||
      (checksum !== undefined && Hex.encode(hash.digest()) !== checksum.toLowerCase())
    ) {
      return yield* new DownloadError({ reason: "checksum" });
    }
  }, Effect.scoped);

  return Effect.fn("AgentDownload.download")(
    function* (archive: Archive) {
      const backups =
        archive.fallbackUrl && archive.checksum ? [archive.fallbackUrl] : alternatives(archive.url);
      const scope = yield* Effect.scope;
      let checksum = archive.checksum;
      let lookup: Fiber.Fiber<string | undefined> | undefined;
      const canSwitch = Effect.gen(function* () {
        if (checksum) return true;
        if (!githubAsset.test(archive.url)) return false;
        // Keep consuming the original stream while GitHub looks up the digest.
        lookup ??= yield* Effect.forkIn(officialDigest(archive.url), scope);
        const result = lookup.pollUnsafe();
        return result?._tag === "Success" && result.value !== undefined;
      });
      let previous: DownloadError | undefined;
      // All mirrors of a pinned asset share the same digest. Keep only bytes written to disk.
      let offset = 0;
      for (const [index, url] of [archive.url, ...backups].entries()) {
        if (index > 0 && !checksum) {
          if (lookup) checksum = yield* Fiber.join(lookup);
          checksum ??= yield* officialDigest(archive.url);
          if (!checksum) break;
        }
        let stalls = 0;
        while (true) {
          const result = yield* attempt(
            archive,
            url,
            checksum,
            archive.timeout !== null && index < backups.length ? canSwitch : undefined,
            offset,
          ).pipe(Effect.result);
          if (result._tag === "Success") return;
          if (result.failure._tag !== "AgentDownloadError") return yield* result.failure;
          previous = result.failure;
          if (previous.reason !== "network") offset = 0;
          if (!archive.resumeInterrupted || !checksum || !previous.interruptedBody) break;
          const size = Number((yield* fs.stat(archive.path)).size);
          stalls = size > offset ? 0 : stalls + 1;
          offset = size;
          if (stalls > 3 || (previous.interruptedBody === "stalled" && index < backups.length))
            break;
          if (stalls) yield* Effect.sleep(Duration.seconds(2 ** stalls - 1));
        }
      }
      return yield* previous ?? new DownloadError({ reason: "network" });
    },
    (effect, archive) =>
      archive.timeout === null
        ? Effect.scoped(effect)
        : effect.pipe(
            Effect.scoped,
            Effect.timeoutOrElse({
              duration: archive.timeout,
              orElse: () => Effect.fail(new DownloadError({ reason: "network" })),
            }),
          ),
  );
});
