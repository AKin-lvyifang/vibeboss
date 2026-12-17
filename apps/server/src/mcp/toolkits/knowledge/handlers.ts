import { OrchestratorMcpFailure, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as KnowledgeSearch from "../../../vibeboss/KnowledgeSearch.ts";
import * as KnowledgeSelection from "../../../vibeboss/KnowledgeSelection.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { KnowledgeToolkit } from "./tools.ts";

const failed = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const accessFor = Effect.fn("VibeBossKnowledgeTool.accessFor")(function* (threadId: ThreadId) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const thread = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  if (!thread || thread.deletedAt !== null) return null;
  const access = yield* KnowledgeSelection.localAccess({ threadId, projectId: thread.projectId });
  return access && { ...access, projectId: thread.projectId };
});

// Some transports serve a subset of toolkits. Resolve only on discovery, once per request.
export const makeAvailability = Effect.gen(function* () {
  const services = yield* Effect.all({
    threads: Effect.serviceOption(ThreadManagementService.ThreadManagementService),
    config: Effect.serviceOption(ServerConfig.ServerConfig),
    fs: Effect.serviceOption(FileSystem.FileSystem),
    path: Effect.serviceOption(Path.Path),
  }).pipe(Effect.map(Option.all));
  return (threadId: ThreadId) =>
    Option.isNone(services)
      ? Effect.succeed(false)
      : accessFor(threadId).pipe(
          Effect.provideService(
            ThreadManagementService.ThreadManagementService,
            services.value.threads,
          ),
          Effect.provideService(ServerConfig.ServerConfig, services.value.config),
          Effect.provideService(FileSystem.FileSystem, services.value.fs),
          Effect.provideService(Path.Path, services.value.path),
          Effect.map((access) => access !== null),
        );
});

const withAccess = Effect.fn("VibeBossKnowledgeTool.withAccess")(function* <
  A,
  E extends { readonly message: string },
  R,
>(read: (categories: ReadonlyArray<string> | null) => Effect.Effect<A, E, R>) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "Knowledge");
  const { threadId } = thread;
  const access = yield* accessFor(threadId);
  if (!access) return yield* failed({ message: "此会话未加载本地知识库。" });
  let changed = false;
  yield* KnowledgeSelection.watchSelection((change) =>
    Effect.sync(() => {
      if (
        change.threadId === threadId ||
        (change.asProjectDefault && change.projectId === access.projectId)
      )
        changed = true;
    }),
  );
  const result = yield* read(access.categories).pipe(Effect.mapError(failed));
  const current = yield* accessFor(threadId);
  if (
    changed ||
    !current ||
    current.folder !== access.folder ||
    current.projectId !== access.projectId ||
    !Equal.equals(current.categories, access.categories)
  ) {
    return yield* failed({ message: "知识库选择已变更，请重新查询。" });
  }
  return result;
}, Effect.scoped);

export const layer = McpToolAccess.toLayer(KnowledgeToolkit, {
  knowledge_search: McpToolAccess.readsAsCaller(({ query, topK, path }) =>
    withAccess((categories) =>
      KnowledgeSearch.searchPassages(
        query,
        Math.min(20, Math.max(1, Math.round(topK ?? 8))),
        categories,
        path,
      ),
    ),
  ),
  knowledge_read: McpToolAccess.readsAsCaller(({ path }) =>
    withAccess((categories) => KnowledgeSearch.readDocument(path, categories)),
  ),
});
