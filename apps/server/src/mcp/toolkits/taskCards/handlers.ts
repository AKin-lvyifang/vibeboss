import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { Runtime } from "../../../vibeboss/taskCards/TaskCardRuntime.ts";
import { advise } from "../../../vibeboss/taskCards/TaskCardTools.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as Access from "../../McpToolAccess.ts";
import { toolkit } from "./tools.ts";
const fail = (e: { detail: string; code: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: e.code + ": " + e.detail });
export const layer = Access.toLayer(
  toolkit,
  Effect.gen(function* () {
    const runtime = Option.getOrUndefined(yield* Effect.serviceOption(Runtime));
    const current = Effect.fn("taskCards.current")(function* <
      I extends { environmentId?: EnvironmentId },
    >(input: I) {
      const scope = yield* Invocation.McpInvocationContext;
      if (!runtime || !scope.thread || scope.client)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Thread required.",
        });
      const by = yield* runtime
        .caller(scope.thread.threadId, scope.thread.subagent)
        .pipe(Effect.mapError(fail));
      const { environmentId } = input;
      const to =
        environmentId &&
        (yield* runtime.tools
          .computer(environmentId, runtime.agent.environmentNamed)
          .pipe(Effect.mapError(fail)));
      return {
        i: to ? { ...input, environmentId: to } : input,
        by,
        tools: runtime.tools,
        tasks: scope.linkedEnvironments === false ? undefined : runtime.agent.peerTasks(),
        self: scope.environmentId,
      };
    });
    return {
      task_card_open: Access.actsAsCaller((asked) =>
        current(asked).pipe(
          Effect.flatMap(({ i, by, tools, tasks, self }) => {
            const { environmentId, ...input } = i;
            if (environmentId && environmentId !== self) {
              if (!tasks)
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "capability_denied",
                    message: "关联电脑不可用。",
                  }),
                );
              return tasks.run(by, { kind: "open", input: i }).pipe(Effect.mapError(fail));
            }
            return tools.open(by, input).pipe(Effect.mapError(fail));
          }),
        ),
      ),
      task_card_read: Access.readsAsCaller((asked) =>
        current(asked).pipe(
          Effect.flatMap(({ i, by, tools, tasks, self }) => {
            const { environmentId, ...input } = i;
            if (environmentId && environmentId !== self) {
              if (!tasks)
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "capability_denied",
                    message: "关联电脑不可用。",
                  }),
                );
              return tasks.run(by, { kind: "read", input: i }).pipe(
                Effect.map((result) => advise(by, result)),
                Effect.mapError(fail),
              );
            }
            const read = tools.read(by, input).pipe(
              Effect.map((result) => advise(by, result)),
              Effect.mapError(fail),
            );
            if (by.role !== "super" || environmentId || !tasks || i.card || i.cards?.length)
              return read;
            return Effect.gen(function* () {
              const result = yield* read;
              const summaries = yield* tasks.list(i).pipe(Effect.mapError(fail));
              return { ...result, summaries };
            });
          }),
        ),
      ),
      task_card_update: Access.actsAsCaller((asked) =>
        current(asked).pipe(
          Effect.flatMap(({ i, by, tools, tasks, self }) => {
            const { environmentId, ...input } = i;
            if (environmentId && environmentId !== self) {
              if (!tasks)
                return Effect.fail(
                  new OrchestratorMcpFailure({
                    code: "capability_denied",
                    message: "关联电脑不可用。",
                  }),
                );
              return tasks.run(by, { kind: "update", input: i }).pipe(Effect.mapError(fail));
            }
            return tools.update(by, input).pipe(Effect.mapError(fail));
          }),
        ),
      ),
    };
  }),
);
