import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { Runtime } from "../../../vibeboss/taskCards/TaskCardRuntime.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as Access from "../../McpToolAccess.ts";
import { toolkit } from "./tools.ts";
const fail = (e: { detail: string; code: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: e.code + ": " + e.detail });
export const layer = Access.toLayer(
  toolkit,
  Effect.gen(function* () {
    const runtime = Option.getOrUndefined(yield* Effect.serviceOption(Runtime));
    const current = Effect.gen(function* () {
      const scope = yield* Invocation.McpInvocationContext;
      if (!runtime || !scope.thread || scope.client)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Thread required.",
        });
      const by = yield* runtime
        .caller(scope.thread.threadId, scope.thread.subagent)
        .pipe(Effect.mapError(fail));
      return { by, tools: runtime.tools };
    });
    return {
      task_card_open: Access.actsAsCaller((i) =>
        current.pipe(
          Effect.flatMap(({ by, tools }) => tools.open(by, i).pipe(Effect.mapError(fail))),
        ),
      ),
      task_card_read: Access.readsAsCaller((i) =>
        current.pipe(
          Effect.flatMap(({ by, tools }) => tools.read(by, i).pipe(Effect.mapError(fail))),
        ),
      ),
      task_card_update: Access.actsAsCaller((i) =>
        current.pipe(
          Effect.flatMap(({ by, tools }) => tools.update(by, i).pipe(Effect.mapError(fail))),
        ),
      ),
    };
  }),
);
