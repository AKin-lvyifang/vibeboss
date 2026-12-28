import { isDelegatedAppThread } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import { read } from "../../../vibeboss/ProjectMemoryRead.ts";
import * as ProjectMemory from "../../../vibeboss/ProjectMemory.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ProjectMemoryToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** The calling thread's project folder (not its worktree) and title. */
const caller = Effect.fnUntraced(function* (write: boolean) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return yield* refuse("项目记忆只能在会话里访问");
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const shell = yield* threads
    .getThreadShell(scope.thread.threadId)
    .pipe(Effect.orElseSucceed(() => null));
  if (shell === null) return yield* refuse("找不到这个会话");
  if (write && (scope.thread.subagent === true || isDelegatedAppThread(shell))) {
    return yield* refuse(
      "你是被派活的成员，项目记忆只读。把结论写进交回结果，由主控决定是否并入。",
    );
  }
  const project = yield* projects.getById(shell.projectId).pipe(Effect.orElseSucceed(Option.none));
  if (Option.isNone(project)) return yield* refuse("找不到这个会话的项目");
  return {
    root: project.value.workspaceRoot,
    proxy: scope.toolExposure === "deferred-proxy",
    author: "agent" as const,
    source: `会话“${shell.title}”`,
    threadId: scope.thread.threadId,
  };
});

const invalid = Effect.mapError((error: { detail?: string; message: string }) =>
  refuse(error.detail ?? error.message),
);
export const layer = McpToolAccess.toLayer(ProjectMemoryToolkit, {
  project_memory_read: McpToolAccess.readsAsCaller(
    Effect.fnUntraced(function* (input) {
      const by = yield* caller(false);
      return yield* read(by.root, input, by.proxy).pipe(invalid);
    }),
  ),
  project_memory_write: McpToolAccess.actsAsCaller(
    Effect.fnUntraced(function* (input) {
      const by = yield* caller(true);
      const { path, version } = yield* ProjectMemory.writeFile(by.root, input, by).pipe(invalid);
      return { path, version };
    }),
  ),
  project_memory_archive: McpToolAccess.actsAsCaller(
    Effect.fnUntraced(function* (input) {
      const by = yield* caller(true);
      return yield* ProjectMemory.archiveTask(by.root, input.path, by).pipe(invalid);
    }),
  ),
});
