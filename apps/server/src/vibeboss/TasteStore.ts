// oxlint-disable effecttsgo/node-builtin-import -- stable SHA-256 identifiers and atomic file names.
import * as DateTime from "effect/DateTime";
import * as NodeCrypto from "node:crypto";
import {
  TasteEntry,
  type TasteScene,
  isTasteScene,
  type TasteFields,
  type TasteRuns,
  type RunId,
  type ThreadId,
  type TasteUpdate,
  type TasteRemove,
  VibeBossError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

type Db = SqlClient.SqlClient;
export type Fields = typeof TasteFields.Type;
const storedEntry = Schema.Struct({
  ...TasteEntry.fields,
  scene: Schema.optionalKey(Schema.Unknown),
  undoVersion: Schema.optionalKey(Schema.Number),
});
export const readLegacy = Schema.decodeUnknownEffect(Schema.fromJsonString(storedEntry));
type EntryRow = { body: string; scene_checked: number };
export const decodeRow = (row: EntryRow) =>
  readLegacy(row.body).pipe(
    Effect.map(({ undoVersion: _undoVersion, ...entry }): TasteEntry => ({
      ...entry,
      scene: row.scene_checked && isTasteScene(entry.scene) ? entry.scene : null,
    })),
  );
export const isClassified = (entry: TasteEntry): entry is TasteEntry & { scene: TasteScene } =>
  entry.scene !== null;
const error = (detail: string) => new VibeBossError({ detail });
export const entries = Effect.fn("TasteStore.entries")(function* (db: Db) {
  const rows =
    yield* db<EntryRow>`SELECT body,scene_checked FROM vibeboss_taste_entries ORDER BY rowid DESC`;
  return yield* Effect.forEach(rows, decodeRow);
});
export const get = Effect.fn("TasteStore.get")(function* (db: Db, id: string) {
  const rows =
    yield* db<EntryRow>`SELECT body,scene_checked FROM vibeboss_taste_entries WHERE id=${id}`;
  return rows[0] ? yield* decodeRow(rows[0]) : null;
});
// Observations must not overwrite the original scene, private questions or undo metadata.
export const save = (db: Db, entry: TasteEntry) =>
  db`UPDATE vibeboss_taste_entries SET body=json_set(body,
    '$.weeklyHits',json(${encodeJson(entry.weeklyHits)}), '$.sources',json(${encodeJson(entry.sources)}),
    '$.updatedAt',${entry.updatedAt}, '$.status',${entry.status},
    '$.selectionProblem',json(${encodeJson(entry.selectionProblem)}))
    WHERE id=${entry.id} AND json_extract(body,'$.version')=${entry.version}`;
export const newEntry = Effect.fn("TasteStore.newEntry")(function* (
  fields: Fields,
  source?: TasteEntry["sources"][number],
  scriptable: string | null = null,
) {
  const at = DateTime.formatIso(yield* DateTime.now);
  const entry: TasteEntry = {
    ...fields,
    id: NodeCrypto.randomUUID(),
    version: 1,
    createdAt: at,
    updatedAt: at,
    status: "watch",
    scriptable,
    revisions: 0,
    selectionProblem: false,
    author: source ? "model" : "user",
    editedByUser: !source,
    sources: source ? [source] : [],
    weeklyHits: [],
  };
  return entry;
});
export const evictionCandidate = (current: readonly TasteEntry[]) =>
  current.filter((e) => !e.editedByUser).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
export const create = Effect.fn("TasteStore.create")(function* (
  db: Db,
  fields: Fields,
  source?: TasteEntry["sources"][number],
  scriptable: string | null = null,
) {
  const entry = yield* newEntry(fields, source, scriptable);
  return yield* db.withTransaction(
    Effect.gen(function* () {
      const current = yield* entries(db);
      if (current.length >= 200) {
        const oldest = evictionCandidate(current);
        if (!oldest) return yield* error("避坑记忆已满，请先删除一条。");
        yield* db`DELETE FROM vibeboss_taste_entries WHERE id=${oldest.id}`;
      }
      yield* db`INSERT INTO vibeboss_taste_entries(id,body,scene_checked) VALUES(${entry.id},${encodeJson(entry)},1)`;
      return entry;
    }),
  );
});
export const change = Effect.fn("TasteStore.change")(function* (
  db: Db,
  input: typeof TasteUpdate.Type | typeof TasteRemove.Type,
) {
  return yield* db.withTransaction(
    Effect.gen(function* () {
      const before = yield* get(db, input.id);
      if (!before || before.version !== input.expectedVersion)
        return yield* error("这条避坑记忆已经改变，请刷新。");
      if (!("fields" in input)) {
        yield* db`DELETE FROM vibeboss_taste_entries WHERE id=${input.id}`;
        return before;
      }
      const next = {
        ...before,
        ...input.fields,
        editedByUser: true,
        version: before.version + 1,
        updatedAt: DateTime.formatIso(yield* DateTime.now),
      };
      yield* db`UPDATE vibeboss_taste_entries SET body=${encodeJson(next)},scene_checked=1 WHERE id=${input.id}`;
      return next;
    }),
  );
});
export const list = Effect.fn("TasteStore.list")(function* (
  db: Db,
  includeUnclassified: boolean,
  ownerSources: boolean,
) {
  const all = yield* entries(db);
  const classified = all.filter(isClassified);
  const visible = includeUnclassified ? all : classified;
  return {
    entries: ownerSources ? visible : visible.map((e) => ({ ...e, sources: [] })),
    scenes: [...new Set(classified.map((e) => e.scene))],
  };
});
export const pendingScenes = (db: Db, afterRow: number) =>
  db<{ row_id: number; body: string }>`SELECT rowid AS row_id,body FROM vibeboss_taste_entries
    WHERE scene_checked=0 ORDER BY rowid <= ${afterRow}, rowid LIMIT 3`;
export const finishClassification = Effect.fn("TasteStore.finishClassification")(function* (
  db: Db,
  id: string,
  version: number,
  scene: TasteScene | null,
) {
  return yield* db.withTransaction(
    Effect.gen(function* () {
      const [row] =
        yield* db<EntryRow>`SELECT body,scene_checked FROM vibeboss_taste_entries WHERE id=${id} AND scene_checked=0`;
      if (!row) return false;
      const current = yield* decodeRow(row);
      if (current.version !== version) return false;
      const next =
        scene === null
          ? current
          : {
              ...current,
              scene,
              version: version + 1,
              updatedAt: DateTime.formatIso(yield* DateTime.now),
            };
      yield* db`UPDATE vibeboss_taste_entries SET body=${encodeJson(next)},scene_checked=1 WHERE id=${id}`;
      return true;
    }),
  );
});
export function weekOf(date: string) {
  return DateTime.formatIsoDateUtc(
    DateTime.startOf(DateTime.add(DateTime.makeUnsafe(date), { hours: 8 }), "week", {
      weekStartsOn: 1,
    }),
  );
}
export function counted(
  entry: TasteEntry,
  week: string,
  counts: { tasks?: number; injections?: number; corrections?: number },
): TasteEntry {
  const prev = entry.weeklyHits.find((w) => w.week === week) ?? {
    week,
    tasks: 0,
    injections: 0,
    corrections: 0,
  };
  return {
    ...entry,
    weeklyHits: [
      ...entry.weeklyHits.filter((w) => w.week !== week),
      {
        week,
        tasks: prev.tasks + (counts.tasks ?? 0),
        injections: prev.injections + (counts.injections ?? 0),
        corrections: prev.corrections + (counts.corrections ?? 0),
      },
    ]
      .sort((a, b) => a.week.localeCompare(b.week))
      .slice(-27),
  };
}
export const history = Effect.fn("TasteStore.history")(function* (
  db: Db,
  input: typeof TasteRuns.Type,
) {
  const childBatch = "threadIds" in input;
  if (!(childBatch ? input.threadIds : input.runIds).length) return { runs: [] };
  const filter = childBatch
    ? db`t.thread_id IN ${db.in(input.threadIds)} AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id AND r.run_id=t.run_id AND r.ordinal=1)`
    : db`t.thread_id=${input.threadId} AND t.run_id IN ${db.in(input.runIds)}`;
  const rows = yield* db<{
    thread_id: ThreadId;
    run_id: RunId;
    selected: string;
    latency_ms: number;
  }>`SELECT t.thread_id,t.run_id,t.selected,t.latency_ms FROM vibeboss_taste_runs t WHERE t.delivered=1 AND ${filter}`;
  const titles = new Map((yield* entries(db)).map((e) => [e.id, e.title]));
  return {
    runs: rows.map((r) => ({
      threadId: r.thread_id,
      runId: r.run_id,
      latencyMs: r.latency_ms,
      entries: (JSON.parse(r.selected) as string[]).map((id) => ({
        id,
        title: titles.get(id) ?? null,
      })),
    })),
  };
});

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
