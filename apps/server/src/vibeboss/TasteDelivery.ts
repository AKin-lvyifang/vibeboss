// oxlint-disable effecttsgo/node-builtin-import -- uniquely identify the accepted provider send on retry.
import * as NodeCrypto from "node:crypto";
import type { RunId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { TurnContext } from "./TasteContext.ts";
import type { SelectionMeta } from "./TasteRecallTelemetry.ts";
import * as Store from "./TasteStore.ts";

const Ids = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeIds = Schema.decodeUnknownEffect(Ids);
const encodeIds = Schema.encodeSync(Ids);
const encodeMeta = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
type Delivery = {
  selection_meta: string | null;
  delivery_id: string | null;
  matched: string;
  selected: string;
  at: string;
  latency_ms: number;
};

export const countDelivery = Effect.fn("TasteDelivery.count")(function* (
  db: SqlClient.SqlClient,
  row: Pick<Delivery, "at" | "matched" | "selected">,
  delta: number,
) {
  const sent = new Set(yield* decodeIds(row.selected));
  for (const entryId of new Set([...(yield* decodeIds(row.matched)), ...sent])) {
    const entry = yield* Store.get(db, entryId);
    if (entry)
      yield* Store.save(
        db,
        Store.counted(entry, Store.weekOf(row.at), {
          tasks: delta,
          injections: sent.has(entryId) ? delta : 0,
        }),
      );
  }
});

export function delivery(
  db: SqlClient.SqlClient,
  cycleEnded: Deferred.Deferred<void>,
  threadId: ThreadId,
  runId: RunId,
  matched: readonly string[],
  selected: readonly string[],
  latencyMs: number,
  meta: SelectionMeta,
) {
  const id = NodeCrypto.randomUUID();
  let recorded = false;
  let previous: Delivery | undefined;
  const put = (
    row: Delivery,
    pending: string | null = null,
  ) => db`INSERT INTO vibeboss_taste_runs(thread_id,run_id,matched,selected,at,latency_ms,delivered,delivery_id,selection_meta,pending_attempt)
    VALUES(${threadId},${runId},${row.matched},${row.selected},${row.at},${row.latency_ms},${pending === null ? 1 : 0},${row.delivery_id},${row.selection_meta},${pending})
    ON CONFLICT(thread_id,run_id) DO UPDATE SET matched=excluded.matched, selected=excluded.selected,
    at=excluded.at,latency_ms=excluded.latency_ms,delivered=excluded.delivered,pending_attempt=excluded.pending_attempt,delivery_id=excluded.delivery_id,selection_meta=excluded.selection_meta`;
  const record = Effect.fn("TasteDelivery.record")(
    function* (pending: string | null) {
      if (recorded || Deferred.isDoneUnsafe(cycleEnded)) return;
      previous = yield* db.withTransaction(
        Effect.gen(function* () {
          if (Deferred.isDoneUnsafe(cycleEnded)) return;
          const [old] =
            yield* db<Delivery>`SELECT delivery_id,selection_meta,matched,selected,at,latency_ms FROM vibeboss_taste_runs
        WHERE thread_id=${threadId} AND run_id=${runId} AND delivered=1`;
          if (old && pending !== null) return;
          const row = {
            delivery_id: id,
            selection_meta: encodeMeta({ schemaVersion: 2, ...meta, deliveryId: id }),
            matched: encodeIds(matched),
            selected: encodeIds(selected),
            at: DateTime.formatIso(yield* DateTime.now),
            latency_ms: latencyMs,
          };
          // The visible run and its statistics refer to the same accepted attempt, even on a retry.
          if (old) yield* countDelivery(db, old, -1);
          yield* put(row, pending);
          if (pending === null) yield* countDelivery(db, row, 1);
          return old;
        }),
      );
      recorded = true;
    },
    Effect.raceFirst(Deferred.await(cycleEnded)),
    Effect.catchCause(() => Effect.logWarning("Could not record accepted taste memory delivery")),
  );
  const dropped = Effect.gen(function* () {
    if (!recorded) return;
    yield* db.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* db<Delivery & { delivered: number }>`DELETE FROM vibeboss_taste_runs
        WHERE thread_id=${threadId} AND run_id=${runId} AND delivery_id=${id}
        RETURNING delivered,delivery_id,selection_meta,matched,selected,at,latency_ms`;
        if (!row) return;
        if (row.delivered) yield* countDelivery(db, row, -1);
        if (previous) {
          yield* put(previous);
          yield* countDelivery(db, previous, 1);
        }
      }),
    );
  }).pipe(
    Effect.catchCause(() => Effect.logWarning("Could not restore dropped taste memory delivery")),
  );
  return { accepted: record(null), pending: record, dropped };
}

// Only an actual send is evidence. A later "already present" observation cannot extend its lifetime.
export const presentEntries = Effect.fn("TasteDelivery.present")(
  function* (
    db: SqlClient.SqlClient,
    threadId: ThreadId,
    { target, priorAttempts }: TurnContext,
    versions: Readonly<Record<string, number>>,
  ) {
    const present = new Set<string>();
    const retired = new Map<string, string[]>();
    const retiredIds = new Set<string>();
    if (!target?.nativeThreadId || !priorAttempts || !Object.keys(priorAttempts).length)
      return { present, retired, retiredIds };
    const rows = yield* db<{ entry_id: string; version: number }>`
    SELECT sent.value AS entry_id, v.value AS version
    FROM json_each(${encodeMeta(priorAttempts)}) AS prior
    JOIN vibeboss_taste_runs r ON r.thread_id=${threadId} AND r.run_id=prior.key
    JOIN json_each(r.selected) AS sent
    JOIN json_each(r.selection_meta,'$.entryVersions') AS v ON v.key=sent.value
    WHERE r.delivered=1 AND json_valid(r.selection_meta)
      AND json_extract(r.selection_meta,'$.schemaVersion')=2
      AND json_extract(r.selection_meta,'$.target.attemptId')=prior.value
      AND json_extract(r.selection_meta,'$.target.providerThreadId')=${target.providerThreadId}
      AND json_extract(r.selection_meta,'$.target.nativeThreadId')=${target.nativeThreadId}
      AND json_extract(r.selection_meta,'$.target.compactionId') IS ${target.compactionId}
      AND json_extract(r.selection_meta,'$.target.resetRunId') IS ${target.resetRunId}`;
    for (const row of rows) if (versions[row.entry_id] === row.version) present.add(row.entry_id);
    const sent = new Set(rows.map((r) => r.entry_id));
    if (sent.size) {
      const obsolete = yield* db<{ id: string; old_id: string; title: string }>`SELECT e.id,
        json_extract(o.value,'$.id') old_id,json_extract(o.value,'$.title') title
        FROM vibeboss_taste_entries e JOIN json_each(e.body,'$.retired') o
        WHERE e.id IN ${db.in(Object.keys(versions))}`;
      for (const row of obsolete) {
        if (sent.has(row.old_id)) {
          retired.set(row.id, [...(retired.get(row.id) ?? []), row.title]);
          retiredIds.add(row.old_id);
        }
      }
    }
    return { present, retired, retiredIds };
  },
  Effect.orElseSucceed(() => ({
    present: new Set<string>(),
    retired: new Map<string, string[]>(),
    retiredIds: new Set<string>(),
  })),
);
