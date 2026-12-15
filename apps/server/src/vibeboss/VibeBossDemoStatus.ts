import {
  sameDemoSnapshot,
  VibeBossError,
  type ThreadId,
  type VibeBossDemoArrangeInput,
  type VibeBossDemoSnapshot,
  type VibeBossDemoSubscribeInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../project/ProjectService.ts";
import * as Library from "./DemoLibrary.ts";
import { panelAt, type Panel } from "./DemoSlots.ts";

const initial: VibeBossDemoSnapshot = { slots: [] };

export const subscribe = (panel: Panel) =>
  Library.statusChanges(panel.folder).pipe(
    Stream.scanEffect(
      () => initial,
      (previous) =>
        Library.locked(
          panel.folder,
          Library.load(panel).pipe(
            Effect.flatMap((state) => Library.snapshot(panel, state)),
            Effect.catch(() => Library.legacySnapshot(panel, previous)),
          ),
        ),
    ),
    Stream.drop(1),
    Stream.changesWith(sameDemoSnapshot),
  );

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const db = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* Project.ProjectService;
  // Even a subscription can import old versions. Never use a client-supplied cwd for migration.
  const resolve = Effect.fn("VibeBossDemoStatus.resolve")(function* (threadId: ThreadId) {
    const thread = yield* threads.getThreadShell(threadId);
    if (!thread || thread.deletedAt)
      return yield* new VibeBossError({ detail: "找不到 Demo 会话" });
    const project = yield* projects.getById(thread.projectId);
    if (Option.isNone(project)) return yield* new VibeBossError({ detail: "找不到 Demo 项目" });
    return panelAt(thread.worktreePath ?? project.value.workspaceRoot, threadId, "", fs, path, db);
  });
  return {
    subscribe: ({ threadId }: VibeBossDemoSubscribeInput) =>
      Stream.unwrap(
        resolve(threadId).pipe(
          Effect.map(subscribe),
          Effect.orElseSucceed(() => Stream.succeed(initial)),
        ),
      ),
    versions: Effect.fn("VibeBossDemoStatus.versions")(
      function* ({ threadId }: { threadId: ThreadId }) {
        const panel = yield* resolve(threadId);
        return yield* Library.locked(
          panel.folder,
          Effect.gen(function* () {
            const { libraryRevision } = yield* Library.load(panel);
            const versions = (yield* Library.versions(panel)).map(
              ({ order: _order, taskId: _taskId, migratedFrom: _source, ...version }) => version,
            );
            versions.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
            return { libraryRevision, versions };
          }),
        );
      },
      Effect.mapError((cause) => new VibeBossError({ detail: "无法读取 Demo 版本库", cause })),
    ),
    arrange: Effect.fn("VibeBossDemoStatus.arrange")(
      function* (input: VibeBossDemoArrangeInput) {
        return yield* Library.arrange(yield* resolve(input.threadId), input);
      },
      Effect.mapError((cause) => new VibeBossError({ detail: "无法更新 Demo 布局", cause })),
    ),
  };
});
