import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import {
  sameDemoSnapshot,
  type VibeBossDemoAdoptInput,
  type VibeBossDemoAnnotateInput,
  type VibeBossDemoArrangeInput,
  type VibeBossDemoSnapshot,
  type VibeBossDemoSubscribeInput,
} from "@t3tools/contracts/vibebossDemo";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import * as Project from "../project/ProjectService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as Feedback from "./DemoFeedback.ts";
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

const build = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const db = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* Project.ProjectService;
  const sendToThread = yield* ThreadMessageIntake.makeAttachmentSender;
  const sending = yield* Effect.context<
    | DocumentText.DocumentText
    | FileSystem.FileSystem
    | ServerConfig.ServerConfig
    | ThreadManagement.ThreadManagementService
  >();
  // Even a subscription can import old versions. Never use a client-supplied cwd for migration.
  const resolve = Effect.fn("VibeBossDemoStatus.resolve")(function* (threadId: ThreadId) {
    const thread = yield* threads.getThreadShell(threadId);
    if (!thread || thread.deletedAt)
      return yield* new VibeBossError({ detail: "找不到 Demo 会话" });
    const project = yield* projects.getById(thread.projectId);
    if (Option.isNone(project)) return yield* new VibeBossError({ detail: "找不到 Demo 项目" });
    return {
      ...panelAt(thread.worktreePath ?? project.value.workspaceRoot, threadId, "", fs, path, db),
      projectId: thread.projectId,
    };
  });
  const feedback = Effect.fn("VibeBossDemoStatus.feedback")(
    function* (
      input: VibeBossDemoAdoptInput | VibeBossDemoAnnotateInput,
      adoptTaskCard?: Feedback.AdoptTaskCard,
    ) {
      const panel = yield* resolve(input.threadId);
      // A retry after dispatch but before panel.json was replaced replays the same command.
      const id = `demo:${input.threadId.length}:${input.threadId}:${input.requestId}`;
      return yield* Feedback.record(
        panel,
        input,
        (text, attachments) =>
          sendToThread({
            projectId: panel.projectId,
            threadId: panel.threadId,
            commandId: CommandId.make(id),
            messageId: MessageId.make(id),
            text,
            attachments,
            mode: "queue",
            createdBy: "user",
            creationSource: "server",
            retryable: false,
          }).pipe(
            Effect.provideContext(sending),
            Effect.asVoid,
            Effect.mapError(
              (cause) =>
                new VibeBossError({
                  detail: "无法发送给做这一稿的会话，请检查会话是否可用。",
                  cause,
                }),
            ),
          ),
        adoptTaskCard,
      );
    },
    Effect.mapError((cause) =>
      cause._tag === "VibeBossError"
        ? cause
        : new VibeBossError({ detail: "无法读取或保存 Demo 反馈。", cause }),
    ),
  );
  return {
    adopt: (input: VibeBossDemoAdoptInput, adoptTaskCard?: Feedback.AdoptTaskCard) =>
      feedback(input, adoptTaskCard),
    versionsForCard: Effect.fn("VibeBossDemoStatus.versionsForCard")(
      function* (threadId: ThreadId, cardId: string, excludeAuthor?: string) {
        return yield* Library.versionsForCard(yield* resolve(threadId), cardId, excludeAuthor);
      },
      Effect.mapError((cause) => new VibeBossError({ detail: "无法读取选稿列表", cause })),
    ),
    annotate: (input: VibeBossDemoAnnotateInput) => feedback(input),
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
            for (const version of versions) Library.requestThumbnail(panel, version);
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

// Both the task card tools and WebSocket handlers use the same server-scoped library.
class Demo extends Context.Service<Demo, Effect.Success<typeof build>>()(
  "t3/vibeboss/VibeBossDemoStatus/Demo",
) {}
export const layer = Layer.effect(Demo, build);
export const makeWithAdoption = Effect.fn("VibeBossDemoStatus.makeWithAdoption")(function* (
  adoptTaskCard?: Feedback.AdoptTaskCard,
) {
  const demo = Option.getOrUndefined(yield* Effect.serviceOption(Demo)) ?? (yield* build);
  return {
    ...demo,
    adopt: (input: VibeBossDemoAdoptInput, onAdopt = adoptTaskCard) => demo.adopt(input, onAdopt),
  };
});

export const make = makeWithAdoption();
