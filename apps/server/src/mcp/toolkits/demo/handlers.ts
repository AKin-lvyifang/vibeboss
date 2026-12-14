import { isDelegatedAppThread } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as DemoFiles from "../../../vibeboss/DemoFiles.ts";
import * as Slots from "../../../vibeboss/DemoSlots.ts";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DemoToolkit } from "./tools.ts";

const refuse = DemoFiles.refuse;
export { pageTitle } from "../../../vibeboss/DemoSlots.ts";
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
  const panel = Slots.panelAt(
    root,
    owner.id,
    Slots.agentName(
      providers.find((p) => p.instanceId === id),
      id,
    ),
    fs,
    path,
  );
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const reservation = Option.isSome(sql) ? yield* Slots.binding(sql.value, caller.id) : null;
  return {
    panel,
    reservation: reservation?.state === "full" && reservation.slot === 0 ? null : reservation,
    child: isDelegatedAppThread(caller),
    cwd: caller.worktreePath ?? project.value.workspaceRoot,
  };
});
export const layer = McpToolAccess.toLayer(DemoToolkit, {
  demo_open: McpToolAccess.actsAsCaller((i) =>
    Effect.gen(function* () {
      const { panel, reservation, child, cwd } = yield* demoPanel;
      return yield* Slots.locked(
        panel.folder,
        Effect.gen(function* () {
          if (reservation) {
            yield* Slots.owns(panel, reservation, reservation.slot);
            yield* DemoFiles.outputRoot(panel, cwd);
            return {
              slot: reservation.slot,
              page: panel.path.join(cwd, Slots.outputFile(reservation.task_id, panel.path.sep)),
            };
          }
          if (child && i.newRound)
            return yield* refuse("Only the parent can start a new demo round.");
          const slot = yield* Slots.open(panel, { ...i, child });
          if (!slot) return yield* refuse("This round already holds 3 demos.");
          return { slot: slot.slot, page: slot.page };
        }),
      );
    }),
  ),
  demo_progress: McpToolAccess.actsAsCaller(({ slot, progress }) =>
    Effect.gen(function* () {
      const { panel, reservation, child } = yield* demoPanel;
      return yield* Slots.locked(
        panel.folder,
        Effect.gen(function* () {
          const status = reservation
            ? yield* Slots.owns(panel, reservation, slot)
            : yield* Slots.openedSlot(panel, slot);
          if (child && status.taskId && !reservation)
            return yield* refuse("This slot belongs to another task.");
          if (reservation && status.progress === 100)
            return yield* refuse("This demo has already been submitted.");
          const value = Math.min(99, Math.max(0, Math.round(progress)));
          yield* Slots.writeStatus(panel, slot, {
            ...Slots.slotAssignment(status),
            progress: value,
          });
          return { slot, progress: value };
        }),
      );
    }),
  ),
  demo_submit: McpToolAccess.actsAsCaller(({ slot }) =>
    Effect.gen(function* () {
      const { panel, reservation, cwd, child } = yield* demoPanel;
      return yield* Slots.locked(
        panel.folder,
        Effect.gen(function* () {
          if (reservation) yield* Slots.owns(panel, reservation, slot, "submit");
          if (child && !reservation && (yield* Slots.openedSlot(panel, slot)).taskId)
            return yield* refuse("This slot belongs to another task.");
          return yield* Slots.submit(
            panel,
            slot,
            reservation
              ? { cwd, file: Slots.outputFile(reservation.task_id, panel.path.sep) }
              : undefined,
          );
        }),
      );
    }),
  ),
});
