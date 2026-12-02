// @effect-diagnostics nodeBuiltinImport:off - stable SHA-256 identifiers and atomic file names.
import * as DateTime from "effect/DateTime";
import * as NodeCrypto from "node:crypto";
import {
  TasteEntry,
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
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(TasteEntry));
const error = (detail: string) => new VibeBossError({ detail });
export const entries = Effect.fn("TasteStore.entries")(function* (db: Db) {
  const rows = yield* db<{
    body: string;
  }>`SELECT body FROM vibeboss_taste_entries ORDER BY rowid DESC`;
  return yield* Effect.forEach(rows, (row) => decode(row.body));
});
export const get = Effect.fn("TasteStore.get")(function* (db: Db, id: string) {
  const rows = yield* db<{ body: string }>`SELECT body FROM vibeboss_taste_entries WHERE id=${id}`;
  return rows[0] ? yield* decode(rows[0].body) : null;
});
export const save = (db: Db, entry: TasteEntry) =>
  db`INSERT INTO vibeboss_taste_entries(id,body) VALUES(${entry.id},${encodeJson(entry)}) ON CONFLICT(id) DO UPDATE SET body=excluded.body`;
export const create = Effect.fn("TasteStore.create")(function* (
  db: Db,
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
  return yield* db.withTransaction(
    Effect.gen(function* () {
      const current = yield* entries(db);
      if (current.length >= 200) {
        const oldest = current
          .filter((e) => !e.editedByUser)
          .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
        if (!oldest) return yield* error("审美记忆已满，请先删除一条。");
        yield* db`DELETE FROM vibeboss_taste_entries WHERE id=${oldest.id}`;
      }
      yield* save(db, entry);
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
        return yield* error("这条审美记忆已经改变，请刷新。");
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
      yield* save(db, next);
      return next;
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
