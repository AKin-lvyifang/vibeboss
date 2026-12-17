import { isDelegatedAppThread, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../../../config.ts";
import * as Recall from "../../../vibeboss/TasteRecall.ts";
import * as Design from "../../../vibeboss/TasteDesign.ts";
import * as DemoFiles from "../../../vibeboss/DemoFiles.ts";
import * as Slots from "../../../vibeboss/DemoSlots.ts";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DemoToolkit } from "./tools.ts";

const refuse = DemoFiles.refuse;
export { pageTitle } from "../../../vibeboss/DemoFiles.ts";
const demoPanel = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.thread) return yield* refuse("Demos require a thread.");
  const threads = yield* ThreadManagementService.ThreadManagementService,
    projects = yield* ProjectService.ProjectService;
  const shellOf = (id: typeof scope.thread.threadId) =>
    threads.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
  const caller = yield* shellOf(scope.thread.threadId);
  if (!caller) return yield* refuse("Thread not found.");
  if (caller.delegatedFrom)
    return yield* refuse("Remote designs were not handed in to the parent panel.");
  const parentId = caller.lineage.parentThreadId;
  const owner =
    isDelegatedAppThread(caller) && parentId !== null
      ? ((yield* shellOf(parentId)) ?? caller)
      : caller;
  const project = yield* projects.getById(owner.projectId).pipe(Effect.orElseSucceed(Option.none));
  if (Option.isNone(project)) return yield* refuse("This thread's project was not found.");
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // The panel reads the same root the conversation works in: its worktree when it has one.
  const root = owner.worktreePath ?? project.value.workspaceRoot;

  const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
  const id = scope.thread.providerInstanceId;
  const db = yield* SqlClient.SqlClient;
  const panel = Slots.panelAt(
    root,
    owner.id,
    Slots.agentName(
      providers.find((p) => p.instanceId === id),
      id,
    ),
    fs,
    path,
    db,
  );
  const reservation = yield* Slots.binding(db, caller.id);
  if (reservation && reservation.parent_id !== owner.id)
    return yield* refuse("Demo parent thread not found.");
  const workspaceFor = Effect.fn("DemoPanel.workspaceFor")(function* (id: string) {
    const author = yield* shellOf(ThreadId.make(id));
    if (
      !author ||
      author.lineage.parentThreadId !== owner.id ||
      author.projectId !== owner.projectId
    )
      return yield* refuse("Demo draft owner not found.");
    return author.worktreePath ?? project.value.workspaceRoot;
  });
  return {
    panel,
    workspaceFor,
    supplement: Effect.fn("DemoPanel.supplement")(function* (via: Design.ToolSignal) {
      const root = (yield* Config.ServerConfig).stateDir;
      const state = Recall.active(root);
      if (
        !state?.settings.judgeModel ||
        !caller.activeRunId ||
        !Recall.enabled(root) ||
        scope.client ||
        caller.providerInstanceId !== id
      )
        return {};
      const tasteMemory = yield* Design.supplement(
        db,
        state.stop,
        caller.id,
        caller.activeRunId,
        via,
      );
      return tasteMemory ? { tasteMemory } : {};
    }),
    actor: {
      id: caller.id,
      reservation,
      child: isDelegatedAppThread(caller),
      cwd: caller.worktreePath ?? project.value.workspaceRoot,
    },
  };
});
export const layer = McpToolAccess.toLayer(DemoToolkit, {
  demo_open: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { panel, actor, supplement } = yield* demoPanel;
      const receipt = yield* Slots.open(panel, actor, input);
      if (input.agent || input.waiting) return receipt;
      return { ...receipt, ...(yield* supplement("demo_open")) };
    }),
  ),
  demo_progress: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { panel, actor, supplement } = yield* demoPanel;
      const { firstOwnProgress, ...receipt } = yield* Slots.progress(panel, actor, input);
      if (!firstOwnProgress) return receipt;
      return { ...receipt, ...(yield* supplement("demo_progress")) };
    }),
  ),
  demo_submit: McpToolAccess.actsAsCaller((input) =>
    Effect.flatMap(demoPanel, ({ panel, actor, workspaceFor }) =>
      Slots.submit(panel, actor, input, workspaceFor),
    ),
  ),
});
