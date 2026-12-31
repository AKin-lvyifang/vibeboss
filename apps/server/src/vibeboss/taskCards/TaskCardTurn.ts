import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import type { ServerConfig } from "../../config.ts";
import type * as Progress from "./TaskCardProgress.ts";

// Turn start is below the task-card service in the layer graph. Scope the callback to its server.
type Reader = ReturnType<typeof Progress.make>["note"];
const readers = new WeakMap<ServerConfig["Service"], Reader>();
export const register = (config: ServerConfig["Service"], reader: Reader) =>
  Effect.acquireRelease(
    Effect.sync(() => readers.set(config, reader)),
    () =>
      Effect.sync(() => {
        if (readers.get(config) === reader) readers.delete(config);
      }),
  );
export function note(
  config: ServerConfig["Service"],
  run: OrchestrationV2Run,
  message: OrchestrationV2ConversationMessage,
) {
  const read = readers.get(config);
  if (!read) return Effect.succeed("");
  const user =
    message.createdBy === "user" &&
    !message.scheduledTaskId &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    !message.delegatedCompletion;
  return read(run.threadId, run.id, user, message.delegatedCompletion?.taskIds ?? []).pipe(
    Effect.catchCause((cause) => Effect.as(Effect.logWarning(cause), "")),
  );
}
