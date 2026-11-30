import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Today from "../../../vibeboss/today/Today.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TodayToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const MAX_CHARS = 8000;

export const layer = McpToolAccess.toLayer(TodayToolkit, {
  today_goals_read: McpToolAccess.actsAsCaller(() =>
    Today.goalsText().pipe(Effect.map((text) => ({ text }))),
  ),
  today_goals_write: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const text = input.text.trim();
      if (text === "") return yield* refuse("The goals text is empty; send the whole text.");
      if (text.length > MAX_CHARS) return yield* refuse(`Keep it under ${MAX_CHARS} characters.`);
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const shell =
        scope.thread === undefined
          ? null
          : yield* threads
              .getThreadShell(scope.thread.threadId)
              .pipe(Effect.orElseSucceed(() => null));
      yield* Today.saveGoals(text, shell?.title ?? "智能体").pipe(
        Effect.mapError((error) => refuse(error.detail)),
      );
      return { characters: text.length };
    }),
  ),
});
