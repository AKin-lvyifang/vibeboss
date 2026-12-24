import { isDelegatedAppThread, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { overviewHint, specIntro, taskHint } from "../../../vibeboss/ProjectMemoryText.ts";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProjectMemory from "../../../vibeboss/ProjectMemory.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ProjectMemoryToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** The calling thread's project folder (not its worktree) and title, for a main agent only. */
const mainCaller = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return yield* refuse("项目记忆只能在会话里写");
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const shell = yield* threads
    .getThreadShell(scope.thread.threadId)
    .pipe(Effect.orElseSucceed(() => null));
  if (shell === null) return yield* refuse("找不到这个会话");
  if (scope.thread.subagent === true || isDelegatedAppThread(shell)) {
    return yield* refuse(
      "你是被派活的成员，项目记忆只读。把结论写进交回结果，由主控决定是否并入。",
    );
  }
  const project = yield* projects.getById(shell.projectId).pipe(Effect.orElseSucceed(Option.none));
  if (Option.isNone(project)) return yield* refuse("找不到这个会话的项目");
  return {
    root: project.value.workspaceRoot,
    source: `会话“${shell.title}”`,
    threadId: scope.thread.threadId,
  };
});

const asFailure = (error: { readonly detail?: string; readonly message: string }) =>
  refuse(error.detail ?? error.message);

const hintFor = Effect.fn("ProjectMemory.hint")(
  function* (root: string, input: string, content?: string) {
    const known = ProjectMemory.classifyPath(input);
    if (typeof known === "string") return;
    if (content !== undefined) {
      if (known.kind === "current") return overviewHint(content);
      if (known.kind === "spec" && !specIntro(content).hasIntro)
        return "请在一级标题下补一行「介绍：管什么，什么时候要读」。";
    }
    if (known.kind !== "task") return;
    const current = yield* ProjectMemory.readFile(root, "current.md");
    const names = yield* ProjectMemory.taskNames(root);
    return taskHint(
      current.content,
      names,
      known.path.slice("tasks/".length, -3),
      content === undefined,
    );
  },
  Effect.orElseSucceed(() => undefined),
);

export const changeMemory = Effect.fn("ProjectMemory.changeMemory")(function* (
  caller: Effect.Success<typeof mainCaller>,
  path: string,
  content?: string,
) {
  const by = { author: "agent" as const, source: caller.source, threadId: caller.threadId };
  const archiveHint = content === undefined ? yield* hintFor(caller.root, path) : undefined;
  const result =
    content === undefined
      ? yield* ProjectMemory.archiveTask(caller.root, path, by, !!archiveHint)
      : yield* ProjectMemory.writeFile(caller.root, { path, content }, by);
  const hint =
    content === undefined ? archiveHint : yield* hintFor(caller.root, result.path, content);
  return { path: result.path, ...(hint ? { hint } : {}) };
}, Effect.mapError(asFailure));

export const layer = McpToolAccess.toLayer(ProjectMemoryToolkit, {
  project_memory_write: McpToolAccess.actsAsCaller(({ path, content }) =>
    Effect.flatMap(mainCaller, (caller) => changeMemory(caller, path, content)),
  ),
  project_memory_archive: McpToolAccess.actsAsCaller(({ path }) =>
    Effect.flatMap(mainCaller, (caller) => changeMemory(caller, path)),
  ),
});
