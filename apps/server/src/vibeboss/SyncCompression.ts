import * as NodeZlib from "node:zlib";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { failure } from "./SyncFiles.ts";
import { json } from "./SyncStore.ts";

// Use an explicit media type so the HTTP client cannot decompress a reply
// before we enforce the same limit on both the wire bytes and the JSON.
export const gzipType = "application/gzip";
const limit = 16 * 1024 * 1024;
const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const invalid = () => failure("invalid_request");

export const compress = (body: unknown) =>
  Effect.callback<Uint8Array, ReturnType<typeof invalid>>((resume) => {
    NodeZlib.gzip(json(body), (error, bytes) =>
      resume(error ? Effect.fail(invalid()) : Effect.succeed(bytes)),
    );
  });

// Keep the read metrics on the peer endpoint or outgoing request span.
export const readManifest = Effect.fnUntraced(function* <E>(
  source: Stream.Stream<Uint8Array, E>,
  direction: "request" | "response",
) {
  const start = yield* Clock.currentTimeMillis;
  let received = 0;
  const chunks = yield* source.pipe(
    Stream.tap((chunk) => {
      received += chunk.length;
      return received > limit ? Effect.fail(invalid()) : Effect.void;
    }),
    Stream.runCollect,
    Effect.timeout("30 seconds"),
    Effect.ensuring(
      Effect.gen(function* () {
        yield* Effect.annotateCurrentSpan({
          ["sync." + direction + "Bytes"]: received,
          "sync.bodyReadMs": (yield* Clock.currentTimeMillis) - start,
        });
      }),
    ),
    Effect.mapError(invalid),
  );
  return Buffer.concat(chunks);
});

export const parseManifest = Effect.fnUntraced(function* (body: Buffer, gzip: boolean) {
  const decoded = gzip
    ? yield* Effect.callback<Buffer, ReturnType<typeof invalid>>((resume) => {
        NodeZlib.gunzip(body, { maxOutputLength: limit }, (error, bytes) =>
          resume(error ? Effect.fail(invalid()) : Effect.succeed(bytes)),
        );
      })
    : body;
  return yield* parse(decoded.toString("utf8")).pipe(Effect.mapError(invalid));
});
