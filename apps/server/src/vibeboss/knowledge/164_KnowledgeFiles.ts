// VibeBoss migration 164. Upstream owns effect_sql_migrations. Keep this in the same
// private schema transaction as the other VibeBoss tables.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const tables = [
  "vibeboss_kb_updates",
  "vibeboss_kb_changes",
  "vibeboss_kb_files",
  "vibeboss_kb_aliases",
  "vibeboss_kb_links",
] as const;
const indexes = ["vibeboss_kb_history", "vibeboss_kb_names", "vibeboss_kb_backlinks"] as const;

export const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ count: number }>`
    SELECT count(*) AS count FROM sqlite_schema
    WHERE (type='table' AND name IN ${sql.in(tables)})
       OR (type='index' AND name IN ${sql.in(indexes)})
  `;
  return row?.count !== tables.length + indexes.length;
});

export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Library identifies the canonical directory. Only the journal keeps text, including the complete header,
  // so a rebuild cannot legitimize a manual edit or lose the original contents for undo.
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_updates (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, library TEXT NOT NULL, id TEXT NOT NULL,
    created_at TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','committed','aborted')),
    UNIQUE(library,id)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_changes (
    library TEXT NOT NULL, update_id TEXT NOT NULL, entry_id TEXT NOT NULL,
    path TEXT NOT NULL, before_text TEXT, after_text TEXT, after_digest TEXT, undo_of TEXT,
    manual INTEGER NOT NULL DEFAULT 0 CHECK(manual IN (0,1)),
    PRIMARY KEY(library,update_id,entry_id),
    FOREIGN KEY(library,update_id) REFERENCES vibeboss_kb_updates(library,id),
    CHECK(before_text IS NOT NULL OR after_text IS NOT NULL),
    CHECK((after_text IS NULL) = (after_digest IS NULL))
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_kb_history
    ON vibeboss_kb_changes(library,entry_id,update_id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_files (
    library TEXT NOT NULL, entry_id TEXT NOT NULL, path TEXT NOT NULL,
    kind TEXT NOT NULL, title TEXT NOT NULL, type TEXT NOT NULL, scope TEXT NOT NULL,
    revision INTEGER NOT NULL, digest TEXT NOT NULL, protected INTEGER NOT NULL,
    PRIMARY KEY(library,entry_id), UNIQUE(library,path)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_aliases (
    library TEXT NOT NULL, entry_id TEXT NOT NULL, alias TEXT NOT NULL,
    PRIMARY KEY(library,entry_id,alias)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_kb_names ON vibeboss_kb_aliases(library,alias)`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_links (
    library TEXT NOT NULL, entry_id TEXT NOT NULL, relation TEXT NOT NULL, target_id TEXT NOT NULL,
    PRIMARY KEY(library,entry_id,relation,target_id)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_kb_backlinks ON vibeboss_kb_links(library,target_id)`;
});
