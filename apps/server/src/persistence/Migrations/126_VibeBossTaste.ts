import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE vibeboss_demo_reservations(task_id TEXT PRIMARY KEY, child_id TEXT UNIQUE NOT NULL, parent_id TEXT NOT NULL, root TEXT NOT NULL,slot INTEGER NOT NULL,round_id TEXT NOT NULL,agent TEXT NOT NULL,state TEXT NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_entries (id TEXT PRIMARY KEY, body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_runs (thread_id TEXT NOT NULL, run_id TEXT NOT NULL, matched TEXT NOT NULL, selected TEXT NOT NULL, latency_ms INTEGER NOT NULL, at TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(thread_id, run_id))`;
  yield* sql`CREATE TABLE vibeboss_taste_messages (message_id TEXT PRIMARY KEY, at TEXT NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_retries (message_id TEXT PRIMARY KEY, retry_at TEXT NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_state (id INTEGER PRIMARY KEY CHECK(id=1), since TEXT NOT NULL, enabled INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_settlements (entry_id TEXT NOT NULL, week TEXT NOT NULL, rewritten INTEGER NOT NULL, PRIMARY KEY(entry_id, week))`;
});
