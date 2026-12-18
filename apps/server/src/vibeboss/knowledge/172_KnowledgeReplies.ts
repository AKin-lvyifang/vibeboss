// Only the dispatch-time grant survives until a terminal run event. A queued
// message may have no remaining user seeds by the time its answer arrives.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`SELECT 1 WHERE
    (SELECT count(*) FROM pragma_table_info('vibeboss_kb_seeds')
      WHERE name IN ('role','run_id','turn_item_id','truncated'))=4
    AND EXISTS (SELECT 1 FROM pragma_table_info('vibeboss_kb_conversations') WHERE name='truncated_replies')
    AND EXISTS (SELECT 1 FROM sqlite_schema WHERE name='vibeboss_kb_reply_expiry')`;
  return !row;
});

export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* pending)) return;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(vibeboss_kb_seeds)`;
  const has = (name: string) => columns.some((c) => c.name === name);
  if (!has("role"))
    yield* sql`ALTER TABLE vibeboss_kb_seeds ADD COLUMN role TEXT NOT NULL DEFAULT 'user'`;
  if (!has("run_id")) yield* sql`ALTER TABLE vibeboss_kb_seeds ADD COLUMN run_id TEXT`;
  if (!has("turn_item_id")) yield* sql`ALTER TABLE vibeboss_kb_seeds ADD COLUMN turn_item_id TEXT`;
  if (!has("truncated"))
    yield* sql`ALTER TABLE vibeboss_kb_seeds ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0`;
  if (
    !(yield* sql`SELECT 1 FROM pragma_table_info('vibeboss_kb_conversations') WHERE name='truncated_replies'`)
      .length
  )
    yield* sql`ALTER TABLE vibeboss_kb_conversations ADD COLUMN truncated_replies INTEGER NOT NULL DEFAULT 0`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_reply_grants(
    thread_id TEXT NOT NULL, message_id TEXT NOT NULL, project_id TEXT, library TEXT NOT NULL,
    categories TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(thread_id,message_id)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_kb_reply_expiry ON vibeboss_kb_reply_grants(created_at)`;
});
