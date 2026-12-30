import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export const ensureSyncSchema = Effect.fn("SyncSchema.ensure")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_sync_group (
    key TEXT PRIMARY KEY, value TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_sync_items (
    item TEXT PRIMARY KEY, entry TEXT NOT NULL, digest TEXT, modified TEXT
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_sync_log (
    id TEXT PRIMARY KEY, at TEXT NOT NULL, merge_id TEXT, record TEXT NOT NULL, entry TEXT, digest TEXT
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_sync_log_time ON vibeboss_sync_log(at)`;
});
