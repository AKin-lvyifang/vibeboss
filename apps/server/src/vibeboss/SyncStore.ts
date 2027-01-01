// oxlint-disable effecttsgo/node-builtin-import -- random local record identifiers.
import * as NodeCrypto from "node:crypto";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SyncError, SyncHistory, SyncState, syncPeer } from "@t3tools/contracts/vibebossSync";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { hashOf } from "./ProjectMemory.ts";
import { atomic } from "./RulesVersions.ts";
import { itemKey, type Entry } from "./SyncModel.ts";

export const id = () => NodeCrypto.randomUUID() as string;
export const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const manifest = syncPeer.check.request.members[1].fields.inventory.fields;
const Persisted = Schema.Struct({
  group: manifest.group,
  clockOffset: Schema.optionalKey(Schema.Number),
  merge: manifest.merge,
  lastMerge: SyncState.fields.lastMerge,
  seen: Schema.Array(Schema.String),
  participants: Schema.optionalKey(Schema.Array(EnvironmentId)),
  known: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
});
export type Persisted = typeof Persisted.Type;
const decodeSettings = Schema.decodeUnknownEffect(Schema.fromJsonString(Persisted));
const decodeEntry = Schema.decodeUnknownEffect(Schema.fromJsonString(manifest.entries.value));
const decodeRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SyncHistory.fields.entries.value),
);
type RecordLine = SyncHistory["entries"][number];
interface StoredRecord {
  record: string;
  entry: string | null;
}
export type Cached = { entry: Entry; modified: string | null };
export const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

export const bindPeerSession = (sql: SqlClient.SqlClient) =>
  Effect.fn("Sync.register")(function* (
    session: string,
    environmentId: EnvironmentId,
    initial: boolean,
  ) {
    const key = "session:" + session;
    if (initial)
      yield* sql`INSERT OR IGNORE INTO vibeboss_sync_group(key,value) VALUES (${key},${environmentId})`;
    const [bound] = yield* sql<{
      value: string;
    }>`SELECT value FROM vibeboss_sync_group WHERE key=${key}`;
    if (bound?.value !== environmentId)
      return yield* new SyncError({ reason: "identity_mismatch" });
  });

export const makeStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const root = path.join(config.stateDir, "vibeboss", "sync");
  const save = Effect.fn("Sync.save")(function* (state: Persisted) {
    yield* sql`INSERT INTO vibeboss_sync_group(key,value) VALUES ('settings',${json(state)})
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`;
  });
  const register = bindPeerSession(sql);
  const [settings] = yield* sql<{
    value: string;
  }>`SELECT value FROM vibeboss_sync_group WHERE key='settings'`;
  const initial: Persisted = settings
    ? yield* decodeSettings(settings.value)
    : { group: null, merge: null, seen: [], lastMerge: null, known: [] };
  const items = new Map<string, Cached>();
  for (const row of yield* sql<{
    entry: string;
    modified: string | null;
  }>`SELECT entry,modified FROM vibeboss_sync_items`) {
    const entry = yield* decodeEntry(row.entry);
    items.set(itemKey(entry), { entry, modified: row.modified });
  }
  const put = Effect.fn("Sync.put")(function* (entry: Entry, modified: string | null) {
    const key = itemKey(entry);
    yield* sql`INSERT OR REPLACE INTO vibeboss_sync_items(item,entry,digest,modified)
      VALUES (${key},${json(entry)},${entry.digest},${modified})`;
    items.set(key, { entry, modified });
  });
  // Only versions change. Keep the scan timestamp for unchanged files and publish
  // the new cache only after the entire transaction has committed.
  const putVersions = Effect.fn("Sync.putVersions")(function* (entries: readonly Entry[]) {
    const rows = entries.map((entry) => {
      const item = itemKey(entry);
      const old = items.get(item);
      const modified = old?.entry.scopeJoinId === entry.scopeJoinId ? old.modified : null;
      return { item, entry: json(entry), digest: entry.digest, modified };
    });
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const batch of Arr.chunksOf(rows, 200))
          yield* sql`INSERT OR REPLACE INTO vibeboss_sync_items ${sql.insert(batch)}`;
      }),
    );
    entries.forEach((entry, i) => {
      const { item, modified } = rows[i]!;
      items.set(item, { entry, modified });
    });
  }, Effect.uninterruptible);
  const backup = Effect.fn("Sync.backup")(function* (text: string) {
    const digest = hashOf(text);
    const file = path.join(root, digest);
    const existing = yield* fs.readFileString(file).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    if (existing !== text)
      yield* atomic(file, text).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    return digest;
  });
  const read = Effect.fn("Sync.read")(function* (entry: Entry) {
    if (entry.digest === null) return null;
    const content = yield* fs.readFileString(path.join(root, entry.digest));
    if (hashOf(content) !== entry.digest)
      return yield* new SyncError({ reason: "digest_mismatch" });
    return content;
  });
  const log = Effect.fn("Sync.log")(function* (
    data: Omit<RecordLine, "recordId" | "at" | "restorable">,
    previous?: Entry,
  ) {
    const record = { ...data, recordId: id(), at: yield* now, restorable: !!previous };
    yield* sql`INSERT INTO vibeboss_sync_log(id,at,merge_id,record,entry,digest)
      VALUES(${record.recordId},${record.at},${data.mergeId ?? null},${json(record)},${previous ? json(previous) : null},${previous?.digest ?? null})`;
    return record;
  });
  const history = Effect.fn("Sync.history")(function* (input: {
    cursor?: string;
    mergeId?: string;
    limit?: number;
  }) {
    const limit = input.limit ?? 50;
    const rows = yield* sql<{
      record: string;
      cursor: string;
    }>`SELECT record, CAST(rowid AS TEXT) AS cursor FROM vibeboss_sync_log
      WHERE (${input.mergeId ?? null} IS NULL OR merge_id=${input.mergeId ?? null})
      AND (${input.cursor ?? null} IS NULL OR rowid<CAST(${input.cursor ?? null} AS INTEGER)) ORDER BY rowid DESC LIMIT ${limit + 1}`;
    return {
      entries: yield* Effect.forEach(rows.slice(0, limit), (r) => decodeRecord(r.record)),
      nextCursor: rows.length > limit ? rows[limit - 1]!.cursor : null,
    };
  });
  const get = Effect.fn("Sync.get")(function* (id: string) {
    const [row] =
      yield* sql<StoredRecord>`SELECT record,entry FROM vibeboss_sync_log WHERE id=${id}`;
    if (!row?.entry) return yield* new SyncError({ reason: "not_restorable" });
    return { record: yield* decodeRecord(row.record), entry: yield* decodeEntry(row.entry) };
  });
  const prune = Effect.gen(function* () {
    const cutoff = DateTime.formatIso(
      DateTime.makeUnsafe((yield* Clock.currentTimeMillis) - 90 * 86400000),
    );
    yield* sql`DELETE FROM vibeboss_sync_log WHERE at<${cutoff}`;
    const keep = new Set(
      (yield* sql<{
        digest: string | null;
      }>`SELECT digest FROM vibeboss_sync_items UNION SELECT digest FROM vibeboss_sync_log`).map(
        (r) => r.digest,
      ),
    );
    if (!(yield* fs.exists(root))) return;
    for (const name of yield* fs.readDirectory(root)) {
      if (!/^[a-f0-9]{64}$/u.test(name) || keep.has(name)) continue;
      const file = path.join(root, name);
      const modified = (yield* fs.stat(file)).mtime;
      if (modified._tag === "Some" && modified.value.toISOString() < cutoff) yield* fs.remove(file);
    }
  });
  const summary = Effect.fn("Sync.summary")(function* (key: string) {
    const counts = { added: 0, replaced: 0, skipped: 0, conflicts: 0 };
    for (const row of yield* sql<{
      record: string;
    }>`SELECT record FROM vibeboss_sync_log WHERE merge_id=${key}`) {
      const record = yield* decodeRecord(row.record);
      if (record.action === "created") counts.added++;
      if (record.action === "updated" || record.action === "conflict") counts.replaced++;
      if (record.action === "conflict") counts.conflicts++;
      if (record.action === "skipped") counts.skipped++;
    }
    return counts;
  });
  return {
    initial,
    items,
    save,
    register,
    put,
    putVersions,
    backup,
    read,
    log,
    discardLog: (recordId: string) => sql`DELETE FROM vibeboss_sync_log WHERE id=${recordId}`,
    history,
    get,
    prune,
    summary,
  };
});
export type Store = Effect.Success<typeof makeStore>;
