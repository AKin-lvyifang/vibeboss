// Private VibeBoss migration 166. Count a request before dispatch, including one
// interrupted while awaiting a response. Chunk replies are temporary candidates.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const tables = [
  "vibeboss_kb_conflicts",
  "vibeboss_kb_chunks",
  "vibeboss_kb_limits",
  "vibeboss_kb_terms",
] as const;
export const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ count: number }>`SELECT count(*) AS count FROM sqlite_schema
   WHERE type='table' AND name IN ${sql.in(tables)}`;
  return row?.count !== tables.length;
});
export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Only interrupted writes with uncommitted content are quarantined. A manual
  // edit discovered before preparing a batch is still a valid published file.
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_conflicts (
    library TEXT NOT NULL, entry_id TEXT NOT NULL, path TEXT NOT NULL,
    PRIMARY KEY(library,entry_id)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_chunks (
   library TEXT NOT NULL, path TEXT NOT NULL, revision TEXT NOT NULL, ordinal INTEGER NOT NULL,
   first_char INTEGER NOT NULL, last_char INTEGER NOT NULL, attempts INTEGER NOT NULL, reply TEXT,
   PRIMARY KEY(library,path,revision,ordinal)
 )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_limits (
   library TEXT NOT NULL, update_id TEXT NOT NULL, path TEXT NOT NULL, reason TEXT NOT NULL,
   calls INTEGER NOT NULL, processed INTEGER NOT NULL, total INTEGER NOT NULL,
   PRIMARY KEY(library,update_id,path),
   FOREIGN KEY(library,update_id) REFERENCES vibeboss_kb_updates(library,id)
 )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_terms (
   library TEXT NOT NULL, entry_id TEXT NOT NULL, terms TEXT NOT NULL,
   PRIMARY KEY(library,entry_id)
 )`;
});
