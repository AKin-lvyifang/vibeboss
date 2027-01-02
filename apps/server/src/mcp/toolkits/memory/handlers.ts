import * as Config from "../../../config.ts";
import * as SuperRuntime from "../../../vibeboss/superAgent/Runtime.ts";
import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import { isDelegatedAppThread } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import { read } from "../../../vibeboss/ProjectMemoryRead.ts";
import { Runtime as CardRuntime } from "../../../vibeboss/taskCards/TaskCardRuntime.ts";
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
export const layer = McpToolAccess.toLayer(
  ProjectMemoryToolkit,
  Effect.gen(function* () {
    const runtime = Option.getOrUndefined(yield* Effect.serviceOption(CardRuntime));
    return {
      project_memory_read: McpToolAccess.readsAsCaller(
        Effect.fnUntraced(function* (input) {
          const by = yield* caller(false);
          if (input.environmentId) {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            if (
              !runtime ||
              !isSuperAgent(by) ||
              !scope.thread ||
              scope.thread.subagent ||
              scope.client
            )
              return yield* refuse("只有当前 Super Agent 能读取其他电脑的项目记忆。");
            const to = yield* runtime.agent.environmentNamed(input.environmentId);
            if (to !== scope.environmentId) {
              if (!input.project) return yield* refuse("请指明另一台电脑上的项目。");
              const tasks = runtime.agent.peerTasks();
              if (scope.linkedEnvironments === false || !tasks)
                return yield* refuse("关联电脑不可用。");
              const who = yield* runtime.caller(by.threadId).pipe(invalid);
              const { project, environmentId: _environmentId, ...query } = input;
              return yield* tasks.readMemory(who, to, project, query, by.proxy).pipe(invalid);
            }
          }
          if (input.project !== undefined) {
            if (!isSuperAgent(by)) return yield* refuse("只能读取本项目的记忆。");
            const projects = yield* ProjectService.ProjectService;
            const matching = (yield* projects.listShells().pipe(invalid)).filter(
              (p) =>
                !p.archivedAt &&
                !isSuperAgent({ projectId: p.id }) &&
                (p.title === input.project || p.id === input.project),
            );
            if (matching.length !== 1) {
              return yield* refuse(
                "没有找到这个项目。读你自己的记忆不填 project，读别的项目先用 t3_project_list 查编号。",
              );
            }
            return yield* read(matching[0]!.workspaceRoot, input, by.proxy).pipe(invalid);
          }
          return yield* read(by.root, input, by.proxy).pipe(invalid);
        }),
      ),
      project_memory_write: McpToolAccess.actsAsCaller(
        Effect.fnUntraced(function* (input) {
          const by = yield* caller(true);
          if (isSuperAgent(by)) {
            const host = SuperRuntime.get((yield* Config.ServerConfig).stateDir);
            const threads = yield* ThreadManagementService.ThreadManagementService;
            const run = ThreadManagementService.latestActiveRun(
              yield* threads.getThreadRecords(by.threadId, ["runs"]).pipe(invalid),
            );
            if (!host || !run?.rootNodeId) return yield* refuse("找不到 Super Agent 的活动回合。");
            if (input.path === "decisions.md" && !host.mergingMemory(run.id))
              return yield* refuse("定过的事请用 task_card_update 的 decided 记到对应的任务卡上。");
            return yield* host.profile
              .write(input, { runId: run.id, nodeId: run.rootNodeId })
              .pipe(invalid);
          }
          const known = ProjectMemory.classifyPath(input.path);
          if (runtime && typeof known !== "string" && known.kind === "task") {
            return yield* runtime.files
              .write(by, { ...input, path: known.path }, () =>
                runtime.caller(by.threadId).pipe(Effect.flatMap((p) => runtime.tools.automatic(p))),
              )
              .pipe(invalid);
          }
          const { path, version } = yield* ProjectMemory.writeFile(by.root, input, by).pipe(
            invalid,
          );
          return { path, version };
        }),
      ),
      project_memory_archive: McpToolAccess.actsAsCaller(
        Effect.fnUntraced(function* (input) {
          const by = yield* caller(true);
          if (isSuperAgent(by)) return yield* refuse("专属记忆没有归档任务。");
          return yield* ProjectMemory.archiveTask(by.root, input.path, by).pipe(invalid);
        }),
      ),
    };
  }),
);
