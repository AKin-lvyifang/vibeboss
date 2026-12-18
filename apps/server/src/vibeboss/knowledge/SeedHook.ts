import type { OrchestrationV2Run, OrchestrationV2StoredEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

// Bound to the live server's database, never projection rebuilds or imports.
type Hook = (
  input: { ids: readonly string[] } | { run: OrchestrationV2Run },
) => Effect.Effect<void>;
const hooks = new WeakMap<SqlClient.SqlClient, Hook>();
export const register = (db: SqlClient.SqlClient, hook: Hook) =>
  Effect.acquireRelease(
    Effect.sync(() => hooks.set(db, hook)),
    () =>
      Effect.sync(() => {
        if (hooks.get(db) === hook) hooks.delete(db);
      }),
  );

export const prepare = Effect.fnUntraced(function* (
  db: SqlClient.SqlClient,
  command: string,
  events: readonly OrchestrationV2StoredEvent[],
) {
  const hook = hooks.get(db);
  if (!hook || (command !== "message.dispatch" && command !== "thread.create")) return Effect.void;
  const ids = events.flatMap(({ event: e }) =>
    e.type === "message.updated" &&
    e.payload.role === "user" &&
    e.payload.createdBy === "user" &&
    (e.payload.creationSource === "web" || e.payload.creationSource === "mobile")
      ? [e.payload.id]
      : [],
  );
  if (!ids.length) return Effect.void;
  // A queue promotion, edit or redelivery must never collect a message sent while off.
  const prior = yield* db<{
    message_id: string;
  }>`SELECT message_id FROM orchestration_v2_projection_messages WHERE message_id IN ${db.in(ids)}`;
  const fresh = ids.filter((id) => !prior.some((p) => p.message_id === id));
  return fresh.length ? hook({ ids: fresh }) : Effect.void;
});

export function finish(db: SqlClient.SqlClient, run: OrchestrationV2Run) {
  switch (run.status) {
    case "completed":
    case "failed":
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return hooks.get(db)?.({ run }) ?? Effect.void;
    default:
      return Effect.void;
  }
}
