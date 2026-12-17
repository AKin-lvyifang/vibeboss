// Private migration 164. Only unprocessed conversations need a timer.
// Receipts refer to existing seeds, without duplicating any conversation text.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ count: number }>`SELECT count(*) AS count FROM sqlite_schema WHERE
    name IN ('vibeboss_kb_schedule', 'vibeboss_kb_due', 'vibeboss_kb_expiry','vibeboss_kb_seed_receipts')`;
  return row?.count !== 4;
});
export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* pending)) return;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_schedule (
    library TEXT NOT NULL,thread_id TEXT NOT NULL,newest_seq INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER,PRIMARY KEY(library,thread_id)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_kb_due ON vibeboss_kb_schedule(next_at) WHERE next_at IS NOT NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_kb_expiry ON vibeboss_kb_seeds(deferred_at) WHERE deferred_at IS NOT NULL`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_seed_receipts (
    library TEXT NOT NULL, update_id TEXT NOT NULL, seq INTEGER NOT NULL, deferred_at TEXT,
    PRIMARY KEY(library,update_id,seq),
    FOREIGN KEY(library,update_id) REFERENCES vibeboss_kb_updates(library,id)
  )`;
  // Recheck the latest assistant activity and run state at dispatch, too.
  yield* sql`INSERT OR IGNORE INTO vibeboss_kb_schedule(library,thread_id,newest_seq,next_at)
    SELECT library,thread_id,max(seq),coalesce(round(unixepoch(max(created_at),'subsec')*1000),0)+1800000
    FROM vibeboss_kb_seeds WHERE deferred_at IS NULL GROUP BY library,thread_id`;
});
