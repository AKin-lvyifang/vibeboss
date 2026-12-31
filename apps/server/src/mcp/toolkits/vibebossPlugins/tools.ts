import * as HttpClient from "effect/http/HttpClient";
import { SourceControlDrivers } from "../../../sourceControl/builtInDrivers.ts";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { PluginId, PluginOutput, type PluginError } from "@t3tools/contracts/vibebossPlugins";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Projects from "../../../project/ProjectService.ts";
import * as Option from "effect/Option";
import * as Config from "../../../config.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as Threads from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Plugins from "../../../vibeboss/plugins/Plugins.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as Access from "../../McpToolAccess.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [Invocation.McpInvocationContext, Plugins.Runtime, Threads.ThreadManagementService],
};
const describe = Tool.make("vibeboss_plugins", {
  ...shared,
  description: "List enabled VibeBoss plugins. Pass id for its guide and tools.",
  parameters: Schema.Struct({ id: Schema.optionalKey(PluginId) }),
  success: Schema.Struct({ text: Schema.String }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const invoke = Tool.make("vibeboss_plugin_call", {
  ...shared,
  description:
    "Run an installed VibeBoss plugin tool in this conversation. Use vibeboss_plugins for its input.",
  parameters: Schema.Struct({
    id: PluginId,
    tool: Schema.NonEmptyString,
    input: Schema.Record(Schema.String, Schema.Unknown),
  }),
  success: Schema.Struct({ ...PluginOutput.fields, cardId: Schema.optionalKey(Schema.String) }),
  dependencies: [
    ...shared.dependencies,
    Orchestrator.OrchestratorV2,
    Config.ServerConfig,
    FileSystem.FileSystem,
  ],
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const tryPlugin = Tool.make("vibeboss_plugin_try", {
  ...shared,
  description:
    "Install or update a local plugin trial only when the user asks. dir is a project-relative plugin folder. Do not publish.",
  parameters: Schema.Struct({ dir: Schema.NonEmptyString }),
  success: Schema.Struct({
    id: PluginId,
    version: Schema.String,
    places: Schema.Array(Schema.String),
    label: Schema.Literal("trial"),
  }),
  dependencies: [
    ...shared.dependencies,
    Projects.ProjectService,
    Config.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
  ],
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const kind = Schema.Literals(["plugin", "skill"]);
const repoId = Schema.Int.check(Schema.isGreaterThan(0));
const publish = Tool.make("vibeboss_community_publish", {
  ...shared,
  description:
    "Publish a project subfolder to the user's public GitHub after explicit confirmation. Pass repoId for updates or removal.",
  parameters: Schema.Struct({
    kind,
    dir: Schema.NonEmptyString,
    repoId: Schema.optionalKey(repoId),
    remove: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    repoId,
    repository: Schema.String,
    version: Schema.String,
    commit: Schema.String,
    text: Schema.String,
  }),
  dependencies: [
    ...shared.dependencies,
    Projects.ProjectService,
    Config.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
    SourceControlDrivers,
  ],
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const status = Tool.make("vibeboss_community_result", {
  ...shared,
  description: "Read the signed community check result for a repository and version.",
  parameters: Schema.Struct({ kind, repoId, version: Schema.NonEmptyString }),
  success: Schema.Struct({ text: Schema.String }),
  dependencies: [...shared.dependencies, FileSystem.FileSystem, Path.Path, HttpClient.HttpClient],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
export const pluginToolkit = Toolkit.make(describe, invoke, tryPlugin, publish, status);

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const reject = (error: PluginError) => refuse("Plugin: " + error.reason);
const context = Effect.gen(function* () {
  const caller = yield* Invocation.McpInvocationContext;
  const engine = yield* Plugins.Runtime;
  if (!engine || !caller.thread || caller.client)
    return yield* refuse("Plugins require a local VibeBoss conversation.");
  const threads = yield* Threads.ThreadManagementService;
  const threadId = caller.thread.threadId;
  const thread = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  if (
    !thread ||
    thread.deletedAt ||
    thread.archivedAt ||
    thread.providerInstanceId !== caller.thread.providerInstanceId
  )
    return yield* refuse("Conversation unavailable.");
  return {
    engine,
    thread,
    threads,
    allowNative:
      !caller.thread.subagent &&
      (!caller.runtimeModeCeiling || caller.runtimeModeCeiling === "full-access"),
  };
});

export const handlers = Access.toLayer(pluginToolkit, {
  vibeboss_community_publish: Access.actsAsCaller(
    Effect.fnUntraced(function* (input, activeRunId) {
      const { thread, threads } = yield* context;
      const caller = yield* Invocation.McpInvocationContext;
      if (
        !activeRunId ||
        caller.thread?.subagent ||
        thread.interactionMode === "plan" ||
        thread.linkOrigin ||
        (caller.runtimeModeCeiling && caller.runtimeModeCeiling !== "full-access")
      )
        return yield* refuse("请在本机可写的主会话中发布。");
      const project = yield* (yield* Projects.ProjectService)
        .getById(thread.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(project)) return yield* refuse("请先选择作品所在项目。");
      const recheck = threads.getThreadShell(thread.id).pipe(
        Effect.map(
          (current) =>
            !!current &&
            !current.archivedAt &&
            !current.deletedAt &&
            !current.linkOrigin &&
            current.activeRunId === activeRunId &&
            current.interactionMode !== "plan" &&
            current.projectId === thread.projectId &&
            current.worktreePath === thread.worktreePath &&
            current.providerInstanceId === thread.providerInstanceId,
        ),
        Effect.orElseSucceed(() => false),
      );
      const module = yield* Effect.promise(() => import("../../../vibeboss/CommunityPublish.ts"));
      return yield* module.publish(
        thread.worktreePath ?? project.value.workspaceRoot,
        thread.id,
        input,
        recheck,
      );
    }),
  ),
  vibeboss_community_result: Access.readsAsCaller(
    Effect.fnUntraced(function* (input) {
      yield* context;
      const module = yield* Effect.promise(() => import("../../../vibeboss/CommunityPublish.ts"));
      return yield* module.result(input);
    }),
  ),
  vibeboss_plugin_try: Access.actsAsCaller(
    Effect.fnUntraced(function* (input, activeRunId) {
      const { engine, threads, thread, allowNative } = yield* context;
      if (!activeRunId || thread.interactionMode === "plan" || thread.linkOrigin)
        return yield* refuse("请在本机可写会话中试装。");
      const project = yield* (yield* Projects.ProjectService)
        .getById(thread.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(project)) return yield* refuse("请先选择插件所在项目。");
      const { plugin, files } = yield* (yield* Effect.promise(
        () => import("../../../vibeboss/plugins/PluginTrial.ts"),
      ))
        .readTrial(thread.projectId, thread.worktreePath ?? project.value.workspaceRoot, input.dir)
        .pipe(
          Effect.mapError((issue) =>
            refuse([issue.file, issue.field, issue.hint].filter(Boolean).join(" · ")),
          ),
        );
      const latest = yield* threads
        .getThreadShell(thread.id)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        !latest ||
        latest.deletedAt ||
        latest.archivedAt ||
        latest.activeRunId !== activeRunId ||
        latest.interactionMode === "plan" ||
        latest.linkOrigin ||
        latest.projectId !== thread.projectId ||
        latest.worktreePath !== thread.worktreePath ||
        latest.providerInstanceId !== thread.providerInstanceId
      )
        return yield* refuse("会话已变化，请重新试装。");
      const native =
        allowNative && latest.runtimeMode === "full-access" && thread.runtimeMode === "full-access";
      if (plugin.runtime === "process" && !native)
        return yield* refuse("plugin.json · runtime · 直接运行程序仅允许在完全访问的会话中试装。");
      yield* engine.store.tryLocal(plugin, files, native).pipe(Effect.mapError(reject));
      return {
        id: plugin.id,
        version: plugin.version,
        places: plugin.places,
        label: "trial" as const,
      };
    }),
  ),
  vibeboss_plugins: Access.readsAsCaller(
    Effect.fnUntraced(function* (input) {
      const { engine } = yield* context;
      return { text: yield* engine.describe(input.id).pipe(Effect.mapError(reject)) };
    }),
  ),
  vibeboss_plugin_call: Access.actsAsCaller(
    Effect.fnUntraced(function* (input, activeRunId) {
      const { engine, threads, thread, allowNative } = yield* context;
      const current = yield* threads
        .getThreadRecords(thread.id, ["runs"], { messageRoles: [] })
        .pipe(Effect.orElseSucceed(() => null));
      const run = current && Threads.latestActiveRun(current);
      if (
        !run?.rootNodeId ||
        run.id !== activeRunId ||
        run.providerInstanceId !== thread.providerInstanceId
      )
        return yield* refuse("No active turn.");
      const call = yield* engine
        .call(
          {
            key: thread.id,
            native: allowNative && thread.runtimeMode === "full-access" && !thread.linkOrigin,
            readFiles: true,
          },
          { id: input.id, surface: "agent", threadId: thread.id },
          input.tool,
          input.input,
        )
        .pipe(Effect.mapError(reject));
      if (!call.card) return call.output;
      const cardId = yield* (yield* Effect.promise(
        () => import("../../../vibeboss/plugins/PluginCard.ts"),
      ))
        .record(thread.id, run.id, run.rootNodeId, call)
        .pipe(Effect.orElseSucceed(() => undefined));
      return { text: call.output.text, ...(cardId ? { cardId } : { data: call.output.data }) };
    }),
  ),
});
