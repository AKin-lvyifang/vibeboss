// Private migration 166. Only accepted prompts appear here. A fresh attempt
// gets a new delivery id, so a late drop cannot delete a retry's receipt.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] =
    yield* sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='vibeboss_kb_deliveries'`;
  return !row;
});

export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_deliveries (
    library TEXT NOT NULL, thread_id TEXT NOT NULL, run_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
    delivery_id TEXT NOT NULL, provider_thread_id TEXT NOT NULL, native_thread_id TEXT,
    boundary INTEGER NOT NULL, compaction_id TEXT, reset_run_id TEXT,
    entry_id TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL,
    method TEXT NOT NULL, latency_ms INTEGER NOT NULL, delivered_at TEXT NOT NULL,
    PRIMARY KEY (library, thread_id, run_id, attempt_id, delivery_id, entry_id)
  )`;
});
