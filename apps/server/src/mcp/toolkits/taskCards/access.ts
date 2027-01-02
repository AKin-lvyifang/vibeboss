import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import { reminder } from "../../../vibeboss/taskCards/TaskCardProgress.ts";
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
    "task_cancel",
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
  taskId?: string;
  brief?: string;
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
  const before =
    send && input.threadId
      ? yield* runtime.store.list(input.threadId).pipe(Effect.orElseSucceed(() => []))
      : [];
  const previous = before.find(
    (c) => c.leadThreadId === p.threadId && c.roles.some((r) => r.threadId === input.threadId),
  );
  const role = previous?.roles.findLast((r) => r.threadId === input.threadId);
  if (send && (input.step || input.card !== undefined || previous))
    yield* runtime.tools.resolve(p, input, input.threadId).pipe(Effect.mapError(failure));
  const result = yield* run(params);
  if (!result || typeof result !== "object") return result;
  if (name === "pull_request_create" && "created" in result && result.created === true) {
    yield* runtime.tools.automatic(p).pipe(Effect.mapError(failure));
    yield* runtime.refresh(p.threadId).pipe(Effect.catchCause(Effect.logWarning));
    if (p.role === "lead" && "number" in result && typeof result.number === "number") {
      const url =
        "url" in result && typeof result.url === "string" ? result.url : String(result.number);
      yield* runtime.progress
        .work(p.threadId, "pr:" + url, "新建 PR #" + result.number, p.runId)
        .pipe(Effect.catchCause(Effect.logWarning));
    }
  }
  if (name === "task_cancel" && p.role === "lead" && input.taskId) {
    const binding = yield* runtime.store
      .owner(input.taskId)
      .pipe(Effect.orElseSucceed(() => undefined));
    const c = binding
      ? yield* runtime.store.get(binding.id).pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
    if (c?.leadThreadId === p.threadId)
      return {
        ...result,
        taskCardReminder: reminder(
          c,
          binding?.step ?? undefined,
          "status" in result && result.status === "completed",
        ),
      };
  }
  if (send && input.threadId && "taskId" in result && typeof result.taskId === "string") {
    const binding = yield* runtime.tools
      .attach(p, input, {
        taskId: result.taskId,
        brief: input.brief,
        threadId: input.threadId,
        environmentId: input.environmentId,
      })
      .pipe(Effect.result);
    if (binding._tag === "Failure") {
      yield* Effect.logWarning("Could not register sent follow-up", binding.failure);
      return { ...result, taskCardReminder: "消息已送出，未登记到任务卡，请勿重复发送。" };
    }
  }
  if (previous && role)
    return { ...result, taskCardReminder: reminder(previous, role.stepId, role.state === "done") };
  return result;
});
