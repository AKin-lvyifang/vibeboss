import { isDelegatedAppThread, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Threads from "../../orchestration-v2/ThreadManagementService.ts";
import * as Rules from "../../vibeboss/VibeBoss.ts";
import * as Invocation from "../McpInvocationContext.ts";
const refuse = () =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "Only the configured lead in a main conversation can change these rules.",
  });
export const ruleLead = Effect.gen(function* () {
  const scope = yield* Invocation.McpInvocationContext;
  if (!scope.thread || scope.thread.subagent || scope.client) return yield* refuse();
  const threads = yield* Threads.ThreadManagementService;
  const shell = yield* threads.getThreadShell(scope.thread.threadId);
  if (
    !shell ||
    isDelegatedAppThread(shell) ||
    (yield* Rules.readConfig()).lead.providerInstanceId !== scope.thread.providerInstanceId
  )
    return yield* refuse();
  return shell;
}).pipe(Effect.mapError(refuse));
