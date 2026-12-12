import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as KnowledgeSearch from "../../../vibeboss/KnowledgeSearch.ts";
import * as KnowledgeSelection from "../../../vibeboss/KnowledgeSelection.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { KnowledgeToolkit } from "./tools.ts";

const failed = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const selectedCategories = Effect.fn("VibeBossKnowledgeTool.selectedCategories")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.thread) return null;
  const { threadId } = scope.thread;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const thread = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  if (!thread) return yield* failed({ message: "找不到这个会话，无法确认知识库分类。" });
  return yield* KnowledgeSelection.selectedCategories({ threadId, projectId: thread.projectId });
});

export const layer = McpToolAccess.toLayer(KnowledgeToolkit, {
  knowledge_search: McpToolAccess.reads(({ query, topK, path }) =>
    Effect.gen(function* () {
      return yield* KnowledgeSearch.searchPassages(
        query,
        Math.min(20, Math.max(1, Math.round(topK ?? 8))),
        yield* selectedCategories(),
        path,
      ).pipe(Effect.mapError(failed));
    }),
  ),
  knowledge_read: McpToolAccess.reads(({ path }) =>
    Effect.gen(function* () {
      return yield* KnowledgeSearch.readDocument(path, yield* selectedCategories()).pipe(
        Effect.mapError(failed),
      );
    }),
  ),
});
