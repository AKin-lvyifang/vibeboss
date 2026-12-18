// Private VibeBoss migration 165. A source checkpoint is recorded together with the
// pending batch so a crash cannot cause the model to split the same version twice.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const tables = [
  "vibeboss_kb_split_retries",
  "vibeboss_kb_sources",
  "vibeboss_kb_skips",
  "vibeboss_kb_exclusions",
] as const;

export const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ count: number }>`SELECT count(*) AS count FROM sqlite_schema
    WHERE type='table' AND name IN ${sql.in(tables)}`;
  return row?.count !== tables.length;
});

export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_split_retries (
    library TEXT NOT NULL, path TEXT NOT NULL, stamp TEXT NOT NULL, attempts INTEGER NOT NULL,
    retry_at INTEGER NOT NULL, PRIMARY KEY(library,path)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_sources (
    library TEXT NOT NULL, path TEXT NOT NULL, stamp TEXT NOT NULL,
    revision TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('split','deferred','empty')),
    update_id TEXT,
    PRIMARY KEY(library,path),
    FOREIGN KEY(library,update_id) REFERENCES vibeboss_kb_updates(library,id)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_skips (
    library TEXT NOT NULL, update_id TEXT NOT NULL, entry_id TEXT NOT NULL,
    path TEXT NOT NULL, title TEXT NOT NULL, reason TEXT NOT NULL,
    PRIMARY KEY(library,update_id,entry_id),
    FOREIGN KEY(library,update_id) REFERENCES vibeboss_kb_updates(library,id)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_exclusions (
    library TEXT NOT NULL, fact TEXT NOT NULL, quote_digest TEXT NOT NULL,
    update_id TEXT NOT NULL,
    PRIMARY KEY(library,fact,quote_digest),
    FOREIGN KEY(library,update_id) REFERENCES vibeboss_kb_updates(library,id)
  )`;
});
