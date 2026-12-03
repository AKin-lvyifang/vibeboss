import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// VibeBoss tables live outside the shared migration ids so upstream migrations never collide.
// 0.1.40 recorded them as migrations 126/127; releasing those ids lets upstream's run.
const RELEASED_MIGRATION_NAMES = ["VibeBossTaste", "VibeBossTasteDelivery"] as const;

export const releaseVibeBossMigrationIds = Effect.fn("VibeBossSchema.releaseMigrationIds")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const ledger = yield* sql`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
    `;
    if (ledger.length === 0) return;
    const rows = yield* sql<{ readonly migration_id: number }>`
      SELECT migration_id FROM effect_sql_migrations
      WHERE ${sql.in("name", RELEASED_MIGRATION_NAMES)}
    `;
    if (rows.length === 0) return;
    yield* sql`DELETE FROM effect_sql_migrations WHERE ${sql.in("name", RELEASED_MIGRATION_NAMES)}`;
  },
);

export const ensureVibeBossSchema = Effect.fn("VibeBossSchema.ensure")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_demo_reservations(task_id TEXT PRIMARY KEY, child_id TEXT UNIQUE NOT NULL, parent_id TEXT NOT NULL, root TEXT NOT NULL,slot INTEGER NOT NULL,round_id TEXT NOT NULL,agent TEXT NOT NULL,state TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_entries (id TEXT PRIMARY KEY, body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_runs (thread_id TEXT NOT NULL, run_id TEXT NOT NULL, matched TEXT NOT NULL, selected TEXT NOT NULL, latency_ms INTEGER NOT NULL, at TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, delivery_id TEXT, PRIMARY KEY(thread_id, run_id))`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_messages (message_id TEXT PRIMARY KEY, at TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_retries (message_id TEXT PRIMARY KEY, retry_at TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_state (id INTEGER PRIMARY KEY CHECK(id=1), since TEXT NOT NULL, enabled INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_settlements (entry_id TEXT NOT NULL, week TEXT NOT NULL, rewritten INTEGER NOT NULL, PRIMARY KEY(entry_id, week))`;
  // 0.1.40 builds that only ran migration 126 have vibeboss_taste_runs without delivery_id.
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(vibeboss_taste_runs)`;
  if (!columns.some((column) => column.name === "delivery_id")) {
    yield* sql`ALTER TABLE vibeboss_taste_runs ADD COLUMN delivery_id TEXT`;
  }
});
