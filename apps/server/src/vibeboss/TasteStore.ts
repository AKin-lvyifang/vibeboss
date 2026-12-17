import {
  type TasteFilter,
  type TasteScene,
  type TasteEntry,
  type TasteUpdate,
  type TasteRemove,
  type TasteRuns,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { entries, decodeRow, isClassified, type Fields } from "./TasteEntries.ts";
import { prepareChange, commit, type Change } from "./TasteChanges.ts";
export * from "./TasteEntries.ts";

type Db = SqlClient.SqlClient;
type EntryRow = { body: string; scene_checked: number };
const write = (db: Db, change: Change) =>
  db
    .withTransaction(
      Effect.gen(function* () {
        const data = yield* prepareChange(undefined, change);
        yield* commit(data.patch);
        return data.entry;
      }),
    )
    .pipe(Effect.provideService(SqlClient.SqlClient, db));

export const create = (
  db: Db,
  fields: Fields,
  source?: TasteEntry["sources"][number],
  scriptable: string | null = null,
) => write(db, { kind: "add", fields, ...(source ? { source } : {}), scriptable });
export const change = (db: Db, input: typeof TasteUpdate.Type | typeof TasteRemove.Type) =>
  write(db, "fields" in input ? { ...input, kind: "update" } : { ...input, kind: "remove" });
export const list = Effect.fn("TasteStore.list")(function* (
  db: Db,
  includeUnclassified: boolean,
  ownerSources: boolean,
  filter: typeof TasteFilter.Type = "active",
) {
  const all = (yield* entries(db)).filter(
    (e) => filter === "all" || (filter === "superseded") === !!e.supersededBy,
  );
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
