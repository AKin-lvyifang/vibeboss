// Private migration 169. Topic membership is rebuilt from the Markdown headers.
// A deliberate undo is distinct from a missing file and survives an index rebuild.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    count: number;
  }>`SELECT count(*) AS count FROM sqlite_schema WHERE type='table'
    AND name IN ('vibeboss_kb_topics','vibeboss_kb_topic_exclusions')`;
  return row?.count !== 2;
});
export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_topics(
    library TEXT NOT NULL,entry_id TEXT NOT NULL,topic TEXT NOT NULL,
    PRIMARY KEY(library,entry_id)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_kb_topic_exclusions(
    library TEXT NOT NULL,signature TEXT NOT NULL,update_id TEXT NOT NULL,
    PRIMARY KEY(library,signature),
    FOREIGN KEY(library,update_id) REFERENCES vibeboss_kb_updates(library,id)
  )`;
});
