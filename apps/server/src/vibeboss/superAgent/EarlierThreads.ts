import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { SuperAgentEarlierThreads } from "@t3tools/contracts/vibebossSuperAgent";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { searchableThreadCondition } from "../../orchestration-v2/messageSearchIndex.ts";
import * as Identity from "./Identity.ts";

const cursor = Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String]));
const encode = Schema.encodeSync(cursor);
const decode = Schema.decodeEffect(cursor);

export const earlierThreads = Effect.fn("SuperAgent.earlierThreads")(function* (
  sql: SqlClient.SqlClient,
  input: { before: string; projectId?: ProjectId; cursor?: string },
) {
  const matching = sql`FROM orchestration_v2_projection_threads AS threads
    JOIN projection_projects AS projects ON projects.project_id = threads.project_id
    WHERE ${searchableThreadCondition(sql)}
      AND projects.deleted_at IS NULL
      AND threads.project_id != ${Identity.projectId} AND threads.thread_id != ${Identity.threadId}
      AND threads.created_at < ${input.before}`;
  if (!input.projectId) {
    const projects = yield* sql<SuperAgentEarlierThreads["projects"][number]>`
      SELECT projects.project_id AS projectId, projects.title, COUNT(*) AS count
      ${matching} GROUP BY projects.project_id ORDER BY MAX(threads.created_at) DESC, projects.project_id`;
    return { projects, threads: [], nextCursor: null };
  }
  const after = input.cursor ? yield* decode(input.cursor) : undefined;
  const rows = yield* sql<SuperAgentEarlierThreads["threads"][number]>`
    SELECT threads.thread_id AS threadId, threads.title, threads.created_at AS createdAt
    ${matching} AND threads.project_id = ${input.projectId}
    ${after ? sql`AND (threads.created_at,threads.thread_id) < (${after[0]},${after[1]})` : sql``}
    ORDER BY threads.created_at DESC, threads.thread_id DESC LIMIT 21`;
  const threads = rows.slice(0, 20);
  const last = threads.at(-1);
  return {
    projects: [],
    threads,
    nextCursor:
      rows.length > threads.length && last ? encode([last.createdAt, last.threadId]) : null,
  };
});
