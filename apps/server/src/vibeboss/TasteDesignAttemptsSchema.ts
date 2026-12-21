import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A tool result is an attempt, not evidence that the provider accepted another prompt.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_design_attempts (
    thread_id TEXT NOT NULL, run_id TEXT NOT NULL, delivery_id TEXT NOT NULL,
    via TEXT NOT NULL CHECK(via IN ('demo_open','demo_progress')),
    at TEXT NOT NULL, entry_versions TEXT NOT NULL, note_chars INTEGER NOT NULL,
    PRIMARY KEY(thread_id,run_id,delivery_id)
  )`;
});
