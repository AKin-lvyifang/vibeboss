import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_links (
    left_id TEXT NOT NULL, right_id TEXT NOT NULL,
    origin TEXT NOT NULL CHECK(origin IN ('automatic','manual','blocked')),
    reason TEXT NOT NULL, operation_id TEXT NOT NULL,
    PRIMARY KEY(left_id,right_id), CHECK(left_id < right_id)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_taste_links_right ON vibeboss_taste_links(right_id)`;
});
