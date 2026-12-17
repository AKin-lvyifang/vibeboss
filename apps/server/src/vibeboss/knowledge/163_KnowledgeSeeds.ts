// Private migration 163. A seed is never a searchable knowledge point.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const tables = [
  "vibeboss_kb_seeds",
  "vibeboss_kb_conversations",
  "vibeboss_kb_corrections",
] as const;
export const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    count: number;
  }>`SELECT count(*) AS count FROM sqlite_schema WHERE type='table' AND name IN ${sql.in(tables)}`;
  return row?.count !== tables.length;
});
export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_seeds(
    seq INTEGER PRIMARY KEY AUTOINCREMENT, library TEXT NOT NULL, project_id TEXT, thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL, offset INTEGER NOT NULL, text TEXT NOT NULL, categories TEXT NOT NULL,
    created_at TEXT NOT NULL, deferred_at TEXT, UNIQUE(library,thread_id,message_id,offset)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_kb_seed_queue ON vibeboss_kb_seeds(library,thread_id,seq)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_conversations(
    library TEXT NOT NULL,update_id TEXT NOT NULL,project_id TEXT,project_title TEXT,
    thread_id TEXT NOT NULL,thread_title TEXT NOT NULL,deferred INTEGER NOT NULL,reworded INTEGER NOT NULL,
    PRIMARY KEY(library,update_id),
    FOREIGN KEY(library,update_id) REFERENCES vibeboss_kb_updates(library,id)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_kb_thread_updates ON vibeboss_kb_conversations(library,thread_id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_corrections(
    library TEXT NOT NULL, update_id TEXT NOT NULL, entry_id TEXT NOT NULL, path TEXT NOT NULL,
    revision TEXT NOT NULL, original TEXT NOT NULL, replacement TEXT NOT NULL, changed_at TEXT NOT NULL,
    PRIMARY KEY(library,update_id,entry_id,path),
    FOREIGN KEY(library,update_id) REFERENCES vibeboss_kb_updates(library,id)
  )`;
});
