import type * as SqlClient from "effect/sql/SqlClient";

/** Projection aliases m (message) and t (thread). Forwarded guest messages also have createdBy=user. */
export const ownerMessageFilter = (sql: SqlClient.SqlClient) => sql`
  m.role = 'user' AND json_extract(m.payload_json, '$.createdBy') = 'user'
  AND json_extract(m.payload_json, '$.scheduledTaskId') IS NULL
  AND json_extract(m.payload_json, '$.senderThreadId') IS NULL
  AND json_extract(m.payload_json, '$.linkedSender') IS NULL
  AND json_extract(m.payload_json, '$.context.guest') IS NULL
  AND t.deleted_at IS NULL AND json_extract(t.payload_json, '$.delegatedFrom') IS NULL
  AND coalesce(json_extract(t.payload_json, '$.lineage.relationshipToParent'), '') != 'subagent'`;
