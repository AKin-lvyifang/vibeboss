import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeStream from "@effect/platform-node/NodeStream";
import {
  MARKET_MAX_ZIP_BYTES,
  MarketError,
  MarketIndex,
  type MarketPackage,
  type MarketSkill,
} from "@t3tools/contracts/vibebossMarket";
import { SYNC_SKILL_MAX_BYTES } from "@t3tools/contracts/vibebossSync";
import { makeAgentDownload } from "@t3tools/shared/VibeBossAgentDownload";
import * as Config from "effect/Config";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../config.ts";
import { openZipArchive } from "../zipArchive.ts";
import { atomic } from "./RulesVersions.ts";
import { json, now } from "./SyncStore.ts";
import { validPath, type Package } from "./SkillMarketFiles.ts";

const unavailable = new MarketError({ reason: "offline" });
const bad = new MarketError({ reason: "bad_package" });
const missing = new MarketError({ reason: "not_found" });
const writeFailed = new MarketError({ reason: "write_failed" });
const installedIndex = Schema.Struct({
  url: Schema.String,
  checkedAt: Schema.String,
  etag: Schema.NullOr(Schema.String),
  index: MarketIndex,
});
type Snapshot = typeof installedIndex.Type;
const readIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(MarketIndex));
const readSnapshot = Schema.decodeUnknownEffect(Schema.fromJsonString(installedIndex));
const defaultUrl = "https://vibeboss.io/data/skills/index.json";

const unpack = Effect.fn("SkillMarket.unpack")(function* (file: string, spec: MarketPackage) {
  const archive = yield* openZipArchive(file, () => bad);
  if (archive.entryCount !== spec.files || spec.unpackedBytes > SYNC_SKILL_MAX_BYTES)
    return yield* bad;
  const files = new Map<string, Uint8Array>();
  const seen = new Set<string>();
  let bytes = 0;
  for (;;) {
    const entry = yield* archive.next;
    if (!entry) break;
    const name = entry.fileName;
    const key = name.normalize("NFC").toLowerCase();
    const type = (entry.externalFileAttributes >>> 16) & 0o170000;
    bytes += entry.uncompressedSize;
    if (
      bytes > spec.unpackedBytes ||
      seen.has(key) ||
      !validPath(name) ||
      (type !== 0 && type !== 0o100000) ||
      (entry.generalPurposeBitFlag & 1) !== 0 ||
      ![0, 8].includes(entry.compressionMethod)
    )
      return yield* bad;
    seen.add(key);
    const stream = yield* archive.streamEntry(entry);
    const chunks = yield* NodeStream.fromReadable<Uint8Array, MarketError>({
      evaluate: () => stream,
      onError: () => bad,
    }).pipe(Stream.runCollect);
    const data = Buffer.concat(chunks);
    if (data.length !== entry.uncompressedSize) return yield* bad;
    files.set(name, data);
  }
  if (files.size !== spec.files || bytes !== spec.unpackedBytes || !files.has("SKILL.md"))
    return yield* bad;
  return files;
}, Effect.scoped);

export const archives = (skill: MarketSkill) =>
  skill.via === "zip" ? [skill] : skill.via === "bundle" ? skill.members : [];

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const http = yield* HttpClient.HttpClient;
  const client = HttpClient.withScope(http);
  const download = yield* makeAgentDownload();
  const fs = yield* FileSystem.FileSystem;
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;
  const url = yield* Config.String("VIBEBOSS_SKILL_MARKET_URL").pipe(
    Effect.orElseSucceed(() => defaultUrl),
  );
  const env = yield* HostProcess.Environment;
  const feed = yield* Effect.cached(
    Effect.gen(function* () {
      const api = yield* Effect.promise(() => import("./CommunityFeed.ts"));
      const read = yield* api.make.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HttpClient.HttpClient, http),
      );
      return { ...api, ...api.config(env, "skill"), read };
    }),
  );
  const root = path.join(config.stateDir, "vibeboss", "market");
  const indexFile = path.join(root, "index.json"),
    packages = path.join(root, "packages");
  const lock = (yield* Semaphore.make(1)).withPermits(1);
  let cache: Snapshot | undefined;
  let offline = false;
  const initialize = yield* Effect.cached(
    Effect.gen(function* () {
      const prior = yield* fs.readFileString(indexFile).pipe(
        Effect.flatMap(readSnapshot),
        Effect.orElseSucceed(() => undefined),
      );
      if (prior?.url === url) cache = prior;
    }),
  );
  // The first archive request starts a fresh process-local cache without delaying app startup.
  const prepare = yield* Effect.cached(
    fs.remove(packages, { recursive: true, force: true }).pipe(
      Effect.andThen(fs.makeDirectory(packages, { recursive: true })),
      Effect.mapError(() => writeFailed),
    ),
  );
  const refresh = Effect.fn("SkillMarket.refresh")(
    function* (prior: Snapshot | undefined) {
      const response = yield* client.get(url, {
        headers: prior?.etag && !(yield* feed).key ? { "if-none-match": prior.etag } : {},
      });
      const checkedAt = yield* now;
      if (response.status === 304 && prior) return { ...prior, checkedAt };
      if (response.status !== 200) return yield* unavailable;
      const api = yield* feed;
      const base = yield* readIndex(
        yield* api.verified(yield* response.text, api.official, "skill"),
      );
      if (api.official && base.skills.some((s) => s.label === "community" || s.distribution))
        return yield* bad;
      const extra = yield* api.read("skill");
      const index = extra ? api.mergeSkills(base, extra.catalog) : base;
      return { url, index, checkedAt, etag: api.key ? null : (response.headers.etag ?? null) };
    },
    Effect.scoped,
    Effect.timeout("10 seconds"),
  );
  const snapshot = Effect.fn("SkillMarket.snapshot")(function* (force: boolean, localOnly = false) {
    yield* initialize;
    if (localOnly || (cache && !force)) return { cache, offline };
    return yield* lock(
      Effect.gen(function* () {
        if (cache && !force) return { cache, offline };
        const fresh = yield* Effect.result(refresh(cache));
        if (fresh._tag === "Failure") {
          offline = true;
          if (!cache) return yield* unavailable;
        } else {
          const data = fresh.success;
          yield* atomic(indexFile, json(data)).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.mapError(() => writeFailed),
          );
          cache = data;
          offline = false;
        }
        return { cache, offline };
      }),
    );
  });
  const load = Effect.fn("SkillMarket.load")(function* (
    base: string,
    folder: string,
    pkg: MarketPackage,
  ) {
    const origin = URL.parse(base, url);
    if (!origin || !validPath(folder)) return yield* bad;
    const file = path.join(packages, pkg.sha256 + ".zip");
    yield* prepare;
    if (yield* fs.exists(file).pipe(Effect.mapError(() => writeFailed))) {
      const data = yield* fs.readFile(file).pipe(Effect.mapError(() => writeFailed));
      if (
        data.length === pkg.bytes &&
        (yield* digest.digestHex(Digest.sha256, data)) === pkg.sha256
      )
        return yield* unpack(file, pkg);
      yield* fs.remove(file, { force: true }).pipe(Effect.mapError(() => writeFailed));
    }
    const tmp = yield* fs
      .makeTempFileScoped({ directory: packages, suffix: ".tmp" })
      .pipe(Effect.mapError(() => writeFailed));
    yield* download({
      url: new URL(folder + "/" + pkg.sha256 + ".zip", origin).href,
      path: tmp,
      checksum: pkg.sha256,
      exactBytes: pkg.bytes,
      maxBytes: MARKET_MAX_ZIP_BYTES,
      timeout: "60 seconds",
    }).pipe(
      Effect.mapError((e) =>
        e._tag !== "AgentDownloadError" ? writeFailed : e.reason === "network" ? unavailable : bad,
      ),
    );
    const files = yield* unpack(tmp, pkg);
    yield* fs.rename(tmp, file).pipe(Effect.mapError(() => writeFailed));
    return files;
  }, Effect.scoped);
  const fetchPackages = Effect.fn("SkillMarket.fetchPackages")(function* (
    index: MarketIndex,
    skill: MarketSkill,
    memberId?: string,
  ) {
    const base = skill.distribution === "community" ? (yield* feed).root : index.packageBase;
    const selected = archives(skill).filter((m) => memberId === undefined || m.id === memberId);
    if (!selected.length) return yield* missing;
    const files = yield* Effect.forEach(
      selected,
      (m) =>
        load(base, m.folder, m.package).pipe(
          Effect.map((data): Package => ({
            folder: m.folder,
            sha256: m.package.sha256,
            ...(m.legacyVersion ? { legacyVersion: m.legacyVersion } : {}),
            displayVersion: skill.displayVersion ?? skill.updatedAt,
            files: data,
          })),
        ),
      { concurrency: 4 },
    );
    return { skill, files };
  });
  const get = Effect.fn("SkillMarket.get")(function* (
    index: MarketIndex,
    skill: MarketSkill,
    memberId?: string,
  ) {
    const result = yield* Effect.result(fetchPackages(index, skill, memberId));
    if (result._tag === "Success") return result.success;
    if (result.failure.reason !== "offline") return yield* result.failure;
    const fresh = (yield* snapshot(true)).cache;
    const updated = fresh?.index.skills.find((s) => s.id === skill.id);
    if (!fresh || !updated) return yield* missing;
    if (
      index.packageBase === fresh.index.packageBase &&
      archives(skill)
        .map((m) => m.package.sha256)
        .join() ===
        archives(updated)
          .map((m) => m.package.sha256)
          .join()
    )
      return yield* unavailable;
    return yield* fetchPackages(fresh.index, updated, memberId);
  });
  return { snapshot, get };
});
