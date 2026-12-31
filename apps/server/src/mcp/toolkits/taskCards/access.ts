import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import { Runtime } from "../../../vibeboss/taskCards/TaskCardRuntime.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";

const launch = new Set(["delegate_task", "t3_thread_launch", "create_threads"]);
const rules = new Set([
  "vibeboss_rules_write",
  "vibeboss_rules_append",
  "vibeboss_rules_propose",
  "vibeboss_rules_restore",
]);
export const applies = (name: string) =>
  launch.has(name) ||
  rules.has(name) ||
  [
    "memory_propose",
    "personal_memory_update",
    "t3_thread_send",
    "pull_request_create",
    "task_card_open",
    "task_card_update",
  ].includes(name);
const deny = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
export const failure = (e: { code: string; detail: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: e.code + ": " + e.detail });
type Params = {
  card?: string | number;
  step?: string;
  threadId?: ThreadId;
  environmentId?: EnvironmentId;
  items?: { kind: string }[];
};
export const guard = Effect.fn("TaskCards.guard")(function* (
  runtime: Runtime["Service"],
  name: string,
  params: unknown,
  run: (input: unknown) => Effect.Effect<unknown, OrchestratorMcpFailure>,
) {
  const scope = yield* McpInvocationContext;
  if (!scope.thread || scope.client) return yield* run(params);
  const p = yield* runtime
    .caller(scope.thread.threadId, scope.thread.subagent)
    .pipe(Effect.mapError(failure));
  const input = params as Params;
  if (p.role === "super") {
    if (launch.has(name)) return yield* deny("Use task_card_open to dispatch to a project.");
    if (
      rules.has(name) ||
      (name === "memory_propose" && input.items?.some((i) => i.kind === "lead_rules"))
    )
      return yield* deny("Only the project lead can change lead rules.");
  }
  if (p.role === "member" && name.startsWith("task_card_"))
    return yield* deny("Members may only read their assigned card.");
  if (name === "personal_memory_update")
    return yield* run(params).pipe(Effect.provideService(Runtime, runtime));
  const send = name === "t3_thread_send" && p.role === "lead";
  if (
    send &&
    (input.step ||
      input.card !== undefined ||
      (input.threadId &&
        (yield* runtime.store.list(input.threadId).pipe(Effect.mapError(failure))).some(
          (c) => c.leadThreadId === p.threadId,
        )))
  ) {
    yield* runtime.tools.resolve(p, input, input.threadId).pipe(Effect.mapError(failure));
  }
  const result = yield* run(params);
  if (!result || typeof result !== "object") return result;
  if (name === "pull_request_create" && "created" in result && result.created === true)
    yield* runtime.tools.automatic(p).pipe(
      Effect.tap(() => runtime.refresh(p.threadId).pipe(Effect.catchCause(Effect.logWarning))),
      Effect.mapError(failure),
    );
  if (send && input.threadId && "taskId" in result && typeof result.taskId === "string") {
    yield* runtime.tools
      .attach(p, input, {
        taskId: result.taskId,
        threadId: input.threadId,
        environmentId: input.environmentId,
      })
      .pipe(Effect.mapError(failure));
  }
  return result;
});
