import * as SecureRandom from "effect/crypto/SecureRandom";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { ProjectId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  PLUGIN_METHODS as M,
  PluginError,
  PluginOutput,
  type PluginInvoke,
  type PluginOpen,
  type PluginView,
  type PluginListing,
} from "@t3tools/contracts/vibebossPlugins";
import { ServicePluginError } from "@t3tools/contracts/vibebossServicePlugins";
import { injectMcpAppCsp } from "@t3tools/shared/mcpApp";
import { mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as Projects from "../../project/ProjectService.ts";
import type * as AssetSigner from "../../assets/AssetSigner.ts";
import { GitHubLogin, driverLogin } from "./ServiceGitHub.ts";
import { ResumeThread, makeResume } from "./ServiceResume.ts";
import { makeStore, type Client } from "./PluginStore.ts";

// Stop is also available to the user in another open view of the same environment.
const jobController = () => new AbortController();
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const nonce = Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4()).pipe(
  Effect.provide(SecureRandom.layerWebCrypto),
);
const unavailable = () => new PluginError({ reason: "not_found" });
const denied = () => new PluginError({ reason: "denied" });
type Target = {
  id: string;
  projectId?: ProjectId;
  threadId?: ThreadId;
  surface: PluginOpen["surface"] | "agent";
};
type Selection = { id: string; digest: string };
function usable(plugin: PluginListing, client: Client) {
  return plugin.runtime !== "process" || client.native;
}
const decodeCard = Schema.decodeUnknownEffect(
  Schema.Struct({ result: Schema.Struct({ structuredContent: PluginOutput }) }),
);
export const make = Effect.gen(function* () {
  const store = yield* makeStore.pipe(
    Effect.provideService(ResumeThread, yield* makeResume),
    Effect.provideService(GitHubLogin, yield* driverLogin),
  );
  const signing = yield* Effect.context<AssetSigner.AssetSigner>();
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* Projects.ProjectService;
  const { mounts } = store;
  const context = Effect.fn("Plugins.context")(function* (target: Target) {
    const thread = target.threadId
      ? yield* threads.getThreadShell(target.threadId).pipe(Effect.mapError(unavailable))
      : undefined;
    if (target.threadId && (!thread || thread.deletedAt)) return yield* unavailable();
    if (target.projectId && thread && thread.projectId !== target.projectId) return yield* denied();
    const projectId = thread?.projectId ?? target.projectId;
    const project = projectId
      ? Option.getOrUndefined(yield* projects.getById(projectId).pipe(Effect.mapError(unavailable)))
      : undefined;
    if (!project && target.surface !== "side") return yield* unavailable();
    return { project, thread, root: thread?.worktreePath ?? project?.workspaceRoot };
  });
  const active = Effect.fn("Plugins.active")(function* (
    client: Client,
    target: Target,
    digest?: string,
  ) {
    const item = yield* store.installed(target.id, digest);
    if (!item.enabled || item.blockedReason || (yield* store.restricted(item.plugin)))
      return yield* new PluginError({ reason: "blocked" });
    if (
      !usable(item.plugin, client) ||
      !item.plugin.places.includes(target.surface === "agent" ? "tool" : target.surface)
    )
      return yield* denied();
    return item;
  });
  const call = Effect.fn("Plugins.call")(function* (
    client: Client,
    target: Target,
    tool: string,
    input: Record<string, unknown>,
    digest?: string,
    mountId?: string,
  ) {
    const item = yield* active(client, target, digest);
    const plugin = item.plugin;
    const method = plugin.tools.find((t) => t.name === tool && t.from.includes(target.surface));
    if (!method) return yield* denied();
    const { accepts } = yield* Effect.promise(() => import("./PluginPackages.ts"));
    if (!accepts(method.inputSchema, input) || Buffer.byteLength(encodeJson(input)) > 1024 * 1024)
      return yield* new PluginError({ reason: "invalid_input" });
    const { thread, project, root } = yield* context(target);
    const write = method.uses.includes("storage.write");
    const native = plugin.runtime === "process";
    if (
      (native && thread && (thread.runtimeMode !== "full-access" || thread.linkOrigin)) ||
      (thread?.interactionMode === "plan" && (native || write || method.uses.includes("network")))
    )
      return yield* denied();
    const readData = write || method.uses.includes("storage.read");
    const all = readData && target.surface === "side";
    const allowed = all
      ? (yield* projects.listShells().pipe(Effect.mapError(unavailable))).filter(
          (p) => !p.archivedAt,
        )
      : project
        ? [project]
        : [];
    const visible = allowed.map(({ id, title }) => ({ id, title }));
    const stored = readData
      ? yield* store.readStorage(plugin.id, all ? undefined : project?.id)
      : [];
    const storage = stored.filter((row) => allowed.some((p) => p.id === row.projectId));
    const permission = plugin.permissions.find((p) => p.kind === "project.read");
    let table: import("./PluginWorker.ts").WorkerInput["table"];
    if (method.uses.includes("project.read")) {
      if (!permission || !client.readFiles || !root || typeof input.file !== "string")
        return yield* denied();
      table = { root, file: input.file, extensions: permission.extensions };
    }
    const code = (yield* store.files(plugin))["tools.js"];
    const jobId = yield* nonce,
      controller = jobController();
    const startedAt = yield* Clock.currentTimeMillis;
    const job = {
      id: plugin.id,
      jobId,
      tool,
      startedAt,
      controller,
      native,
      ...(mountId ? { mountId } : {}),
    };
    const invoke = Effect.gen(function* () {
      store.running.set(jobId, job);
      if (native) yield* store.notify;
      const network = plugin.permissions.find((p) => p.kind === "network");
      const response = method.uses.includes("network")
        ? yield* (yield* Effect.promise(() => import("./PluginNetwork.ts"))).readUrl(
            input.url,
            network?.hosts ?? [],
            controller.signal,
          )
        : undefined;
      const latest = yield* active(client, target, plugin.digest);
      if (controller.signal.aborted || latest.revision !== item.revision)
        return yield* new PluginError({ reason: "changed" });
      const reply = yield* (yield* store.runner)(
        {
          code,
          tool,
          runtime: plugin.runtime,
          input,
          projects: visible,
          storage,
          uses: method.uses,
          callId: jobId,
          surface: target.surface,
          ...(project ? { projectId: project.id } : {}),
          ...(table ? { table } : {}),
          ...(response ? { response } : {}),
        },
        controller.signal,
        root ?? ".",
      ).pipe(
        Effect.tapError((error) =>
          error.reason === "load_failed" ? store.rollback(plugin) : Effect.void,
        ),
      );
      if (controller.signal.aborted) return yield* new PluginError({ reason: "stopped" });
      if (reply.writes.some((value) => !write || !allowed.some((p) => p.id === value.projectId)))
        return yield* denied();
      yield* store.commit(item, reply.writes);
      return { output: reply.output, plugin, card: method.view === "chat", jobId };
    });
    return yield* invoke.pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          store.running.delete(jobId);
          if (native) yield* store.notify;
        }),
      ),
    );
  });
  const resolveCard = Effect.fn("Plugins.card")(function* (
    id: string,
    threadId: ThreadId,
    itemId: TurnItemId,
  ) {
    const { item } = yield* threads
      .getTurnItem({ threadId, itemId })
      .pipe(Effect.mapError(unavailable));
    if (
      item?.type !== "dynamic_tool" ||
      !item.id.startsWith("vb-plugin-") ||
      item.threadId !== threadId ||
      item.outputExpired
    )
      return yield* unavailable();
    const app = mcpAppFromToolItem(item);
    if (
      !app ||
      app.server !== "vibeboss_plugins" ||
      app.tool !== "render" ||
      !app.resourceUri.startsWith("ui://vibeboss-plugins/" + id + "/") ||
      !app.resourceUri.endsWith("/" + item.id)
    )
      return yield* denied();
    const parsed = yield* decodeCard(item.output).pipe(Effect.mapError(unavailable));
    return parsed.result.structuredContent;
  });
  const open = Effect.fn("Plugins.open")(function* (client: Client, input: PluginOpen) {
    const { plugin } = yield* active(client, input);
    const { project } = yield* context(input);
    if ((input.itemId && !input.threadId) || (input.surface === "chat" && !input.itemId))
      return yield* denied();
    const { accepts } = yield* Effect.promise(() => import("./PluginPackages.ts"));
    const first =
      plugin.runtime === "quickjs"
        ? plugin.tools.find(
            (t) =>
              t.from.includes(input.surface) &&
              t.uses.every((u) => u === "storage.read") &&
              accepts(t.inputSchema, {}),
          )
        : undefined;
    const result =
      input.itemId && input.threadId
        ? yield* resolveCard(input.id, input.threadId, input.itemId)
        : first
          ? (yield* call(client, input, first.name, {}, plugin.digest)).output
          : undefined;
    const files = yield* store.files(plugin);
    const mountId = yield* nonce;
    const current = yield* active(client, input, plugin.digest);
    const panelAsset = files.panelDigest
      ? yield* (yield* Effect.promise(() => import("../../assets/AssetAccess.ts")))
          .issuePluginPanel(plugin, files.panelDigest)
          .pipe(Effect.provideContext(signing), Effect.mapError(unavailable))
      : undefined;
    mounts.set(mountId, { ...input, client: client.key, digest: plugin.digest });
    return {
      mountId,
      html: injectMcpAppCsp(
        panelAsset
          ? "<p>请更新 VibeBoss 后打开此插件。 Update VibeBoss to open this plugin.</p>"
          : files["panel.html"],
        undefined,
      ),
      ...(panelAsset ? { panelAsset } : {}),
      plugin,
      surface: input.surface,
      revision: current.revision,
      ...(project ? { projectId: project.id } : {}),
      ...(result ? { result } : {}),
    } satisfies PluginView;
  });
  const invoke = Effect.fn("Plugins.invoke")(function* (client: Client, input: PluginInvoke) {
    const mount = mounts.get(input.mountId);
    if (!mount || mount.client !== client.key) return yield* denied();
    return (yield* call(client, mount, input.tool, input.input, mount.digest, input.mountId))
      .output;
  });
  const close = (client: Client, mountId: string) => {
    if (mounts.get(mountId)?.client !== client.key) return;
    mounts.delete(mountId);
    store.stopAll(undefined, mountId);
  };
  const stop = Effect.fn("Plugins.stop")(function* (client: Client, jobId: string) {
    const job = store.running.get(jobId);
    if (!job) return yield* unavailable();
    if (!client.native) return yield* denied();
    job.controller.abort();
  });
  const describe = Effect.fn("Plugins.describe")(function* (id?: string) {
    const list = (yield* store.snapshot()).installed.filter(
      (x) => x.enabled && !x.blockedReason && x.plugin.places.includes("tool"),
    );
    const found = id ? list.find((x) => x.plugin.id === id) : undefined;
    if (id && !found) return yield* unavailable();
    return found
      ? encodeJson({
          id,
          tools: found.plugin.tools.filter((t) => t.from.includes("agent")),
          guide: (yield* store.files(found.plugin))["SKILL.md"],
        })
      : encodeJson(list.map(({ plugin: p }) => ({ id: p.id, name: p.name, summary: p.summary })));
  });
  const release = (client: Client) => {
    for (const [key, mount] of mounts) if (mount.client === client.key) close(client, key);
    store.release(client.key);
  };
  return { store, call, describe, open, invoke, close, stop, release };
});
export const Runtime = Context.Reference<Effect.Success<typeof make> | undefined>(
  "vibeboss/Plugins",
  { defaultValue: () => undefined },
);
export const layer = Layer.effect(Runtime, make);

export const connection = Effect.fn("Plugins.connection")(function* (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
) {
  const engine = yield* Runtime;
  const client = {
    key: yield* nonce,
    native: scopes.includes("terminal:operate"),
    readFiles: scopes.includes("filesystem:read"),
  };
  const refuse = () => Effect.fail(unavailable());
  const authUnavailable = () => Effect.fail(new ServicePluginError({ reason: "unavailable" }));
  if (engine) yield* Effect.addFinalizer(() => Effect.sync(() => engine.release(client)));
  return {
    [M.vibebossServicePrepare]: (input: Selection) =>
      engine ? engine.store.servicePlugins.prepare(client, input) : refuse(),
    [M.vibebossServiceInstall]: (input: Selection & { consentRef?: string }) =>
      engine
        ? engine.store.servicePlugins
            .install(client, input)
            .pipe(Effect.andThen(engine.store.snapshot()))
        : refuse(),
    [M.vibebossServiceSetEnabled]: (input: Selection & { enabled: boolean }) =>
      engine
        ? engine.store.servicePlugins
            .setEnabled(client, input)
            .pipe(Effect.andThen(engine.store.snapshot()))
        : refuse(),
    [M.vibebossServiceRemove]: (input: Selection) =>
      engine
        ? engine.store.servicePlugins.remove(input).pipe(Effect.andThen(engine.store.snapshot()))
        : refuse(),
    [M.vibebossServiceSignInStart]: engine?.store.servicePlugins.signInStart ?? authUnavailable,
    [M.vibebossServiceSignInStatus]: engine?.store.servicePlugins.signInStatus ?? authUnavailable,
    [M.vibebossServiceSignInComplete]:
      engine?.store.servicePlugins.signInComplete ?? authUnavailable,
    [M.vibebossServiceSignInCancel]: engine?.store.servicePlugins.signInCancel ?? authUnavailable,
    [M.vibebossServiceSignOut]: engine?.store.servicePlugins.signOut ?? authUnavailable,
    [M.vibebossServiceSaveKey]: (input: Selection & { values: Readonly<Record<string, string>> }) =>
      engine ? engine.store.servicePlugins.saveKey(client, input) : authUnavailable(),
    [M.vibebossServiceRemoveKey]: (input: Selection) =>
      engine ? engine.store.servicePlugins.removeKey(client, input) : authUnavailable(),
    [M.vibebossPluginsList]: (i: { refresh?: boolean; serviceId?: string }) =>
      engine ? engine.store.list(i) : refuse(),
    [M.vibebossPluginsSubscribe]: () =>
      engine ? engine.store.subscribe : Stream.fromEffect(refuse()),
    [M.vibebossPluginsPrepare]: (i: Selection) =>
      engine ? engine.store.prepare(client, i) : refuse(),
    [M.vibebossPluginsInstall]: (i: Selection & { consentRef?: string }) =>
      engine ? engine.store.install(client, i) : refuse(),
    [M.vibebossPluginsSetEnabled]: (i: Selection & { enabled: boolean }) =>
      engine ? engine.store.setEnabled(client, i) : refuse(),
    [M.vibebossPluginsRemove]: (i: Selection) => (engine ? engine.store.remove(i) : refuse()),
    [M.vibebossPluginsUndoRemove]: (i: { id: string; at: number }) =>
      engine ? engine.store.undoRemove(client, i) : refuse(),
    [M.vibebossPluginsOpen]: (i: PluginOpen) => (engine ? engine.open(client, i) : refuse()),
    [M.vibebossPluginsInvoke]: (i: PluginInvoke) => (engine ? engine.invoke(client, i) : refuse()),
    [M.vibebossPluginsClose]: (i: { mountId: string }) =>
      Effect.sync(() => engine?.close(client, i.mountId)),
    [M.vibebossPluginsStop]: (i: { jobId: string }) =>
      engine ? engine.stop(client, i.jobId) : refuse(),
  };
});
