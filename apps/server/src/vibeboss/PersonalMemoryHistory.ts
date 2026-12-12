// oxlint-disable effecttsgo/node-builtin-import -- stable restore receipts and local snapshot IDs.
import * as NodeCrypto from "node:crypto";
import { VibeBossError, VibeBossPersonalMemoryRecord } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { atomic } from "./RulesVersions.ts";

const keep = 500;
const Stored = Schema.Struct({
  ...VibeBossPersonalMemoryRecord.fields,
  snapshot: Schema.optionalKey(Schema.Boolean),
});
type Stored = typeof Stored.Type;
export type Change = Pick<
  Stored,
  "author" | "source" | "action" | "restoredFromId" | "threadId" | "conversations"
>;
const decodeEntry = Schema.decodeUnknownOption(Schema.fromJsonString(Stored));
const encodeEntry = Schema.encodeSync(Schema.fromJsonString(Stored));
const Sync = Schema.Struct({
  key: Schema.String,
  meta: Schema.optionalKey(
    Schema.Struct({
      lastTidyAt: Schema.String,
      watermark: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type PendingSync = typeof Sync.Type;
const Pending = Schema.Struct({
  sync: Schema.optionalKey(Sync),
  versions: Schema.Array(Schema.Struct({ entry: Stored, body: Schema.String })),
  revision: Schema.String,
});
const pendingCodec = Schema.fromJsonString(Pending);
const ioError = (cause: unknown) =>
  new VibeBossError({ detail: "无法读写个人记忆版本记录。", cause });
const missing = () => new VibeBossError({ detail: "找不到这一版个人记忆的正文。" });

const locations = Effect.fn("PersonalMemoryHistory.locations")(function* (root: string) {
  const path = yield* Path.Path;
  return {
    log: path.join(root, "personal-memory.jsonl"),
    bodies: path.join(root, "personal-memory-history"),
    pending: path.join(root, "personal-memory.pending.json"),
  };
});

export const readLog = Effect.fn("PersonalMemoryHistory.readLog")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const { log } = yield* locations(root);
  if (!(yield* fs.exists(log).pipe(Effect.mapError(ioError)))) return [];
  const text = yield* fs.readFileString(log).pipe(Effect.mapError(ioError));
  return text
    .split("\n")
    .flatMap((line) => {
      const decoded = decodeEntry(line);
      return decoded._tag === "Some" ? [decoded.value] : [];
    })
    .reverse();
});

export function diffLines(before: string, after: string) {
  const lines = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const old = lines(before),
    next = lines(after);
  const existed = new Set(old),
    exists = new Set(next);
  return {
    added: next.filter((line) => !existed.has(line)),
    removed: old.filter((line) => !exists.has(line)),
  };
}

export const prepare = Effect.fn("PersonalMemoryHistory.prepare")(function* (
  root: string,
  before: string,
  after: string,
  revision: string,
  change: Change,
  sync?: PendingSync,
) {
  const at = DateTime.formatIso(yield* DateTime.now);
  const entry = { ...change, id: revision, at, snapshot: true, ...diffLines(before, after) };
  const versions: Array<{ entry: Stored; body: string }> = [];
  if (before !== "" && !(yield* readLog(root)).some((item) => item.snapshot)) {
    versions.push({
      entry: {
        author: "user",
        source: "",
        action: "baseline",
        at,
        id: NodeCrypto.randomUUID(),
        snapshot: true,
        added: [],
        removed: [],
      },
      body: before,
    });
  }
  versions.push({ entry, body: after });
  yield* atomic(
    (yield* locations(root)).pending,
    yield* Schema.encodeEffect(pendingCodec)({
      revision,
      versions,
      ...(sync ? { sync } : {}),
    }).pipe(Effect.mapError(ioError)),
  );
});

const bodyNames = Effect.fn("PersonalMemoryHistory.bodyNames")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.exists(dir).pipe(Effect.mapError(ioError)))
    ? yield* fs.readDirectory(dir).pipe(Effect.mapError(ioError))
    : [];
});
const filename = (id: string) => id + ".md";
const isBodyName = (name: string) => /^(?:[0-9a-f-]{36}|[0-9a-f]{64})\.md$/.test(name);

// Only the revision stored atomically with the config can publish the prepared snapshots.
// Keep the intent until the bodies, log and retention cleanup all succeed.
export const finish = Effect.fn("PersonalMemoryHistory.finish")(function* (
  root: string,
  revision: string,
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const { pending, bodies, log } = yield* locations(root);
  if (!(yield* fs.exists(pending).pipe(Effect.mapError(ioError)))) return;
  const transaction = yield* fs
    .readFileString(pending)
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(pendingCodec)), Effect.mapError(ioError));
  if (transaction.revision === revision && transaction.versions.length) {
    for (const { entry, body } of transaction.versions) {
      if (!isBodyName(filename(entry.id))) return yield* missing();
      yield* atomic(path.join(bodies, filename(entry.id)), body);
    }
    const fresh = transaction.versions.map(({ entry }) => entry).reverse();
    const seen = new Set(fresh.map((entry) => entry.id));
    const retained = [
      ...fresh,
      ...(yield* readLog(root)).filter((entry) => !seen.has(entry.id)),
    ].slice(0, keep);
    yield* atomic(
      log,
      retained
        .toReversed()
        .map((entry) => encodeEntry(entry))
        .join("\n") + "\n",
    );
    const names = new Set(
      retained.filter((entry) => entry.snapshot).map((entry) => filename(entry.id)),
    );
    for (const name of yield* bodyNames(bodies)) {
      if (isBodyName(name) && !names.has(name))
        yield* fs.remove(path.join(bodies, name)).pipe(Effect.mapError(ioError));
    }
    if (transaction.sync) {
      yield* atomic(
        pending,
        yield* Schema.encodeEffect(pendingCodec)({ ...transaction, versions: [] }).pipe(
          Effect.mapError(ioError),
        ),
      );
    }
  }
  if (transaction.revision === revision && transaction.sync) return transaction.sync;
  yield* fs.remove(pending).pipe(Effect.mapError(ioError));
});

export const synced = Effect.fn("PersonalMemoryHistory.synced")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove((yield* locations(root)).pending).pipe(Effect.mapError(ioError));
});

export const list = Effect.fn("PersonalMemoryHistory.list")(function* (
  root: string,
  limit: number,
) {
  const { bodies } = yield* locations(root);
  const names = new Set(yield* bodyNames(bodies));
  return (yield* readLog(root)).slice(0, limit).map(({ snapshot, ...entry }) => ({
    ...entry,
    canRestore: snapshot === true && names.has(filename(entry.id)),
  }));
});

export const body = Effect.fn("PersonalMemoryHistory.body")(function* (root: string, id: string) {
  if (
    !isBodyName(filename(id)) ||
    !(yield* readLog(root)).some((entry) => entry.id === id && entry.snapshot)
  )
    return yield* missing();
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  return yield* fs
    .readFileString(path.join((yield* locations(root)).bodies, filename(id)))
    .pipe(Effect.mapError(missing));
});
