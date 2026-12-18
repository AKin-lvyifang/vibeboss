import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`SELECT 1 WHERE
    EXISTS (SELECT 1 FROM pragma_table_info('vibeboss_kb_deliveries') WHERE name='delivered')
    AND EXISTS (SELECT 1 FROM pragma_table_info('vibeboss_taste_runs') WHERE name='pending_attempt')
    AND EXISTS (SELECT 1 FROM pragma_index_list('vibeboss_kb_deliveries') WHERE name='vibeboss_kb_pending_run')`;
  return !row;
});

export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Pre-upgrade knowledge receipts have already been counted. A nullable
  // attempt distinguishes new pending picks from legacy undelivered rows.
  if (
    !(yield* sql`SELECT 1 FROM pragma_table_info('vibeboss_kb_deliveries') WHERE name='delivered'`)
      .length
  )
    yield* sql`ALTER TABLE vibeboss_kb_deliveries ADD COLUMN delivered INTEGER NOT NULL DEFAULT 1`;
  if (
    !(yield* sql`SELECT 1 FROM pragma_table_info('vibeboss_taste_runs') WHERE name='pending_attempt'`)
      .length
  )
    yield* sql`ALTER TABLE vibeboss_taste_runs ADD COLUMN pending_attempt TEXT`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_kb_pending_run
    ON vibeboss_kb_deliveries(thread_id,run_id) WHERE delivered=0`;
});
