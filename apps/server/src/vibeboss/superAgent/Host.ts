import * as Semaphore from "effect/Semaphore";
import * as Replica from "./Replica.ts";
import { HANDOVER_REFUSAL } from "../../orchestration-v2/UserFacingErrors.ts";
import * as Tools from "./Tools.ts";
import { CommandId, type MessageId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  isCompactionCommandMessage,
  type OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { resolveRuntimeMode } from "../../mcp/delegatedTaskModes.ts";
import {
  OrchestratorProviderSelectionBusyError,
  OrchestratorV2,
} from "../../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ownerMessageFilter } from "../ownerMessages.ts";
import * as Memory from "../ProjectMemory.ts";
import * as Rules from "../VibeBoss.ts";
import * as Targets from "../RuleTargets.ts";
import * as RuleDelivery from "../RuleDelivery.ts";
import { atomic } from "../RulesVersions.ts";
import type * as Cards from "../taskCards/TaskCards.ts";
import { Runtime as TaskCardRuntime } from "../taskCards/TaskCardRuntime.ts";
import * as Setup from "./Setup.ts";
import * as Profile from "./Profile.ts";
import * as ProjectPurpose from "./ProjectPurpose.ts";
import * as Identity from "./Identity.ts";
import { projectId, threadId, isSuperAgent } from "./Identity.ts";
import * as Delivery from "./Delivery.ts";
import { driver } from "./SuperAgent.ts";

type Command = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;
export const make = Effect.fn("SuperAgent.Host")(function* ({
  store,
  agent,
}: Effect.Success<ReturnType<typeof Cards.make>>) {
  const { stateDir } = yield* Config.ServerConfig;
  const runtime = Option.getOrUndefined(yield* Effect.serviceOption(TaskCardRuntime));
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const root = yield* Identity.root;
  const projects = yield* ProjectService,
    launches = yield* ThreadLaunchService,
    engine = yield* OrchestratorV2;
  const projections = yield* ProjectionStoreV2;
  const registry = yield* ProviderRegistry,
    settings = yield* ServerSettingsService;
  const environment = yield* ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const sql = yield* SqlClient.SqlClient;
  const scope = yield* Effect.scope;
  const env = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | Config.ServerConfig | ServerSettingsService
  >();
  const choices = Effect.gen(function* () {
    const current = yield* settings.getSettings;
    const providers = yield* registry.getProviders;
    const drivers = providers
      .filter((p) => p.instanceId !== "devReplay" && (p.enabled || p.driver === "grok"))
      .map((p) =>
        driver(
          p.instanceId,
          p.driver,
          p.displayName ?? PROVIDER_DISPLAY_NAMES[p.driver] ?? p.instanceId,
          p.enabled && p.installed,
          current.providerInstances[p.instanceId]?.config,
        ),
      );
    const usable = providers.filter((p) =>
      drivers.some((d) => d.available && d.providerInstanceId === p.instanceId),
    );
    const preferred = current.defaultModelSelection;
    const provider =
      usable.find((p) => p.instanceId === preferred?.instanceId) ??
      usable.find((p) => p.models.length);
    const model = (provider?.models.find((m) => m.isDefault) ?? provider?.models[0])?.slug;
    return {
      drivers,
      modelSelection:
        provider && preferred?.instanceId === provider.instanceId
          ? preferred
          : provider && model
            ? { instanceId: provider.instanceId, model }
            : null,
    };
  }).pipe(Effect.mapError(Profile.failed));
  const profile = yield* Profile.make({
    root,
    environmentId,
    store,
    state: agent.state,
    providers: registry.getProviders,
    remember: (change) => {
      if (!change.position) return Effect.void;
      const text = (change.after || change.before)
        .replaceAll(/\*\*|==/gu, "")
        .replaceAll(/\s+/gu, " ")
        .slice(0, 300);
      return engine
        .dispatch({
          type: "task_card.record",
          commandId: CommandId.make("remember:" + change.id + ":" + change.revision),
          threadId,
          ...change.position,
          record: {
            recordId: "remember:" + change.id,
            threadId,
            revision: change.revision,
            body: { kind: "remembered", changeId: change.id, text, undone: change.undone },
          },
        })
        .pipe(Effect.asVoid, Effect.mapError(Profile.failed));
    },
  });
  const busyError = Schema.is(OrchestratorProviderSelectionBusyError);
  let follows = 0;
  /** A new default model reaches the conversation too, after the reply that is being written. */
  const follow = Effect.fn("SuperAgent.follow")(function* (modelSelection: ModelSelection) {
    const mine = ++follows;
    const before = (yield* engine.getThreadShell(threadId))?.modelSelection;
    if (!before) return;
    const apply = Effect.gen(function* () {
      const current = (yield* engine.getThreadShell(threadId))?.modelSelection;
      // A later choice, here or in the conversation, wins over one that still waits.
      if (mine !== follows || !current || !modelSelectionsEqual(current, before)) return;
      if (modelSelectionsEqual(current, modelSelection)) return;
      yield* engine.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make(
          "super-agent-model:" + mine + ":" + (yield* Clock.currentTimeMillis),
        ),
        threadId,
        modelSelection,
      });
    });
    yield* apply.pipe(
      Effect.catchIf(busyError, () =>
        apply.pipe(
          Effect.retry({
            while: busyError,
            schedule: Schedule.spaced("2 seconds").pipe(Schedule.upTo({ duration: "1 day" })),
          }),
          Effect.catch((cause) => Effect.logWarning("Super Agent kept its model", cause)),
          Effect.forkIn(scope),
        ),
      ),
    );
  }, Effect.mapError(Profile.failed));
  const local: import("./SuperAgent.ts").Host = {
    environmentId,
    label: environment.getDescriptor.pipe(Effect.map((d) => d.label)),
    choices,
    follow,
    ensure: Effect.fn("SuperAgent.ensure")(function* (modelSelection) {
      yield* fs.makeDirectory(root, { recursive: true });
      const existing = yield* projects.getById(projectId);
      if (Option.isNone(existing))
        yield* projects.bootstrap({
          commandId: CommandId.make("open:" + projectId),
          projectId,
          title: "Super Agent",
          workspaceRoot: root,
        });
      else if (existing.value.workspaceRoot !== root)
        return yield* Profile.error("conflict", "专属项目目录已变化。");
      if (yield* engine.getThreadShell(threadId)) return yield* follow(modelSelection);
      const provider = (yield* registry.getProviders).find(
        (p) => p.instanceId === modelSelection.instanceId,
      );
      const runtimeMode = yield* resolveRuntimeMode(
        (yield* settings.getSettings).defaultRuntimeMode,
        undefined,
        { modelSelection, supportedRuntimeModes: provider?.supportedRuntimeModes },
      );
      yield* launches.launch({
        threadId,
        commandId: CommandId.make("open:" + threadId),
        title: "Super Agent",
        titleRenamed: true,
        projectId,
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        createdBy: "user",
        creationSource: "server",
      });
    }, Effect.mapError(Profile.failed)),
  };
  const visible = projects
    .listShells()
    .pipe(
      Effect.map((rows) => rows.filter((p) => !p.archivedAt && !isSuperAgent({ projectId: p.id }))),
    );
  const autoFile = (messageId: string) =>
    path.join(stateDir, "vibeboss", "super-agent-resets", Memory.hashOf(messageId));
  const admission = (yield* Semaphore.make(1)).withPermits(1);
  const setup = yield* Setup.make({
    agent,
    profile,
    local,
    visible: visible.pipe(Effect.orElseSucceed(() => [])),
    admission,
    root,
  });
  agent.connect({ host: local, profile, setup });
  const pending = Effect.gen(function* () {
    const [row] = yield* sql<{
      pending: string;
      merge: string | null;
    }>`SELECT pending,json_extract(pending,'$.merge') AS merge FROM vibeboss_super_agent_peer WHERE pending IS NOT NULL AND json_extract(pending,'$.retired') IS NULL LIMIT 1`;
    return row;
  });
  /** The conversation's model, or the default one while that agent cannot be used. */
  const selection = Effect.fn("SuperAgent.selection")(function* (
    asked: ModelSelection | undefined,
  ) {
    const available = yield* choices;
    const modelSelection =
      [
        asked ?? (yield* engine.getThreadShell(threadId))?.modelSelection,
        (yield* agent.state).modelSelection,
      ].find((choice) =>
        available.drivers.some((d) => d.available && d.providerInstanceId === choice?.instanceId),
      ) ?? available.modelSelection;
    return modelSelection ?? (yield* Profile.error("unavailable", "请先添加可用的智能体。"));
  }, Effect.mapError(Profile.failed));
  const intake = Effect.fn("SuperAgent.intake")(function* (command: Command) {
    const config = yield* agent.state;
    if (config.handover?.phase === "preparing")
      return yield* Profile.error("conflict", HANDOVER_REFUSAL);
    if (config.host?.environmentId !== environmentId) return yield* Profile.notHost();
    if (
      command.deliveryIntent !== "steer" &&
      command.dispatchMode.type !== "steer_active" &&
      config.modelSelection
    )
      command = { ...command, modelSelection: yield* selection(command.modelSelection) };
    if (
      command.freshContext ||
      command.deliveryIntent === "steer" ||
      command.dispatchMode.type === "steer_active" ||
      command.idleCompaction ||
      isCompactionCommandMessage({ ...command, role: "user" })
    )
      return command;
    if (yield* pending) {
      yield* atomic(autoFile(command.messageId), "auto").pipe(Effect.provide(env));
      return { ...command, freshContext: true };
    }
    const { runs, providerThreads, turnItems } = yield* projections.getThreadRecords(
      threadId,
      ["runs", "providerThreads", "turnItems"],
      { turnItemTypes: ["compaction"] },
    );
    const previous = runs.at(-1);
    const selected = command.modelSelection ?? config.modelSelection;
    if (!previous || !selected) return command;
    const hostChanged = Date.parse(config.host.claimedAt) > previous.requestedAt.epochMilliseconds;
    // Another agent takes over with the usual handoff, as in any thread.
    if (!hostChanged && previous.providerInstanceId !== selected.instanceId) return command;
    const provider = providerThreads.find((p) => p.id === previous.providerThreadId);
    const compact = turnItems
      .filter(
        (i) =>
          i.type === "compaction" &&
          i.status === "completed" &&
          i.providerThreadId === previous.providerThreadId,
      )
      .at(-1);
    const since = Math.max(
      runs.findLast((r) => r.freshContext)?.requestedAt.epochMilliseconds ?? 0,
      compact?.updatedAt.epochMilliseconds ?? 0,
    );
    const now = yield* Clock.currentTimeMillis;
    const context = {
      steering: false,
      hostChanged,
      age: now - (previous.completedAt ?? previous.requestedAt).epochMilliseconds,
      compacts: !!compact || provider?.driver === "codex" || provider?.driver === "claudeAgent",
      chars: 0,
      usage:
        provider && provider.updatedAt.epochMilliseconds >= since
          ? (provider.contextUsage ?? null)
          : null,
    };
    let fresh = Delivery.needsFresh(context);
    if (!fresh && !context.usage?.maxTokens) {
      const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
        messageRunIds: runs
          .filter((r) => !r.completedAt || r.completedAt.epochMilliseconds >= since)
          .map((r) => r.id),
      });
      const chars = messages.reduce(
        (n, m) => n + (m.createdAt.epochMilliseconds >= since ? m.text.length : 0),
        0,
      );
      fresh = Delivery.needsFresh({ ...context, chars });
    }
    if (!fresh) return command;
    yield* atomic(autoFile(command.messageId), "auto").pipe(Effect.provide(env));
    return { ...command, freshContext: true };
  }, Effect.mapError(Profile.failed));
  const isAuto = (id: MessageId) => fs.exists(autoFile(id)).pipe(Effect.orElseSucceed(() => false));
  const recent = Effect.fn("SuperAgent.recent")(function* (currentId: MessageId) {
    const rows = yield* Replica.messages({ engine, projections, local, isAuto }, 20, currentId);
    return rows.recent.map((m) => m.role + ": " + m.text);
  });
  const includeRecent = Effect.fn("SuperAgent.includeRecent")(function* (
    messageId: MessageId,
    moved: boolean,
  ) {
    if (yield* isAuto(messageId)) return true;
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    const current = runs.find((r) => r.userMessageId === messageId);
    if (current?.freshContext) return false;
    // Task notices and the command line skip the intake, and one of them can come first here.
    if (moved) return true;
    if (!current) return false;
    const last = runs.findLast(
      (r) => r.ordinal < current.ordinal && (r.freshContext || r.status === "completed"),
    );
    return (
      !!last?.freshContext && last.status !== "completed" && (yield* isAuto(last.userMessageId))
    );
  });
  // Only the run that received the handover differences may merge older story passages.
  let mergeRun: string | undefined;
  const prepare = Effect.fn("SuperAgent.delivery")(
    function* (
      instanceId: ProviderInstanceId,
      target: Memory.NoteTarget,
      options: {
        messageId?: MessageId;
        steer?: boolean;
        recovered?: boolean;
        toolsMissing?: boolean;
      },
    ) {
      const { chapters } = yield* profile.get;
      const current = yield* agent.state;
      const toolsMissing = options.toolsMissing ?? current.toolsMissing ?? false;
      if (toolsMissing !== !!current.toolsMissing)
        yield* agent.update((current) => ({ ...current, toolsMissing }));
      const config = yield* Rules.readConfig();
      const providers = yield* registry.getProviders;
      const ruleTarget = Targets.resolve(providers, "", yield* settings.getSettings).find((t) =>
        t.providerInstanceIds.includes(instanceId),
      );
      const now = yield* Clock.currentTimeMillis;
      const since = DateTime.formatIso(DateTime.makeUnsafe(now - Delivery.activeWindow));
      // SQLite returns the title from the row that supplied MAX(at), even for a
      // recently settled card no longer in the live task-card subscription.
      const activity = yield* sql<{ id: string; at: string; title: string }>`
        SELECT id, MAX(at) AS at, title FROM (
          SELECT t.project_id AS id, m.created_at AS at, t.title AS title
          FROM orchestration_v2_projection_messages m
          JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id
          WHERE m.created_at >= ${since} AND ${ownerMessageFilter(sql)}
          UNION ALL
          SELECT project_id, updated_at, json_extract(body,'$.title')
          FROM vibeboss_task_cards
          WHERE updated_at >= ${since} AND project_id IS NOT NULL AND json_extract(body,'$.removed') IS NOT 1
        ) GROUP BY id`;
      const last = new Map(activity.map((a) => [a.id, a]));
      const cards = yield* store.forAgent;
      const projectList = yield* Effect.forEach(
        yield* visible,
        Effect.fnUntraced(function* (p) {
          const latest = last.get(p.id);
          const card = cards.find(
            (c) => c.projectId === p.id && c.status !== "done" && c.status !== "dropped",
          );
          return {
            id: p.id,
            title: p.title,
            lastActivityAt: Date.parse(latest?.at ?? ""),
            purpose: latest || card ? yield* ProjectPurpose.read(p.workspaceRoot) : "",
            recentTitle: latest?.title ?? card?.title ?? "",
          };
        }),
      );
      const common = Rules.renderRuleBody(
        { ...config, sharedRules: "" },
        ruleTarget?.id ?? "",
        false,
        providers,
      );
      const about = (config.sharedRules ?? "")
        .split("\n")
        .map((line) => {
          const text = line.trim().replace(/^[-*]\s+/u, "");
          const item = chapters.about.find((p) => p.text === text);
          return item ? line + "（编号 " + item.id + "）" : line;
        })
        .join("\n");
      const moved = options.messageId && !options.steer ? yield* pending : null;
      const withRecent =
        options.messageId !== undefined &&
        !options.steer &&
        (yield* includeRecent(options.messageId, !!moved));
      const pack = Delivery.pack({
        chapters,
        common,
        about,
        files: ruleTarget?.delivery === "file",
        toolsMissing,
        now,
        projects: projectList,
        cards,
        remote: yield* agent.remoteCards,
        archive: yield* store.recent,
        recent: options.messageId && withRecent ? yield* recent(options.messageId) : [],
      });
      if (moved?.merge) pack.sections.story += "\n" + moved.merge;
      const delivery = yield* RuleDelivery.prepare(
        { ...pack, steer: !!options.steer },
        { threadId, instanceId, providerThreadId: target.providerThreadId },
        target,
        !!options.recovered || (!!moved && withRecent),
      );
      if (!moved || !delivery) return delivery;
      return {
        ...delivery,
        accepted: delivery.accepted.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (moved.merge) mergeRun = target.runId;
            }),
          ),
          Effect.andThen(
            sql`UPDATE vibeboss_super_agent_peer SET pending=NULL WHERE pending=${moved.pending}`.pipe(
              Effect.ignore,
            ),
          ),
        ),
      };
    },
    Effect.provide(env),
    Effect.mapError(Profile.failed),
  );
  const finalReply = Effect.fn("SuperAgent.finalReply")(function* (ordinal: number) {
    const current = yield* agent.state;
    if (!runtime || !current.toolsMissing || current.host?.environmentId !== environmentId) return;
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    const run = runs.find((r) => r.ordinal === ordinal);
    if (!run?.rootNodeId) return;
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageRoles: ["assistant"],
      messageRunIds: [run.id],
    });
    const message = messages.findLast(
      (m) => m.role === "assistant" && m.runId === run.id && m.nodeId === run.rootNodeId,
    );
    if (!message) return;
    yield* Tools.fallback(runtime.tools.open, yield* visible, true, message);
  });
  return {
    engine,
    admission,
    local,
    store,
    agent,
    root,
    finalReply,
    stateDir,
    projections,
    profile,
    mergingMemory: (runId: string) => mergeRun === runId,
    prepare,
    intake,
    selection,
    visible,
    isAuto,
    recent,
  };
});
