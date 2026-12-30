// oxlint-disable-next-line effecttsgo/node-builtin-import -- abort a socket mid-body before the HTTP client finishes sending.
import * as NodeHttp from "node:http";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Headers from "effect/http/Headers";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as SessionStore from "../auth/SessionStore.ts";
import { makeMobileIngress } from "./MobileIngress.ts";
import { tick } from "./SyncModel.ts";
import { now, json } from "./SyncStore.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import { ProjectId, CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Net from "@t3tools/shared/Net";
import { type SyncState, syncPeer, SYNC_METHODS as methods } from "@t3tools/contracts/vibebossSync";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as Secrets from "../auth/ServerSecretStore.ts";
import * as AuthHttp from "../auth/http.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as McpOAuthHttp from "../auth/mcpOAuthHttp.ts";
import * as SqlClient from "effect/sql/SqlClient";
import type { VibeBossLineStatus } from "@t3tools/contracts/vibebossMobileAccess";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { VibeBossConfig } from "@t3tools/contracts/vibeboss";
import * as Rules from "./VibeBoss.ts";
import * as Guide from "./RulesGuide.ts";
import * as Versions from "./RulesVersions.ts";
import * as Personal from "./PersonalMemory.ts";
import * as Taste from "./TasteStore.ts";
import * as Changes from "./TasteChanges.ts";
import { namedMember, rosterCheck } from "./SyncMembers.ts";
import * as Config from "../config.ts";
import * as Environment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as Links from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Policy from "../policy/ManagedPolicy.ts";
import * as Settings from "../serverSettings.ts";
import * as Projects from "../project/ProjectService.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as Enrichment from "../project/ProjectEnrichmentService.ts";
import * as Favicons from "../project/ProjectFaviconResolver.ts";
import * as Identity from "../project/RepositoryIdentityResolver.ts";
import * as PeerHttp from "./PeerHttpClient.ts";
import * as Sync from "./VibeBossSync.ts";
import * as MarketFiles from "./SkillMarketFiles.ts";
import { makeEngine } from "./SyncEngine.ts";
import { makeTransport, start } from "./SyncTransport.ts";
import { MEMORY_FOLDER, hashOf, writeFile, readFile } from "./ProjectMemory.ts";

class Api extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.mcpOAuth) {}
const routes = Layer.merge(
  Sync.http,
  HttpApiBuilder.layer(Api).pipe(
    Layer.provide(
      McpOAuthHttp.layerWithLinkState(() => Effect.succeed({ linked: false })).pipe(
        Layer.provide(McpOAuth.layer),
      ),
    ),
    Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
  ),
);
const metadata = Layer.mergeAll(
  Layer.succeed(WorkspacePaths.WorkspacePaths, {
    normalizeWorkspaceRoot: Effect.succeed,
    resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
      Effect.succeed({ absolutePath: workspaceRoot + "/" + relativePath, relativePath }),
  }),
  Layer.succeed(Favicons.ProjectFaviconResolver, {
    invalidate: () => Effect.void,
    resolvePath: () => Effect.succeed(null),
  }),
  Layer.succeed(Identity.RepositoryIdentityResolver, {
    resolve: (workspaceRoot) =>
      Effect.succeed({
        canonicalKey: "example.org/demo",
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "https://example.org/demo",
        },
        rootPath: workspaceRoot,
      }),
  }),
);
const machine = Effect.fn("SyncTest.machine")(function* (
  label: string,
  restart?: { home: string; port: number },
  io?: FileSystem.FileSystem,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const descriptor = descriptorOf(label, label, { linkFileSync: true, linkFileSyncGzip: true });
  let advertised = descriptor;
  let received = 0;
  let desktopLine: VibeBossLineStatus | undefined;
  const routeMock = {
    publicTarget: "",
    failDirect: false,
    proofs: 0,
    remainingContent: Infinity,
    hold: undefined as ((signal: AbortSignal) => Promise<void>) | undefined,
  };
  const wrapFetch =
    (next: typeof globalThis.fetch): typeof globalThis.fetch =>
    (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (url.protocol === "https:") {
        if (!routeMock.publicTarget) return Promise.resolve(new Response(null, { status: 503 }));
        if (
          url.pathname === syncPeer.check.path &&
          !new globalThis.Headers(init?.headers).has("authorization")
        )
          routeMock.proofs++;
        return next(routeMock.publicTarget + url.pathname + url.search, init);
      }
      if (
        routeMock.failDirect ||
        (url.pathname === syncPeer.content.path && routeMock.remainingContent-- <= 0)
      )
        return Promise.resolve(new Response(null, { status: 503 }));
      if (url.pathname === syncPeer.content.path && routeMock.hold)
        return routeMock.hold(init!.signal!).then(() => next(input, init));
      return next(input, init);
    };
  let tunnel = false;
  const managedHost = "vb-" + "b".repeat(32) + ".tunnel.test";
  let revision = 0,
    host = managedHost;
  const ingress = makeMobileIngress();

  const observe = HttpRouter.middleware(
    (next) =>
      Effect.gen(function* () {
        const req = yield* HttpServerRequest.HttpServerRequest;
        if (req.headers.authorization !== undefined) received++;
        if (!tunnel || !req.url.startsWith("/api/links/sync/")) return yield* next;
        const headers = Headers.set(
          Headers.set(req.headers, "host", host),
          "x-forwarded-proto",
          "https",
        );
        return yield* next.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, req.modify({ headers })),
        );
      }),
    { global: true },
  );
  const env = Layer.succeed(Environment.ServerEnvironment, {
    getDescriptor: Effect.sync(() => advertised),
    getEnvironmentId: Effect.succeed(descriptor.environmentId),
  });
  const home =
    restart?.home ?? (yield* fs.makeTempDirectoryScoped({ prefix: "vb-sync-" + label + "-" }));
  const root = path.join(home, "project");
  const folder = path.join(root, MEMORY_FOLDER);
  yield* fs.makeDirectory(path.join(folder, "tasks"), { recursive: true });
  const layers = Layer.mergeAll(
    Links.layer,
    PeerHttp.layer,
    Auth.layer,
    RuntimeLayer.layerProjectService.pipe(Layer.provide(Enrichment.layer), Layer.provide(metadata)),
  ).pipe(
    Layer.provideMerge(Layer.succeed(PeerHttp.WrapFetch, wrapFetch)),
    Layer.provideMerge(Policy.layerTest()),
    Layer.provideMerge(Settings.layerTest()),
    Layer.provideMerge(Layer.succeed(Links.LoopbackHost, (h) => h === "localhost")),
    Layer.provideMerge(env),
    Layer.provideMerge(Sqlite.layerConfig),
    Layer.provideMerge(Secrets.layer),
    Layer.provideMerge(Environment.layerIdentity),
    Layer.provideMerge(Config.layerTest(root, path.join(home, "server"))),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
    Layer.fresh,
  );
  const base = yield* Layer.build(layers);
  const ctx = Context.add(
    io ? Context.add(base, FileSystem.FileSystem, io) : base,
    Config.ServerConfig,
    {
      ...Context.get(base, Config.ServerConfig),
      devUrl: new URL("http://127.0.0.1"),
    },
  );
  const projects = Context.get(ctx, Projects.ProjectService);
  const projectId = ProjectId.make("project" + label);
  if (!restart?.port)
    yield* projects.create({
      commandId: CommandId.make("create" + label),
      projectId,
      title: label,
      workspaceRoot: root,
    });
  if (!restart?.port) {
    const isolated = path.join(Context.get(ctx, Config.ServerConfig).stateDir, "vibeboss");
    yield* fs.makeDirectory(isolated, { recursive: true });
    yield* fs.writeFileString(
      path.join(isolated, "config.json"),
      json({
        version: 2,
        leadRules: "",
        perAgent: {},
        lead: { providerInstanceId: "", note: "" },
        members: [],
      }),
    );
  }
  const providers = ["codex", "claudeAgent"].map(
    (driver) =>
      ({
        driver,
        instanceId: driver,
        installed: true,
        enabled: true,
        models: [],
      }) as unknown as ServerProvider,
  );
  const engine = yield* makeEngine(descriptor, projects, Effect.succeed(providers), {
    status: Effect.sync(() => desktopLine),
    publicOrigin: ingress.publicOrigin,
  }).pipe(Effect.provide(ctx));
  const transport = yield* makeTransport(engine).pipe(Effect.provide(ctx));
  const socket = yield* Layer.build(
    NodeHttpServer.layer(NodeHttp.createServer, {
      host: "127.0.0.1",
      port: restart?.port ?? 0,
    }).pipe(Layer.fresh),
  );
  const address = Context.get(socket, HttpServer.HttpServer).address;
  if (address._tag === "UnixPathAddress") return yield* Effect.die("Missing TCP address");
  yield* HttpRouter.serve(
    routes.pipe(Layer.provide(observe), Layer.provide(Layer.succeed(Sync.Runtime, engine))),
    {
      disableListenLog: true,
      disableLogger: true,
    },
  ).pipe(
    Layer.provide(
      Layer.succeed(SessionStore.SessionStore, {
        ...Context.get(ctx, SessionStore.SessionStore),
        mobileAccess: ingress,
      }),
    ),
    Layer.provide(Layer.succeedContext(ctx)),
    Layer.provide(Layer.succeedContext(socket)),
    Layer.fresh,
    Layer.build,
  );
  const auth = Context.get(ctx, Auth.EnvironmentAuth);
  const links = Context.get(ctx, Links.PeerLinks);
  const file = (name: string) => path.join(folder, name);
  const read = (name: string) =>
    fs.readFileString(file(name)).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
  const write = (name: string, s: string) => fs.writeFileString(file(name), s);
  const wait = (ok: (s: SyncState) => boolean) =>
    engine.handlers[methods.vibebossSyncSubscribe]().pipe(
      Stream.filter(ok),
      Stream.runHead,
      Effect.timeout("8 seconds"),
    );
  const history = () =>
    engine.handlers[methods.vibebossSyncHistory]({
      version: engine.state().historyVersion,
      limit: 100,
    });
  return {
    label,
    providers,
    db: Context.get(ctx, SqlClient.SqlClient),
    config: Rules.readConfig().pipe(Effect.provide(ctx)),
    edit: (patch: Partial<VibeBossConfig>) =>
      Effect.gen(function* () {
        const cfg = yield* Rules.readConfig();
        yield* Rules.persistConfig(
          { ...cfg, ...patch },
          { memoryChange: { author: "user", source: "integration" } },
        );
      }).pipe(Versions.serialized, Effect.provide(ctx)),
    port: address.port,
    advertise: (d: typeof descriptor) => {
      advertised = d;
    },
    received: () => received,
    routeMock,
    line: (value: VibeBossLineStatus) =>
      Effect.suspend(() => {
        desktopLine = value;
        return engine.refreshLine;
      }),
    tunnel: (use: boolean | "custom") => {
      tunnel = !!use;
      host = use === "custom" ? "owned.example.org" : managedHost;
      ingress.update(++revision, use ? host : null, use === true);
    },
    folder,
    root,
    auth,
    projectId,
    projects,
    links,
    ctx,
    engine,
    transport,
    read,
    write,
    file,
    history,
    wait,
    env: descriptor.environmentId,
    url: "http://127.0.0.1:" + address.port,
    start: start(engine).pipe(Effect.provide(ctx)),
    handlers: engine.handlers,
  };
});
type Machine = Effect.Success<ReturnType<typeof machine>>;
const pair = Effect.fn("SyncTest.link")(function* (a: Machine, b: Machine) {
  const pairing = yield* b.auth.issuePairingCredential();
  yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "full-access" });
});
const net = Effect.fn("SyncTest.exchange")(function* (a: Machine, b: Machine) {
  yield* (yield* a.transport.open(b.env)).exchange;
});
const check = Effect.fn("SyncTest.check")(function* (
  nodes: Machine[],
  name: string,
  expected: string | null,
) {
  for (const node of nodes) expect(yield* node.read(name)).toEqual(expected);
});
const waitForFile = Effect.fn("SyncTest.waitForFile")(function* (
  node: Machine,
  name: string,
  expected: string | null,
) {
  yield* node.handlers[methods.vibebossSyncSubscribe]().pipe(
    Stream.filterEffect(() => node.read(name).pipe(Effect.map((value) => value === expected))),
    Stream.runHead,
    Effect.timeout("8 seconds"),
  );
});

it.live(
  "merges backed-up memories over a one-way link and observes external edits on both hosts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const a = yield* machine("A"),
        b = yield* machine("B");
      yield* pair(a, b);
      yield* a.write("tasks/one.md", "one");
      yield* b.write("tasks/two.md", "two");
      yield* a.write("current.md", "old");
      yield* b.write("current.md", "new");
      yield* net(a, b);
      yield* a.start;
      yield* b.start;
      yield* a.wait((s) => s.devices.some((d) => d.environmentId === b.env && d.online));
      expect(a.engine.state().pairs).toHaveLength(1);
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      yield* a.wait((s) => !!s.lastMerge);
      yield* b.wait((s) => !!s.lastMerge);
      yield* check([a, b], "tasks/one.md", "one");
      yield* check([a, b], "tasks/two.md", "two");
      yield* check([a, b], "current.md", "new");
      const record = (yield* a.history()).entries.find((r) => r.restorable);
      expect(record).toBeDefined();
      const diff = yield* a.handlers[methods.vibebossSyncDiff]({ recordId: record!.recordId });
      expect(diff.saved.content).toEqual({ kind: "text", text: "old" });
      yield* a.handlers[methods.vibebossSyncRestore]({
        recordId: record!.recordId,
        expectedVersion: a.engine.state().version,
        expectedItemVersion: diff.currentVersion,
      });
      yield* waitForFile(b, "current.md", "old");
      const startTime = yield* Clock.currentTimeMillis;
      yield* a.write("tasks/change.md", "added");
      yield* waitForFile(b, "tasks/change.md", "added");
      const added = yield* Clock.currentTimeMillis;
      yield* a.write("tasks/change.md", "changed");
      yield* waitForFile(b, "tasks/change.md", "changed");
      const changed = yield* Clock.currentTimeMillis;
      yield* fs.remove(a.file("tasks/change.md"));
      yield* waitForFile(b, "tasks/change.md", null);
      const removed = yield* Clock.currentTimeMillis;
      expect((yield* b.history()).entries.some((r) => r.action === "deleted" && r.restorable)).toBe(
        true,
      );
      expect(yield* b.links.names).toEqual([]);
      // The receiver has no outbound link. Its agent's burst must result in one remote revision.
      for (let i = 0; i < 5; i++) {
        yield* writeFile(
          b.root,
          { path: "decisions.md", append: "- " + i },
          { author: "agent", source: "integration" },
        ).pipe(Effect.provide(b.ctx));
      }
      const last = yield* Clock.currentTimeMillis;
      const final = yield* b.read("decisions.md");
      expect(final).toContain("- 4");
      yield* waitForFile(a, "decisions.md", final);
      const burstMs = (yield* Clock.currentTimeMillis) - last;
      expect(
        (yield* a.history()).entries.filter(
          (e) => e.item?.kind === "projectMemory" && e.item.path === "decisions.md",
        ),
      ).toHaveLength(1);
      yield* Effect.logInfo("Measured sync", {
        times: [added - startTime, changed - added, removed - changed, burstMs],
        digest: hashOf("old"),
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const trio = Effect.gen(function* () {
  const a = yield* machine("A"),
    b = yield* machine("B"),
    c = yield* machine("C");
  const edges = [
    [a, b],
    [a, c],
    [b, c],
  ] as const;
  const nodes = [a, b, c];
  for (const [from, to] of edges) {
    yield* pair(from, to);
    yield* net(from, to);
  }
  const turn = Effect.fn("SyncTest.turn")(function* (order: readonly number[]) {
    for (const n of order) {
      const [from, to] = edges[n]!;
      yield* net(from, to);
    }
  });
  const enable = a.handlers[methods.vibebossSyncSetEnabled]({
    enabled: true,
    expectedVersion: a.engine.state().version,
  });
  return { a, b, c, edges, nodes, turn, enable };
});

it.live(
  "converges over all six orders with three independent SQLite stores and keeps disconnected work",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { a, b, c, nodes, turn, enable } = yield* trio;
      const round = [0, 1, 2];
      yield* c.write("tasks/kept.md", "retained");
      yield* enable;
      yield* turn(round);
      yield* turn(round);
      yield* turn(round);
      yield* check(nodes, "tasks/kept.md", "retained");
      const orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
      ];
      for (const order of orders) {
        const name = "tasks/order-" + order.join("") + ".md";
        for (const node of nodes) {
          yield* node.write(name, node.label);
          yield* node.engine.rescan();
        }
        yield* turn(order);
        yield* turn(order);
        yield* turn(order);
        yield* check(nodes, name, "C");
        const versions = [];
        for (const node of nodes) {
          const inventory = yield* node.engine.offer(node === a ? b.env : a.env);
          const entry = inventory.entries.find(
            (e) => e.item.kind === "projectMemory" && e.item.path === name,
          );
          expect(entry?.version.counters).toEqual({ A: 1, B: 1, C: 1 });
          versions.push(entry?.version);
        }
        expect(versions[1]).toEqual(versions[0]);
        expect(versions[2]).toEqual(versions[0]);
      }
      yield* a.write("tasks/offline.md", "before");
      yield* a.engine.rescan();
      yield* turn(round);
      yield* turn(round);
      yield* fs.remove(a.file("tasks/offline.md"));
      yield* a.engine.rescan();
      yield* a.write("current.md", "A offline");
      yield* a.engine.rescan();
      yield* c.write("current.md", "C offline");
      yield* c.engine.rescan();
      yield* net(a, b);
      expect(yield* c.read("tasks/offline.md")).toBe("before");
      yield* turn(round);
      yield* turn(round);
      yield* check(nodes, "tasks/offline.md", null);
      yield* check(nodes, "current.md", "C offline");
      const conflict = (yield* a.history()).entries.find(
        (e) => e.item?.kind === "projectMemory" && e.item.path === "current.md" && e.restorable,
      );
      const diff = yield* a.handlers[methods.vibebossSyncDiff]({ recordId: conflict!.recordId });
      expect(diff.saved.content).toEqual({ kind: "text", text: "A offline" });
      yield* a.handlers[methods.vibebossSyncRestore]({
        recordId: conflict!.recordId,
        expectedVersion: a.engine.state().version,
        expectedItemVersion: diff.currentVersion,
      });
      yield* turn(round);
      yield* check(nodes, "current.md", "A offline");
      const stale = a.engine.session(c.env);
      const changeMember = (included: boolean) =>
        a.handlers[methods.vibebossSyncSetMember]({
          expectedVersion: a.engine.state().version,
          environmentId: c.env,
          included,
        });
      yield* changeMember(false);
      yield* turn(round);
      yield* a.write("current.md", "A while disconnected");
      yield* fs.remove(a.file("tasks/kept.md"));
      yield* a.engine.rescan();
      yield* turn(round);
      yield* check([a, b], "tasks/kept.md", null);
      expect(yield* c.read("tasks/kept.md")).toBe("retained");
      expect(yield* c.read("current.md")).toBe("A offline");
      expect((yield* a.links.get(c.env))._tag).toBe("Some");
      yield* changeMember(true);
      yield* turn(round);
      yield* turn(round);
      yield* turn(round);
      yield* check(nodes, "tasks/kept.md", "retained");
      yield* check(nodes, "current.md", "A while disconnected");
      const entry = (yield* a.engine.offer(c.env)).entries[0]!;
      expect(
        yield* a.engine.transfer({ ...stale, action: "read", entry }).pipe(Effect.flip),
      ).toMatchObject({ reason: "stale_join" });
      yield* fs.rename(a.root, a.root + "-moved");
      yield* a.engine.rescan();
      yield* turn(round);
      expect(a.engine.state().issues.some((i) => i.reason === "folder_missing")).toBe(true);
      yield* check([b, c], "tasks/kept.md", "retained");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "syncs common rules with declarations and keeps one restorable deletion for empty and absent values",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      yield* pair(a, b);
      yield* b.edit({ commonRules: "" });
      yield* net(a, b);
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      yield* net(a, b);
      const common = a.engine
        .offer(b.env)
        .pipe(Effect.map((offer) => offer.entries.find((e) => e.item.kind === "commonRules")));
      expect(yield* common).toBeUndefined();
      yield* a.edit({ commonRules: "shared" });
      const { commonRulesUpdatedAt } = yield* Rules.readConfigForSync.pipe(Effect.provide(a.ctx));
      expect(commonRulesUpdatedAt).toBeDefined();
      yield* a.edit({ leadRules: "lead only" });
      expect(
        (yield* Rules.readConfigForSync.pipe(Effect.provide(a.ctx))).commonRulesUpdatedAt,
      ).toBe(commonRulesUpdatedAt);
      yield* a.engine.rescan();
      yield* net(a, b);
      expect((yield* b.config).commonRules).toBe("shared");

      yield* b.edit({ commonRules: undefined });
      yield* b.engine.rescan();
      yield* net(a, b);
      const removed = yield* common;
      expect(removed?.digest).toBeNull();
      expect((yield* a.config).commonRules).toBe("");
      yield* a.engine.rescan();
      yield* b.engine.rescan();
      yield* net(a, b);
      expect(yield* common).toEqual(removed);
      const deletions = (yield* a.history()).entries.filter(
        (r) => r.item?.kind === "commonRules" && r.action === "deleted",
      );
      expect(deletions).toHaveLength(1);
      const recordId = deletions[0]!.recordId;
      const diff = yield* a.handlers[methods.vibebossSyncDiff]({ recordId });
      expect(diff.saved.content).toEqual({ kind: "text", text: "shared" });
      yield* a.handlers[methods.vibebossSyncRestore]({
        recordId,
        expectedVersion: a.engine.state().version,
        expectedItemVersion: diff.currentVersion,
      });
      yield* net(a, b);
      expect((yield* b.config).commonRules).toBe("shared");
      yield* a.handlers[methods.vibebossSyncSetContent]({
        expectedVersion: a.engine.state().version,
        selection: { ...a.engine.state().selection, globalRules: false },
      });
      yield* net(a, b);
      yield* a.edit({ commonRules: "local", leadRules: "still shared" });
      yield* a.engine.rescan();
      yield* net(a, b);
      expect(yield* b.config).toMatchObject({ commonRules: "shared", leadRules: "still shared" });
      yield* a.db`UPDATE vibeboss_sync_log SET at='2000-01-01T00:00:00.000Z' WHERE id=${recordId}`;
      yield* a.engine.refreshAll;
      expect((yield* a.history()).entries.some((e) => e.recordId === recordId)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("keeps unchanged items live and merges reselected items with a late peer", () =>
  Effect.gen(function* () {
    const { a, b, c, nodes, turn, enable } = yield* trio;
    yield* enable;
    for (let i = 0; i < 3; i++) yield* turn([0, 1, 2]);
    const select = (globalRules: boolean) =>
      a.handlers[methods.vibebossSyncSetContent]({
        expectedVersion: a.engine.state().version,
        selection: { ...a.engine.state().selection, globalRules },
      });
    yield* a.engine.disconnect(c.env, { reason: "waiting_online", environmentId: c.env });
    yield* select(false);
    yield* net(a, b);
    yield* a.write("tasks/kept.md", "after deselection");
    yield* a.edit({ perAgent: { codex: "A" } });
    yield* b.edit({ perAgent: { claude: "B" } });
    yield* c.edit({ perAgent: { gemini: "C" } });
    for (const n of nodes) yield* n.engine.rescan();
    yield* net(a, b);
    expect(yield* b.read("tasks/kept.md")).toBe("after deselection");
    expect((yield* b.config).perAgent).toEqual({ claude: "B" });
    yield* select(true);
    yield* net(a, b);
    for (const n of [a, b]) {
      expect(n.engine.state().progress).toBeNull();
      expect((yield* n.config).perAgent).toEqual({ codex: "A", claude: "B" });
    }
    yield* b.edit({ leadRules: "still live", perAgent: { codex: "A", claude: "B2" } });
    yield* b.engine.rescan();
    yield* net(a, b);
    expect(yield* a.config).toMatchObject({ leadRules: "still live", perAgent: { claude: "B2" } });
    for (let i = 0; i < 2; i++) yield* turn([1, 0, 2]);
    for (const n of nodes)
      expect((yield* n.config).perAgent).toEqual({ codex: "A", claude: "B2", gemini: "C" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "readmits one backed-up peer while another is offline, then merges the late peer's files",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B"),
        c = yield* machine("C");
      const offline = (n: Machine) =>
        a.engine.disconnect(n.env, { reason: "waiting_online", environmentId: n.env });
      const include = (n: Machine, included: boolean) =>
        a.handlers[methods.vibebossSyncSetMember]({
          expectedVersion: a.engine.state().version,
          environmentId: n.env,
          included,
        });
      const enable = () =>
        a.handlers[methods.vibebossSyncSetEnabled]({
          enabled: true,
          expectedVersion: a.engine.state().version,
        });
      yield* pair(a, b);
      yield* pair(a, c);
      yield* net(a, b);
      yield* net(a, c);
      yield* offline(c);
      expect(yield* enable().pipe(Effect.flip)).toMatchObject({
        reason: "waiting_online",
        environmentId: c.env,
      });
      yield* net(a, c);
      yield* a.write("current.md", "shared");
      yield* enable();
      for (let i = 0; i < 3; i++) {
        yield* net(a, b);
        yield* net(a, c);
      }
      yield* check([a, b, c], "current.md", "shared");
      yield* offline(c);
      yield* include(b, false);
      yield* net(a, b);
      expect(a.engine.state()).toMatchObject({ phase: "paused", progress: null });
      yield* offline(b);
      expect(yield* include(b, true).pipe(Effect.flip)).toMatchObject({
        reason: "waiting_online",
        environmentId: b.env,
      });
      yield* net(a, b);
      yield* a.write("tasks/left.md", "A");
      yield* b.write("tasks/right.md", "B");
      yield* c.write("tasks/late.md", "C");

      // A missing folder blocks that pair until B can back it up. Other
      // content can finish its fresh backup and sync during readmission.
      yield* a.edit({ leadRules: "available during recovery" });
      const fs = yield* FileSystem.FileSystem;
      yield* fs.rename(b.folder, b.folder + ".away");
      yield* include(b, true);
      yield* net(a, b);
      expect(b.engine.state().issues.some((i) => i.reason === "folder_missing")).toBe(true);
      expect(yield* a.read("tasks/right.md")).toBeNull();
      yield* net(a, b);
      expect((yield* b.config).leadRules).toBe("available during recovery");
      expect(yield* fs.exists(b.folder)).toBe(false);
      yield* fs.rename(b.folder + ".away", b.folder);
      yield* b.engine.rescan();
      for (let i = 0; i < 3; i++) yield* net(a, b);
      yield* check([a, b], "tasks/left.md", "A");
      yield* check([a, b], "tasks/right.md", "B");
      yield* b.write("current.md", "live");
      yield* b.engine.rescan();
      yield* net(a, b);
      expect(yield* a.read("current.md")).toBe("live");
      for (let i = 0; i < 3; i++) {
        yield* net(a, c);
        yield* net(a, b);
      }
      for (const [name, content] of [
        ["left", "A"],
        ["right", "B"],
        ["late", "C"],
      ] as const)
        yield* check([a, b, c], "tasks/" + name + ".md", content);
      yield* check([a, b, c], "current.md", "live");
      yield* include(a, false);
      yield* offline(b);
      yield* offline(c);
      expect(yield* include(a, true).pipe(Effect.flip)).toMatchObject({ reason: "waiting_online" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("keeps the surviving pair in sync when the initiating host disconnects itself", () =>
  Effect.gen(function* () {
    const { a, b, c, enable, turn } = yield* trio;
    yield* enable;
    for (let i = 0; i < 3; i++) yield* turn([0, 1, 2]);
    yield* a.handlers[methods.vibebossSyncSetMember]({
      expectedVersion: a.engine.state().version,
      environmentId: a.env,
      included: false,
    });
    yield* turn([0, 1, 2]);
    yield* b.write("tasks/remaining.md", "remaining pair");
    yield* b.engine.rescan();
    yield* turn([2]);
    yield* check([b, c], "tasks/remaining.md", "remaining pair");
    expect(yield* a.read("tasks/remaining.md")).toBeNull();
    yield* a.handlers[methods.vibebossSyncSetMember]({
      expectedVersion: a.engine.state().version,
      environmentId: a.env,
      included: true,
    });
    for (let i = 0; i < 3; i++) yield* turn([0, 1, 2]);
    expect(yield* a.read("tasks/remaining.md")).toBe("remaining pair");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("does not apply the first merge until every participant has a readable backup", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem,
      path = yield* Path.Path;
    const { a, b, c, turn, enable } = yield* trio;
    yield* a.write("current.md", "original");
    yield* c.write("current.md", "other");
    const storage = path.join(Context.get(c.ctx, Config.ServerConfig).stateDir, "vibeboss");
    yield* fs.makeDirectory(storage, { recursive: true });
    yield* fs.writeFileString(path.join(storage, "sync"), "blocks the backup directory");
    yield* enable;
    yield* turn([0, 1, 2]);
    yield* turn([1, 0, 2]);
    expect(c.engine.state().issues.some((i) => i.reason === "backup_failed")).toBe(true);
    expect(yield* a.read("current.md")).toEqual("original");
    expect(yield* b.read("current.md")).toBeNull();
    expect(yield* c.read("current.md")).toEqual("other");
    yield* fs.remove(path.join(storage, "sync"));
    yield* c.engine.rescan();
    yield* turn([0, 1, 2]);
    yield* turn([0, 1, 2]);
    yield* turn([0, 1, 2]);
    yield* check([a, b, c], "current.md", "other");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "recovers missed edits and deletions after the receiving server exits and reopens its database",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "vb-sync-restart-" });
      const a = yield* machine("A");
      const scope = yield* Scope.make();
      const b = yield* machine("B", { home, port: 0 }).pipe(
        Effect.provideService(Scope.Scope, scope),
      );
      yield* pair(a, b);
      yield* net(a, b);
      yield* putSkill(a, "restart/SKILL.md", "old");
      yield* putSkill(a, "restart/gone", "remove");
      yield* a.edit({ leadRules: "before", members: [teammate("a", "restart", "here")] });
      const original = yield* Taste.create(a.db, tasteFields, {
        quote: "isolated",
        at: yield* now,
        threadTitle: "isolated",
        threadId: ThreadId.make("fixture"),
      });
      yield* a.write("tasks/deleted.md", "gone");
      yield* a.write("current.md", "baseline");
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      yield* net(a, b);
      yield* net(a, b);
      yield* net(a, b);
      yield* check([a, b], "tasks/deleted.md", "gone");
      expect(yield* fs.readFileString(skill(b, "restart/gone"))).toBe("remove");
      expect((yield* b.config).members).toHaveLength(1);
      expect(yield* Taste.get(b.db, original.id)).not.toBeNull();
      yield* Scope.close(scope, Exit.void);
      yield* putSkill(a, "restart/SKILL.md", "new");
      yield* fs.remove(skill(a, "restart/gone"));
      yield* a.edit({ leadRules: "after", members: [] });
      yield* Taste.change(a.db, { id: original.id, expectedVersion: original.version });
      yield* a.write("current.md", "edited while offline");
      yield* fs.remove(a.file("tasks/deleted.md"));
      yield* a.engine.rescan();
      yield* a.start;
      yield* a.wait((s) => s.devices.some((d) => d.environmentId === b.env && !d.online));
      const resumed = yield* machine("B", { home, port: b.port });
      yield* resumed.start;
      yield* waitForFile(resumed, "current.md", "edited while offline");
      yield* waitForFile(resumed, "tasks/deleted.md", null);
      yield* resumed.handlers[methods.vibebossSyncSubscribe]().pipe(
        Stream.filterEffect(() =>
          Effect.gen(function* () {
            const cfg = yield* resumed.config;
            return (
              cfg.members.length === 0 &&
              cfg.leadRules === "after" &&
              !(yield* Taste.get(resumed.db, original.id)) &&
              !(yield* fs.exists(skill(resumed, "restart/gone"))) &&
              (yield* fs.readFileString(skill(resumed, "restart/SKILL.md"))) === "new"
            );
          }),
        ),
        Stream.runHead,
        Effect.timeout("8 seconds"),
      );
      expect(
        (yield* resumed.history()).entries.some((e) => e.action === "deleted" && e.restorable),
      ).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "retries an interrupted multi-megabyte transfer once and rejects untrusted entries and identities",
  () =>
    Effect.gen(function* () {
      const { a, b, c, enable, turn } = yield* trio;
      yield* enable;
      yield* turn([0, 1, 2]);
      yield* turn([0, 1, 2]);
      yield* turn([0, 1, 2]);
      const name = "tasks/large.md";
      const large = "z".repeat(2 * 1024 * 1024);
      yield* a.write(name, large);
      yield* a.engine.rescan();
      const inventory = yield* a.engine.offer(b.env);
      const entry = inventory.entries[0]!;
      const session = a.engine.session(b.env);
      const target = yield* a.links.resolve(b.env, true);
      const body = json({
        ...session,
        action: "write",
        entry,
        content: { kind: "text", text: large },
      });
      // End the TCP connection after a prefix of a real authenticated HTTP request.
      yield* Effect.callback<void>((resume) => {
        const req = NodeHttp.request(b.url + syncPeer.content.path, {
          method: "POST",
          headers: {
            authorization: "Bearer " + target.token,
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
          },
        });
        req.on("error", () => {});
        req.on("close", () => resume(Effect.void));
        req.write(body.slice(0, 128 * 1024), () => req.destroy());
      });
      const remote = yield* a.transport.open(b.env);
      const rejected = (path: string, data: unknown) =>
        remote.post(path, data).pipe(Effect.scoped, Effect.flip);
      expect(
        yield* rejected(syncPeer.content.path, {
          ...session,
          action: "read",
          entry: { ...entry, item: { ...entry.item, path: "../current.md" } },
        }),
      ).toMatchObject({ reason: "invalid_request" });
      // This is a valid exchange after inflation, far smaller than the wire
      // limit when compressed. Reject it before registration or merge.
      expect(
        yield* rejected(syncPeer.check.path, {
          action: "exchange",
          inventory: { ...inventory, publicKey: "a".repeat(16 * 1024 * 1024) },
        }),
      ).toMatchObject({ reason: "invalid_request" });
      expect(
        yield* rejected(syncPeer.check.path, {
          action: "exchange",
          inventory: { ...inventory, environmentId: c.env },
        }),
      ).toMatchObject({ reason: "identity_mismatch" });
      expect(yield* b.read(name)).toBeNull();
      yield* remote.exchange;
      yield* remote.exchange;
      yield* check([a, b], name, large);
      expect(
        (yield* b.history()).entries.filter(
          (e) => e.item?.kind === "projectMemory" && e.item.path === name,
        ),
      ).toHaveLength(1);
      b.advertise(descriptorOf("B", "B", { linkFileSync: true }));
      const legacy = yield* a.transport.open(b.env);
      const plain = yield* legacy.post(syncPeer.check.path, { action: "exchange", inventory });
      expect(yield* plain.json).toMatchObject({ action: "exchange" });
      const received = b.received();
      b.advertise(descriptorOf("other", "other", { linkFileSync: true }));
      expect((yield* net(a, b).pipe(Effect.result))._tag).toBe("Failure");
      expect(b.received()).toBe(received);
      b.advertise(descriptorOf("B", "B"));
      expect(yield* net(a, b).pipe(Effect.flip)).toMatchObject({ reason: "update_required" });
      yield* a.start;
      yield* a.wait((s) =>
        s.issues.some((i) => i.reason === "update_required" && i.environmentId === b.env),
      );
      yield* waitForFile(c, name, large);
      yield* check([a, c], name, large);
      const pairing = yield* a.auth.issuePairingCredential();
      yield* c.links.link({ url: a.url, pairingCode: pairing.credential, access: "read-only" });
      const partial = yield* c.links.resolve(a.env, true);
      const denied = yield* HttpClient.withScope(
        Context.get(c.ctx, PeerHttp.PeerHttpClient),
      ).execute(
        HttpClientRequest.post(a.url + syncPeer.check.path).pipe(
          HttpClientRequest.setHeader("authorization", "Bearer " + partial.token),
          HttpClientRequest.bodyJsonUnsafe({
            action: "exchange",
            inventory: yield* c.engine.offer(a.env),
          }),
        ),
      );
      expect(denied.status).toBe(403);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "enforces the provider's limit, replaces disconnected members, and permits four on direct links",
  () =>
    Effect.gen(function* () {
      const { a, b, c, enable, turn } = yield* trio;
      yield* a.write("current.md", "one");
      yield* enable;
      yield* turn([0, 1, 2]);
      yield* turn([0, 1, 2]);
      yield* turn([0, 1, 2]);
      const d = yield* machine("D");
      yield* pair(a, d);
      yield* net(a, d);
      b.tunnel(true);
      yield* net(a, b);
      const set = (node: Machine, included: boolean) =>
        a.handlers[methods.vibebossSyncSetMember]({
          environmentId: node.env,
          included,
          expectedVersion: a.engine.state().version,
        });
      expect(a.engine.state()).toMatchObject({ limit: 3, count: 3 });
      expect(yield* set(d, true).pipe(Effect.flip)).toMatchObject({
        _tag: "SyncDeviceLimitError",
        count: 3,
        limit: 3,
        requestedCount: 4,
      });
      const inventory = yield* a.engine.offer(b.env);
      const group = inventory.group!;
      const forged = {
        ...group,
        version: tick(a.env, yield* now, group.version),
        members: [...group.members, { environmentId: d.env, joinId: "fourth" }],
      };
      const endpoint = yield* a.transport.open(b.env);
      const rejected = yield* endpoint
        .post(syncPeer.check.path, {
          action: "exchange",
          inventory: { ...inventory, group: forged },
        })
        .pipe(Effect.scoped, Effect.flip);
      expect(rejected).toMatchObject({
        _tag: "SyncDeviceLimitError",
        limit: 3,
        count: 3,
        requestedCount: 4,
      });
      expect(b.engine.state()).toMatchObject({ limit: 3, count: 3 });
      yield* a.write("current.md", "two");
      yield* a.engine.rescan();
      yield* turn([0, 1, 2]);
      yield* check([a, b, c], "current.md", "two");
      yield* set(c, false);
      yield* turn([0, 1, 2]);
      yield* set(d, true);
      for (let n = 0; n < 4; n++) {
        yield* net(a, b);
        yield* net(a, d);
      }
      yield* check([a, b, d], "current.md", "two");
      expect(b.engine.state()).toMatchObject({ count: 3, limit: 3 });
      expect(d.engine.state()).toMatchObject({ count: 3, limit: 3 });
      expect(d.engine.state().devices.find((n) => n.environmentId === b.env)?.online).toBe(true);
      for (const node of [b, c, d]) node.tunnel("custom");
      yield* net(a, b);
      expect(a.engine.state().limit).toBeNull();
      yield* set(c, true);
      for (let n = 0; n < 4; n++) {
        yield* turn([0, 1, 2]);
        yield* net(a, d);
      }
      yield* a.write("current.md", "four");
      yield* a.engine.rescan();
      yield* turn([0, 1, 2]);
      yield* net(a, d);
      yield* check([a, b, c, d], "current.md", "four");
      expect(a.engine.state()).toMatchObject({ count: 4, limit: null });
      expect(d.engine.state().links.some((l) => l.route === "custom")).toBe(true);
      for (const node of [b, c, d]) node.tunnel(false);
      yield* turn([0, 1, 2]);
      yield* net(a, d);
      expect(d.engine.state().links.some((l) => l.route === "direct")).toBe(true);
      b.tunnel(true);
      expect(yield* net(a, b).pipe(Effect.flip)).toMatchObject({
        _tag: "SyncDeviceLimitError",
        count: 4,
        limit: 3,
      });
      expect(b.engine.state().issues.some((i) => i.reason === "device_limit")).toBe(true);
      yield* a.write("current.md", "direct");
      yield* a.engine.rescan();
      yield* net(a, d);
      yield* check([a, d], "current.md", "direct");
      expect(yield* b.read("current.md")).toEqual("four");
      yield* a.start;
      yield* a.wait((s) => s.limit === 3 && s.issues.some((i) => i.reason === "device_limit"));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "pairs only registered, unambiguous projects and protects drafts, missing folders and disabled items",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const a = yield* machine("A"),
        b = yield* machine("B");
      const alternate = a.root + "-copy";
      yield* fs.makeDirectory(alternate);
      yield* a.projects.create({
        commandId: CommandId.make("duplicate"),
        projectId: ProjectId.make("copy"),
        title: "A",
        workspaceRoot: alternate,
      });
      yield* a.handlers[methods.vibebossSyncGetState]();
      yield* fs.remove(b.folder, { recursive: true });
      yield* pair(a, b);
      yield* net(a, b);
      expect(a.engine.state().pairs).toEqual([]);
      const refs = [a, b].map((n) => ({ environmentId: n.env, projectId: n.projectId }));
      const save = (enabled: boolean, pairId?: string) =>
        a.handlers[methods.vibebossSyncSaveProject]({
          expectedVersion: a.engine.state().version,
          title: "Shared",
          projects: refs,
          enabled,
          ...(pairId ? { pairId } : {}),
        });
      const result = yield* save(true);
      const pairId = result.pairs[0]!.pairId;
      yield* a.write("current.md", "first");
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: result.version,
      });
      yield* net(a, b);
      yield* net(a, b);
      yield* net(a, b);
      yield* check([a, b], "current.md", "first");
      for (const node of [a, b])
        expect(yield* node.projects.getById(node.projectId)).toMatchObject({
          value: { title: "Shared", workspaceRoot: node.root },
        });
      const draft = yield* readFile(b.root, "current.md").pipe(Effect.provide(b.ctx));
      yield* a.write("current.md", "incoming");
      yield* a.engine.rescan();
      yield* net(a, b);
      const stale = yield* writeFile(
        b.root,
        { path: "current.md", content: "draft", expectedVersion: draft.version },
        { author: "user", source: "", requireVersion: b.engine.syncsProject(b.projectId) },
      ).pipe(Effect.provide(b.ctx), Effect.flip);
      expect(stale.detail).toContain("已更新");
      yield* check([a, b], "current.md", "incoming");
      yield* fs.rename(b.folder, b.folder + "-old");
      yield* b.engine.rescan();
      expect(b.engine.state().issues.some((i) => i.reason === "folder_missing")).toBe(true);
      yield* net(a, b);
      expect(yield* a.read("current.md")).toBe("incoming");
      yield* fs.writeFileString(b.folder, "not a directory");
      yield* b.engine.rescan();
      expect(b.engine.state().issues.some((i) => i.reason === "read_failed")).toBe(true);
      yield* fs.remove(b.folder);
      yield* fs.rename(b.folder + "-old", b.folder);
      yield* b.engine.rescan();
      const original = (yield* a.engine.offer(b.env)).entries[0]!;
      yield* save(false, pairId);
      yield* net(a, b);
      yield* a.write("current.md", "local");
      yield* a.engine.rescan();
      yield* net(a, b);
      expect(yield* b.read("current.md")).toBe("incoming");
      yield* save(true, pairId);
      yield* net(a, b);
      yield* net(a, b);
      yield* net(a, b);
      yield* check([a, b], "current.md", "local");
      expect(
        yield* a.engine
          .transfer({ ...a.engine.session(b.env), action: "read", entry: original })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "invalid_scope" });
      const before = yield* b.history();
      const record = before.entries.find((e) => e.restorable)!;
      const diff = yield* b.handlers[methods.vibebossSyncDiff]({ recordId: record.recordId });
      yield* b.handlers[methods.vibebossSyncSetEnabled]({
        enabled: false,
        expectedVersion: b.engine.state().version,
      });
      yield* b.handlers[methods.vibebossSyncRestore]({
        recordId: record.recordId,
        expectedVersion: b.engine.state().version,
        expectedItemVersion: diff.currentVersion,
      });
      yield* net(a, b);
      expect(yield* a.read("current.md")).toBe("local");
      expect(yield* b.read("current.md")).not.toBe("local");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const tasteFields = {
  scene: "doc" as const,
  title: "Review",
  want: "Keep clear steps",
  avoid: "Ambiguous labels",
  recallWhen: "Writing a guide",
};
const teammate = (id: string, name: string, note: string) => ({
  id,
  name,
  note,
  model: "model-" + id,
  providerInstanceId: "codex",
  effort: "high",
});
const settle = ([a, b, c]: Machine[]) =>
  Effect.gen(function* () {
    for (let n = 0; n < 3; n++) {
      yield* net(a!, b!);
      yield* net(a!, c!);
      yield* net(b!, c!);
    }
  });
it.live(
  "synchronizes selected fields and safe memories across three independent homes, preserving local providers",
  () =>
    Effect.gen(function* () {
      const { a, b, c, nodes, enable, turn } = yield* trio;
      const fs = yield* FileSystem.FileSystem;
      yield* a.edit({
        lead: { providerInstanceId: "codex", note: "local" },
        members: [teammate("a", "writer", "old"), teammate("a2", "helper", "assist")],
        sharedRules: "left",
        leadRules: "Use @writer and @helper",
        perAgent: { codex: "first" },
      });
      yield* b.edit({
        lead: { providerInstanceId: "claudeAgent", note: "private" },
        members: [teammate("b", "writer", "new")],
        sharedRules: "right",
        perAgent: { claude: "second" },
      });
      const first = yield* Taste.create(a.db, tasteFields, {
        quote: "private extract",
        threadId: ThreadId.make("private-thread"),
        threadTitle: "private title",
        at: yield* now,
      });
      yield* enable;
      yield* settle(nodes);
      const cfg = yield* b.config;
      expect(cfg.lead).toEqual({ providerInstanceId: "claudeAgent", note: "private" });
      expect(cfg.members.find((m) => m.name === "writer")).toMatchObject({
        model: "model-b",
        note: "new",
      });
      expect(cfg.members.find((m) => m.name === "helper")).toMatchObject({
        providerInstanceId: "",
        model: "",
      });
      expect((yield* a.config).members.find((m) => m.name === "writer")).toMatchObject({
        model: "model-a",
        note: "new",
      });
      expect(b.engine.state().issues.some((i) => i.reason === "member_unconfigured")).toBe(true);
      expect(b.engine.state().phase).toBe("synced");
      const paths = yield* Rules.resolvePaths.pipe(Effect.provide(b.ctx));
      const generated = yield* fs.readFileString(paths.target("claude"));
      expect(generated).toContain("@writer（派给");
      expect(generated).not.toContain("@helper（派给");
      expect(generated).not.toContain("- @helper");
      const guard = rosterCheck.get(Context.get(b.ctx, Config.ServerConfig).stateDir)!;
      expect(yield* guard(namedMember("@helper：review")!)).toBe(true);
      for (const node of nodes) {
        const state = yield* node.config;
        expect(state.sharedRules).toBe("right");
        expect(state.perAgent).toEqual({ codex: "first", claude: "second" });
        const entry = yield* Taste.get(node.db, first.id);
        expect(entry?.sources.length).toBe(node === a ? 1 : 0);
      }
      const draft = Versions.configVersion(cfg);
      const changed = { ...tasteFields, want: "Numbered steps" };
      yield* a.edit({
        members: (yield* a.config).members.map((m) =>
          m.name === "writer" ? { ...m, name: "editor" } : m,
        ),
        sharedRules: "offline A",
      });
      yield* Taste.change(a.db, { id: first.id, expectedVersion: first.version, fields: changed });
      yield* a.engine.rescan();
      yield* c.edit({ sharedRules: "offline C" });
      yield* c.engine.rescan();
      yield* net(a, b);
      expect((yield* c.config).members.some((m) => m.name === "writer")).toBe(true);
      yield* settle(nodes);
      expect((yield* b.config).members.find((m) => m.name === "editor")?.model).toBe("model-b");
      expect((yield* b.config).sharedRules).toBe("offline C");
      expect((yield* Taste.get(c.db, first.id))?.want).toBe("Numbered steps");
      expect(
        yield* Personal.saveUserConfig(
          { patch: { leadRules: "stale" }, expectedVersion: draft },
          b.providers,
        ).pipe(Effect.provide(b.ctx), Effect.flip),
      ).toMatchObject({ code: "config_conflict" });
      const conflict = (yield* a.history()).entries.find(
        (e) => e.item?.kind === "personalMemory" && e.action === "conflict",
      )!;
      const diff = yield* a.handlers[methods.vibebossSyncDiff]({ recordId: conflict.recordId });
      yield* a.handlers[methods.vibebossSyncRestore]({
        recordId: conflict.recordId,
        expectedVersion: a.engine.state().version,
        expectedItemVersion: diff.currentVersion,
      });
      yield* settle(nodes);
      expect((yield* c.config).sharedRules).toBe("offline A");
      const include = (included: boolean) =>
        a.handlers[methods.vibebossSyncSetMember]({
          environmentId: c.env,
          included,
          expectedVersion: a.engine.state().version,
        });
      yield* include(false);
      yield* turn([0, 1, 2]);
      yield* a.edit({ members: [], perAgent: {}, sharedRules: "" });
      const existing = (yield* Taste.get(a.db, first.id))!;
      yield* Taste.change(a.db, { id: first.id, expectedVersion: existing.version });
      yield* a.engine.rescan();
      yield* net(a, b);
      expect((yield* b.config).members).toEqual([]);
      expect(yield* Taste.get(b.db, first.id)).toBeNull();
      expect((yield* c.config).members).toHaveLength(2);
      yield* include(true);
      yield* settle(nodes);
      expect((yield* a.config).members).toHaveLength(2);
      expect((yield* Taste.get(b.db, first.id))?.want).toBe("Numbered steps");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("pauses an over-capacity pitfall merge without evicting any entry", () =>
  Effect.gen(function* () {
    const { a, b, c, nodes, enable } = yield* trio;
    for (const n of [a, b]) {
      yield* n.db.withTransaction(
        Effect.gen(function* () {
          for (let i = 0; i < (n === a ? 101 : 100); i++) {
            yield* Changes.syncEntry(n.db, n.label + i, null, {
              kind: "pitfall",
              ...tasteFields,
              title: n.label + i,
            });
          }
        }),
      );
    }
    yield* enable;
    yield* settle(nodes);
    expect(
      yield* Effect.forEach([a, b, c], (n) =>
        Taste.entries(n.db).pipe(Effect.map((entries) => entries.length)),
      ),
    ).toEqual([101, 100, 101]);
    expect(a.engine.state().issues.some((i) => i.reason === "pitfall_limit")).toBe(true);
    expect(a.engine.state().phase).toBe("synced");
    expect((yield* a.history()).entries.some((e) => e.action === "skipped")).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const skillDir = (n: Machine, agent = "codex") =>
  Context.get(n.ctx, Config.ServerConfig).stateDir + "/vibeboss/preview/" + agent + "/skills";
const skill = (n: Machine, rel: string, agent = "codex") => skillDir(n, agent) + "/" + rel;
const putSkill = Effect.fn("SyncTest.skill")(function* (
  n: Machine,
  rel: string,
  value: string | Uint8Array,
  agent = "codex",
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const target = skill(n, rel, agent);
  yield* fs.makeDirectory(path.dirname(target), { recursive: true });
  yield* fs.writeFile(target, typeof value === "string" ? Buffer.from(value) : value);
});
it.live("keeps the caller's catalog private before joining and after leaving", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B");
    const catalog = (node: Machine) =>
      node.handlers[methods.vibebossSyncCatalog]({ version: node.engine.state().catalogVersion });
    for (const n of [a, b]) {
      yield* putSkill(n, "private-" + n.label + "/SKILL.md", "description of " + n.label);
      yield* n.engine.refreshAll;
    }
    yield* pair(a, b);
    const requests = b.received();
    yield* a.start;
    yield* a.handlers[methods.vibebossSyncGetState]();
    expect(a.engine.wantsConnection(b.env)).toBe(false);
    expect(b.received()).toBe(requests);
    yield* a.wait((s) => s.devices.some((d) => d.environmentId === b.env && d.online));
    const proposal = yield* a.engine.offer(b.env);
    expect(proposal).toMatchObject({
      catalog: { projects: [], skills: [] },
      group: null,
      entries: [],
      scopes: [],
    });
    expect((yield* catalog(a)).projects).toHaveLength(2);
    expect((yield* catalog(a)).skills).toHaveLength(2);
    expect((yield* catalog(b)).projects).toHaveLength(1);
    expect((yield* catalog(b)).skills).toHaveLength(1);
    expect((yield* catalog(a)).projects.find((p) => p.environmentId === b.env)?.displayPath).toBe(
      "project",
    );
    // The short-lived page subscription on A has ended. Observe the incoming
    // stream closing from B, which has no credentials with which to dial A.
    expect(a.engine.wantsConnection(b.env)).toBe(false);
    yield* b.wait((s) => !s.devices.some((d) => d.environmentId === a.env && d.online));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("sends only stop information when disconnecting or disabling during a pending merge", () =>
  Effect.gen(function* () {
    const { a, b, c, enable, turn } = yield* trio;
    yield* enable;
    yield* turn([0]);
    expect(a.engine.state().phase).toBe("initial_merge");
    expect((yield* a.engine.offer(b.env)).catalog.projects[0]?.displayPath).toBe("project");
    yield* a.handlers[methods.vibebossSyncSetMember]({
      expectedVersion: a.engine.state().version,
      environmentId: b.env,
      included: false,
    });
    expect(yield* a.engine.offer(b.env)).toMatchObject({
      catalog: { projects: [], skills: [] },
      group: { pairs: [], scopes: [] },
      entries: [],
      scopes: [],
    });
    yield* turn([0]);
    expect(b.engine.state().phase).toBe("disconnected");
    const view = yield* b.handlers[methods.vibebossSyncCatalog]({
      version: b.engine.state().catalogVersion,
    });
    expect(view.projects.map((p) => p.environmentId)).toEqual([b.env]);
    expect((yield* b.engine.offer(a.env)).catalog.projects).toEqual([]);
    yield* a.engine.disconnect(c.env, { reason: "waiting_online", environmentId: c.env });
    yield* a.handlers[methods.vibebossSyncSetEnabled]({
      expectedVersion: a.engine.state().version,
      enabled: false,
    });
    expect(a.engine.state().phase).toBe("off");
    expect(yield* a.engine.offer(c.env)).toMatchObject({
      catalog: { projects: [], skills: [] },
      group: { enabled: false, pairs: [], scopes: [] },
    });
    expect(
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        expectedVersion: a.engine.state().version,
        enabled: true,
      }).pipe(Effect.flip),
    ).toMatchObject({ reason: "waiting_online" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "syncs linked skills, filters dependencies and secrets, pauses lost targets, and restores a conflict",
  () =>
    Effect.gen(function* () {
      const { a, b, c, nodes, enable, turn } = yield* trio,
        fs = yield* FileSystem.FileSystem;
      const real = a.root + "/actual";
      yield* fs.makeDirectory(real, { recursive: true });
      yield* fs.makeDirectory(skillDir(a), { recursive: true });
      yield* fs.symlink(real, skill(a, "links"));
      yield* fs.symlink(a.root + "/missing", skill(a, "broken"));
      yield* putSkill(b, "broken/SKILL.md", "leave the unused link alone");
      yield* putSkill(a, "links/SKILL.md", "linked B");
      yield* putSkill(a, "links/data.bin", new Uint8Array([0, 47, 255]));
      yield* putSkill(a, "deps/SKILL.md", "dependencies");
      yield* putSkill(a, "deps/.gitignore", "build/\n*.bak\n!ok.bak\n");
      yield* putSkill(a, "deps/ok.bak", "yes");
      yield* putSkill(a, "deps/.env.example", "example");
      yield* putSkill(a, "deps/SKILL.md", "claude only", "claude");
      const denied = [
        ".venv/python",
        "node_modules/module",
        "venv/text",
        "__pycache__/bin",
        ".git/config",
        "ms-playwright/browser",
        ".trash/file",
        "synced/file",
        ".DS_Store",
        "build/a",
        "ignored.bak",
        ".env",
        ".env.local",
        "data.pem",
        "key.key",
        "id_rsa.pub",
        "id_ed25519",
        "credentials-test.json",
        ".credentials.json",
        "auth.json",
        "test.p12",
      ];
      for (const rel of denied) yield* putSkill(a, "deps/" + rel, "skip");
      yield* fs.symlink(real, skill(a, "deps/out"));
      yield* putSkill(b, "links/SKILL.md", "linked B");
      yield* putSkill(b, "links/unique.md", "only B");
      yield* enable;
      yield* settle(nodes);
      expect((yield* fs.lstat(skill(a, "broken"))).type).toBe("SymbolicLink");
      expect(yield* fs.exists(a.root + "/missing")).toBe(false);
      expect(
        a.engine.state().issues.some((i) => "skillId" in i && i.skillId === "codex:broken"),
      ).toBe(false);
      expect((yield* fs.lstat(skill(a, "links"))).type).toBe("SymbolicLink");
      expect(yield* fs.readFileString(real + "/unique.md")).toBe("only B");
      for (const n of [b, c]) {
        expect(yield* fs.readFileString(skill(n, "links/SKILL.md"))).toBe("linked B");
        expect([...(yield* fs.readFile(skill(n, "links/data.bin")))]).toEqual([0, 47, 255]);
        expect(yield* fs.readFileString(skill(n, "deps/SKILL.md"))).toBe("dependencies");
        expect(yield* fs.readFileString(skill(n, "deps/SKILL.md", "claude"))).toBe("claude only");
        expect(yield* fs.readFileString(skill(n, "deps/ok.bak"))).toBe("yes");
        expect(yield* fs.readFileString(skill(n, "deps/.env.example"))).toBe("example");
        for (const rel of [...denied, "out"])
          expect(yield* fs.exists(skill(n, "deps/" + rel))).toBe(false);
      }
      yield* fs.rename(real, real + "-missing");
      yield* a.engine.rescan();
      expect(
        a.engine
          .state()
          .issues.some((i) => i.reason === "folder_missing" && i.skillId === "codex:links"),
      ).toBe(true);
      yield* net(a, b);
      expect(yield* fs.exists(skill(b, "links/data.bin"))).toBe(true);
      yield* fs.rename(real + "-missing", real);
      yield* putSkill(a, "links/SKILL.md", "A offline");
      yield* a.engine.rescan();
      yield* putSkill(c, "links/SKILL.md", "C offline");
      yield* c.engine.rescan();
      yield* settle(nodes);
      expect(yield* fs.readFileString(real + "/SKILL.md")).toBe("C offline");
      const conflict = (yield* a.history()).entries.find(
        (e) => e.action === "conflict" && e.item?.kind === "skill",
      )!;
      const preview = yield* a.handlers[methods.vibebossSyncDiff]({ recordId: conflict.recordId });
      expect(preview.saved.content).toEqual({ kind: "binary", sizeBytes: 9 });
      yield* a.handlers[methods.vibebossSyncRestore]({
        recordId: conflict.recordId,
        expectedVersion: a.engine.state().version,
        expectedItemVersion: preview.currentVersion,
      });
      yield* settle(nodes);
      expect(yield* fs.readFileString(skill(c, "links/SKILL.md"))).toBe("A offline");
      const include = (included: boolean) =>
        a.handlers[methods.vibebossSyncSetMember]({
          environmentId: c.env,
          included,
          expectedVersion: a.engine.state().version,
        });
      yield* include(false);
      yield* turn([0, 1, 2]);
      yield* fs.remove(skill(b, "links"), { recursive: true });
      yield* b.engine.rescan();
      yield* net(a, b);
      expect(yield* fs.exists(skill(a, "links"))).toBe(false);
      expect(yield* fs.readFileString(real + "/SKILL.md")).toBe("A offline");
      expect(yield* fs.exists(real + "/data.bin")).toBe(true);
      expect(yield* fs.exists(skill(c, "links/data.bin"))).toBe(true);
      yield* include(true);
      yield* settle(nodes);
      expect(yield* fs.exists(skill(a, "links/data.bin"))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("finishes each new skill before exposing the next and safely readmits a partial copy", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B"),
      fs = yield* FileSystem.FileSystem;
    yield* pair(a, b);
    yield* net(a, b);
    yield* a.write("current.md", "notes");
    const names = ["first", "second", "third"];
    for (const name of names) {
      yield* putSkill(a, name + "/SKILL.md", name);
      yield* putSkill(a, name + "/helper.js", "helper");
    }
    const set = (enabled: boolean) =>
      a.handlers[methods.vibebossSyncSetEnabled]({
        enabled,
        expectedVersion: a.engine.state().version,
      });
    yield* set(true);
    // Drop the link after the project, one complete skill and one marker.
    a.routeMock.remainingContent = 4;
    expect(yield* net(a, b).pipe(Effect.flip)).toMatchObject({
      reason: { _tag: "StatusCodeError" },
    });
    // The following skill also failed, so stop instead of trying every file.
    expect(a.routeMock.remainingContent).toBe(-2);
    expect(yield* b.read("current.md")).toBe("notes");
    expect(yield* fs.readFileString(skill(b, "first/helper.js"))).toBe("helper");
    expect(yield* fs.readDirectory(skill(b, "second"))).toEqual(["SKILL.md"]);
    expect(yield* fs.exists(skill(b, "third"))).toBe(false);
    a.routeMock.remainingContent = Infinity;
    yield* set(false);
    yield* net(a, b);
    yield* fs.remove(skill(b, "second"), { recursive: true });
    yield* set(true);
    for (let i = 0; i < 3; i++) yield* net(a, b);
    for (const n of [a, b])
      for (const name of names) {
        expect(yield* fs.readFileString(skill(n, name + "/SKILL.md"))).toBe(name);
        expect(yield* fs.readFileString(skill(n, name + "/helper.js"))).toBe("helper");
      }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "retains the original edit times when resuming a partial replacement and adding a peer",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B"),
        c = yield* machine("C"),
        fs = yield* FileSystem.FileSystem;
      const marker = "demo/SKILL.md",
        script = "demo/script";
      const set = (enabled: boolean) =>
        a.handlers[methods.vibebossSyncSetEnabled]({
          enabled,
          expectedVersion: a.engine.state().version,
        });
      const date = (file: string, seconds: number) => fs.utimes(file, seconds, seconds);
      for (const [node, at] of [
        [a, 1_700_000_002],
        [c, 1_700_000_003],
      ] as const) {
        yield* node.write("current.md", node.label);
        yield* putSkill(node, marker, node.label);
        yield* putSkill(node, script, node.label);
        yield* date(node.file("current.md"), at);
        yield* date(skill(node, marker), at);
        yield* date(skill(node, script), 1_700_000_000);
      }
      yield* putSkill(b, marker, "older and longer");
      yield* putSkill(b, script, "B");
      yield* date(skill(b, marker), 1_700_000_001);
      yield* date(skill(b, script), 1_700_000_001);
      yield* pair(a, b);
      yield* net(a, b);
      yield* set(true);
      // The newest file has already arrived when the link drops. B still has
      // its old script, which is newer than A's script but not A's release.
      a.routeMock.remainingContent = 2;
      yield* net(a, b);
      expect(a.engine.state().issues).toMatchObject([
        { reason: "read_failed", skillId: "codex:demo" },
      ]);
      a.routeMock.remainingContent = Infinity;
      expect(yield* fs.readFileString(skill(b, script))).toBe("B");
      for (const file of [(n: Machine) => n.file("current.md"), (n: Machine) => skill(n, marker)]) {
        expect(yield* fs.readFileString(file(b))).toBe("A");
        expect((yield* fs.stat(file(b))).mtime).toEqual((yield* fs.stat(file(a))).mtime);
      }
      yield* set(false);
      yield* net(a, b);
      yield* set(true);
      for (let i = 0; i < 3; i++) yield* net(a, b);
      for (const n of [a, b]) expect(yield* fs.readFileString(skill(n, script))).toBe("A");
      yield* pair(a, c);
      yield* net(a, c);
      yield* a.handlers[methods.vibebossSyncSetMember]({
        environmentId: c.env,
        included: true,
        expectedVersion: a.engine.state().version,
      });
      for (let i = 0; i < 4; i++) {
        yield* net(a, b);
        yield* net(a, c);
      }
      for (const n of [a, b, c]) {
        expect(yield* n.read("current.md")).toBe("C");
        expect(yield* fs.readFileString(skill(n, marker))).toBe("C");
        expect(yield* fs.readFileString(skill(n, script))).toBe("C");
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "deletes obsolete empty files first and preserves a save while staging the replacement",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const a = yield* machine("A");
      let target = "";
      let saved = false;
      const b: Machine = yield* machine(
        "B",
        undefined,
        FileSystem.make({
          ...fs,
          utimes: (file, access, modified) =>
            fs.utimes(file, access, modified).pipe(
              Effect.tap(() =>
                Effect.gen(function* () {
                  if (saved || !target || !file.startsWith(target + ".")) return;
                  expect(yield* fs.exists(skill(b, "demo/obsolete"))).toBe(false);
                  yield* fs.writeFileString(target, "editor save");
                  saved = true;
                }),
              ),
            ),
        }),
      );
      target = skill(b, "demo/SKILL.md");
      yield* putSkill(a, "demo/SKILL.md", "new");
      yield* putSkill(b, "demo/SKILL.md", "a longer old version");
      yield* putSkill(b, "demo/obsolete", "");
      yield* fs.utimes(target, 1_700_000_000, 1_700_000_000);
      yield* fs.utimes(skill(b, "demo/obsolete"), 1_700_000_000, 1_700_000_000);
      yield* fs.utimes(skill(a, "demo/SKILL.md"), 1_700_000_001, 1_700_000_001);
      yield* pair(a, b);
      yield* net(a, b);
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      for (let i = 0; i < 3; i++) yield* net(a, b);
      expect(saved).toBe(true);
      for (const n of [a, b]) {
        expect(yield* fs.readFileString(skill(n, "demo/SKILL.md"))).toBe("editor save");
        expect(yield* fs.readDirectory(skill(n, "demo"))).toEqual(["SKILL.md"]);
      }
      const conflicts = (yield* b.history()).entries.filter((e) => e.action === "conflict");
      expect(conflicts.map((e) => e.item)).toEqual([
        { kind: "skill", skillId: "codex:demo", path: "obsolete" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("completes the initial merge despite one skill with incompatible paths", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B"),
      fs = yield* FileSystem.FileSystem;
    yield* putSkill(a, "demo/SKILL.md", "demo");
    yield* putSkill(a, "demo/helpers", "file");
    yield* putSkill(b, "demo/SKILL.md", "demo");
    yield* putSkill(b, "demo/helpers/script", "child");
    yield* putSkill(a, "later/SKILL.md", "normal");
    yield* pair(a, b);
    yield* net(a, b);
    yield* a.handlers[methods.vibebossSyncSetEnabled]({
      enabled: true,
      expectedVersion: a.engine.state().version,
    });
    for (let i = 0; i < 3; i++) yield* net(a, b);
    for (const n of [a, b]) {
      expect(n.engine.state().phase).toBe("synced");
      expect(n.engine.state().issues).toMatchObject([
        { skillId: "codex:demo", reason: "read_failed" },
      ]);
      expect(yield* fs.readFileString(skill(n, "later/SKILL.md"))).toBe("normal");
    }
    expect(yield* fs.readFileString(skill(a, "demo/helpers"))).toBe("file");
    expect(yield* fs.readFileString(skill(b, "demo/helpers/script"))).toBe("child");

    yield* fs.rename(skill(a, "demo/helpers"), skill(a, "demo/spare"));
    yield* a.engine.rescan(true);
    for (let i = 0; i < 3; i++) yield* net(a, b);
    for (const n of [a, b]) {
      expect(n.engine.state().issues).toEqual([]);
      expect(yield* fs.readFileString(skill(n, "demo/spare"))).toBe("file");
      expect(yield* fs.readFileString(skill(n, "demo/helpers/script"))).toBe("child");
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("syncs case-only renames and renames back without deleting the new spelling", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B"),
      fs = yield* FileSystem.FileSystem;
    yield* a.write("tasks/readme.md", "notes");
    yield* putSkill(b, "demo/SKILL.md", "demo");
    yield* putSkill(b, "demo/readme.md", "guide");
    yield* pair(a, b);
    yield* net(a, b);
    yield* a.handlers[methods.vibebossSyncSetEnabled]({
      enabled: true,
      expectedVersion: a.engine.state().version,
    });
    let name = "readme.md";
    for (const next of ["readme.md", "README.md", "readme.md"]) {
      if (next !== name) {
        yield* fs.rename(a.file("tasks/" + name), a.file("tasks/" + next));
        yield* fs.rename(skill(b, "demo/" + name), skill(b, "demo/" + next));
        yield* a.engine.rescan(true);
        yield* b.engine.rescan(true);
      }
      for (let i = 0; i < 3; i++) yield* net(a, b);
      for (const n of [a, b]) {
        expect(n.engine.state().issues).toEqual([]);
        expect(yield* fs.readDirectory(n.file("tasks"))).toEqual([next]);
        expect(yield* n.read("tasks/" + next)).toBe("notes");
        expect((yield* fs.readDirectory(skill(n, "demo"))).toSorted()).toEqual(
          ["SKILL.md", next].toSorted(),
        );
        expect(yield* fs.readFileString(skill(n, "demo/" + next))).toBe("guide");
      }
      name = next;
    }

    // Deleting the old file can leave a non-empty directory behind. Its
    // spelling must converge without deleting files outside the sync scope.
    yield* fs.makeDirectory(a.file("spec/scripts"), { recursive: true });
    yield* a.write("spec/scripts/a.md", "notes");
    yield* putSkill(b, "demo/scripts/a.js", "script");
    const exchange = Effect.gen(function* () {
      yield* a.engine.rescan(true);
      yield* b.engine.rescan(true);
      yield* net(a, b);
    });
    yield* exchange;
    yield* b.write("spec/scripts/.DS_Store", "local");
    yield* putSkill(a, "demo/scripts/.DS_Store", "local");
    yield* fs.rename(a.file("spec/scripts"), a.file("spec/Scripts"));
    yield* fs.rename(skill(b, "demo/scripts"), skill(b, "demo/Scripts"));
    yield* exchange;
    yield* exchange;
    const history = () => [a, b].map((n) => n.engine.state().historyVersion);
    const settled = history();
    for (let i = 0; i < 3; i++) yield* exchange;
    expect(history()).toEqual(settled);
    expect(yield* fs.readDirectory(b.file("spec"))).toContain("Scripts");
    expect(yield* fs.readDirectory(skill(a, "demo"))).toContain("Scripts");
    expect(yield* b.read("spec/Scripts/a.md")).toBe("notes");
    expect(yield* fs.readFileString(skill(a, "demo/Scripts/a.js"))).toBe("script");
    expect(yield* b.read("spec/scripts/.DS_Store")).toBe("local");
    expect(yield* fs.readFileString(skill(a, "demo/scripts/.DS_Store"))).toBe("local");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("keeps a complete skill on first conflict, then preserves independent edits", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B"),
      fs = yield* FileSystem.FileSystem;
    yield* pair(a, b);
    yield* net(a, b);
    const put = Effect.fn("SyncTest.version")(function* (
      m: Machine,
      file: string,
      value: string,
      time: number,
    ) {
      yield* putSkill(m, "demo/" + file, value);
      const at = 1_700_000_000 + time * 10;
      yield* fs.utimes(skill(m, "demo/" + file), at, at);
    });
    // The marker is identical. A has a newer script, but B has the newest
    // file in the skill, so A's script and legacy file both need backups.
    yield* put(a, "SKILL.md", "demo", 1);
    yield* put(a, "script", "old release", 3);
    yield* put(a, "legacy", "recover me", 1);
    yield* put(a, ".gitignore", "machine.local\n", 1);
    yield* put(a, "machine.local", "keep private", 1);
    yield* put(b, "SKILL.md", "demo", 1);
    yield* put(b, "script", "current release", 2);
    yield* put(b, "notes", "latest", 4);
    yield* a.handlers[methods.vibebossSyncSetEnabled]({
      enabled: true,
      expectedVersion: a.engine.state().version,
    });
    for (let i = 0; i < 4; i++) yield* net(a, b);
    // A rescan would publish the local file if the losing ignore rules were deleted.
    yield* a.engine.rescan(true);
    yield* net(a, b);
    expect(yield* fs.readFileString(skill(a, "demo/machine.local"))).toBe("keep private");
    expect(yield* fs.exists(skill(b, "demo/machine.local"))).toBe(false);
    for (const n of [a, b]) {
      expect(yield* fs.readFileString(skill(n, "demo/.gitignore"))).toBe("machine.local\n");
      expect(yield* fs.readFileString(skill(n, "demo/script"))).toBe("current release");
      expect(yield* fs.exists(skill(n, "demo/legacy"))).toBe(false);
    }
    const conflicts = (yield* a.history()).entries.filter((e) => e.action === "conflict");
    expect(a.engine.state().lastMerge?.conflicts).toBe(2);
    const record = conflicts.find((e) => e.item?.kind === "skill" && e.item.path === "legacy")!;
    expect(record.restorable).toBe(true);
    const diff = yield* a.handlers[methods.vibebossSyncDiff]({ recordId: record.recordId });
    yield* a.handlers[methods.vibebossSyncRestore]({
      recordId: record.recordId,
      expectedVersion: a.engine.state().version,
      expectedItemVersion: diff.currentVersion,
    });
    yield* putSkill(a, "demo/script", "edited A");
    yield* putSkill(b, "demo/notes", "edited B");
    yield* a.engine.rescan(true);
    yield* b.engine.rescan(true);
    yield* net(a, b);
    expect(yield* fs.readFileString(skill(b, "demo/legacy"))).toBe("recover me");
    expect(yield* fs.readFileString(skill(b, "demo/script"))).toBe("edited A");
    expect(yield* fs.readFileString(skill(a, "demo/notes"))).toBe("edited B");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "blocks a locally oversized skill and a merged skill over 10 MB before the first write",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B"),
        fs = yield* FileSystem.FileSystem;
      yield* pair(a, b);
      yield* net(a, b);
      const mb = 1024 * 1024;
      yield* putSkill(a, "large/SKILL.md", "large");
      yield* putSkill(a, "large/data", new Uint8Array(10 * mb));
      yield* putSkill(a, "merged/SKILL.md", "before A");
      yield* putSkill(a, "merged/a", new Uint8Array(6 * mb));
      yield* putSkill(b, "merged/SKILL.md", "before A");
      yield* putSkill(b, "merged/b", new Uint8Array(5 * mb));
      yield* putSkill(a, "grows/SKILL.md", "small");
      yield* putSkill(a, "grows/.venv/ignored", new Uint8Array(11 * mb));
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      yield* net(a, b);
      yield* net(a, b);
      yield* net(a, b);
      expect(yield* fs.exists(skill(b, "large/SKILL.md"))).toBe(false);
      expect(yield* fs.exists(skill(b, "merged/a"))).toBe(false);
      expect(yield* fs.exists(skill(a, "merged/b"))).toBe(false);
      expect(yield* fs.readFileString(skill(a, "merged/SKILL.md"))).toBe("before A");
      expect(yield* fs.readFileString(skill(b, "merged/SKILL.md"))).toBe("before A");
      const catalog = yield* a.handlers[methods.vibebossSyncCatalog]({
        version: a.engine.state().catalogVersion,
      });
      expect(catalog.skills.find((s) => s.name === "large")).toMatchObject({
        overLimit: true,
        sizeBytes: 10 * mb + 5,
      });
      expect(catalog.skills.find((s) => s.name === "merged")).toMatchObject({
        overLimit: true,
        sizeBytes: 11 * mb + 8,
      });
      expect(yield* fs.readFileString(skill(b, "grows/SKILL.md"))).toBe("small");
      yield* putSkill(a, "grows/SKILL.md", "new");
      yield* putSkill(a, "grows/blob", new Uint8Array(10 * mb));
      yield* a.engine.rescan();
      yield* net(a, b);
      expect(yield* fs.readFileString(skill(b, "grows/SKILL.md"))).toBe("small");
      expect(yield* fs.exists(skill(b, "grows/blob"))).toBe(false);
      expect(yield* fs.readFileString(skill(a, "grows/SKILL.md"))).toBe("new");
      expect(b.engine.state().issues.some((i) => i.reason === "skill_too_large")).toBe(true);
      expect(b.engine.state().phase).toBe("synced");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "observes edits to linked targets, rules, assignments and memories without polling the peer",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B"),
        fs = yield* FileSystem.FileSystem;
      yield* pair(a, b);
      yield* net(a, b);
      const real = a.root + "/actual";
      yield* fs.makeDirectory(real, { recursive: true });
      yield* fs.makeDirectory(skillDir(a), { recursive: true });
      yield* fs.symlink(real, skill(a, "links"));
      yield* fs.symlink(a.root + "/missing", skill(a, "broken"));
      yield* putSkill(b, "broken/SKILL.md", "leave the unused link alone");
      yield* putSkill(a, "links/SKILL.md", "one");
      yield* a.start;
      yield* b.start;
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      yield* b.wait((s) => !!s.lastMerge);
      const times: number[] = [];
      const start = yield* Clock.currentTimeMillis;
      const member = teammate("a", "writer", "one");
      const created = yield* Taste.create(a.db, tasteFields, {
        at: yield* now,
        quote: "private",
        threadId: ThreadId.make("fixture"),
        threadTitle: "private",
      });
      const observe = (value: string | null) =>
        b.handlers[methods.vibebossSyncSubscribe]().pipe(
          Stream.filterEffect(() =>
            Effect.gen(function* () {
              const cfg = yield* b.config,
                entry = yield* Taste.get(b.db, created.id);
              return (
                (cfg.sharedRules || null) === value &&
                (cfg.members[0]?.note ?? null) === value &&
                (entry?.want ?? null) === (value === "one" ? tasteFields.want : value) &&
                (value === null
                  ? !(yield* fs.exists(skill(b, "links/change")))
                  : (yield* fs
                      .readFileString(skill(b, "links/change"))
                      .pipe(Effect.orElseSucceed(() => null))) === value)
              );
            }),
          ),
          Stream.runHead,
          Effect.timeout("8 seconds"),
          Effect.tap(() => Clock.currentTimeMillis.pipe(Effect.map((t) => times.push(t - start)))),
        );
      yield* a.edit({ sharedRules: "one", members: [member] });
      yield* fs.writeFileString(real + "/change", "one");
      yield* observe("one");
      yield* a.edit({ sharedRules: "two", members: [{ ...member, note: "two" }] });
      yield* Taste.change(a.db, {
        id: created.id,
        expectedVersion: created.version,
        fields: { ...tasteFields, want: "two" },
      });
      yield* fs.writeFileString(real + "/change", "two");
      yield* observe("two");
      yield* a.edit({ sharedRules: "", members: [] });
      yield* Taste.change(a.db, {
        id: created.id,
        expectedVersion: (yield* Taste.get(a.db, created.id))!.version,
      });
      yield* fs.remove(real + "/change");
      yield* observe(null);
      yield* Effect.logInfo("Measured sync settings and linked skill", times);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const status = (
  account: VibeBossLineStatus["account"],
  patch: Partial<VibeBossLineStatus> = {},
): VibeBossLineStatus => ({
  account,
  refreshing: false,
  phase: "off",
  enabled: false,
  route: "free",
  ...patch,
});
it.live(
  "reports desktop line choices and resumes after simulated expiry without changing any files while paused",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      const reason = (n: Machine) => n.engine.state().issues.map((i) => i.reason);
      yield* b.line(status("signed-out"));
      expect(reason(b)).toContain("login_required");
      yield* b.line(status("none", { tickets: 1, canStartTrial: true }));
      expect(reason(b)).toContain("subscription_required");
      expect(b.engine.state().devices[0]?.line?.canStartTrial).toBe(true);
      yield* b.line(status("active", { deviceMismatch: true }));
      expect(reason(b)).toContain("device_mismatch");
      yield* b.line(
        status("signed-out", { customConfigured: true, phase: "offline", enabled: true }),
      );
      expect(reason(b)).toContain("switch_to_custom");
      yield* b.line(
        status("signed-out", {
          customConfigured: true,
          route: "custom",
          phase: "process-error",
          enabled: true,
        }),
      );
      expect(reason(b)).toEqual(["custom_tunnel_failed"]);
      yield* a.line(status("signed-out"));
      yield* pair(a, b);
      b.tunnel(true);
      a.routeMock.publicTarget = b.url;
      yield* b.line(status("active", { customConfigured: true, enabled: true, phase: "online" }));
      yield* a.write("current.md", "active");
      yield* net(a, b);
      expect(reason(a)).not.toContain("login_required");
      expect(a.engine.state().limit).toBe(3);
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      yield* net(a, b);
      yield* net(a, b);
      yield* net(a, b);
      yield* check([a, b], "current.md", "active");
      yield* b.line(status("expired", { enabled: true, phase: "subscription-required" }));
      yield* a.write("current.md", "later");
      yield* a.engine.rescan();
      expect(yield* net(a, b).pipe(Effect.flip)).toMatchObject({ reason: "subscription_expired" });
      expect(reason(b)).toContain("subscription_expired");
      expect(yield* b.read("current.md")).toBe("active");
      yield* b.line(status("trial", { enabled: true, phase: "online" }));
      yield* net(a, b);
      yield* check([a, b], "current.md", "later");
      expect(a.engine.state().limit).toBe(3);
      b.tunnel(false);
      yield* b.line(status("signed-out"));
      yield* net(a, b);
      yield* net(a, b);
      expect(a.engine.state().limit).toBeNull();
      expect(reason(b)).not.toContain("login_required");
      expect(reason(a)).not.toContain("login_required");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live(
  "uses a signed custom tunnel without login, and never forwards credentials when that origin starts answering with another key",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B"),
        other = yield* machine("B");
      const custom = status("signed-out", {
        route: "custom",
        customConfigured: true,
        enabled: true,
        phase: "online",
      });
      yield* a.line(status("signed-out"));
      yield* b.line(custom);
      yield* other.line(custom);
      yield* pair(a, b);
      const urls = yield* a.links.get(b.env);
      yield* net(a, b);
      b.tunnel("custom");
      other.tunnel("custom");
      a.routeMock.publicTarget = b.url;
      yield* net(a, b);
      expect(a.routeMock.proofs).toBeGreaterThan(0);
      a.routeMock.failDirect = true;
      yield* a.write("current.md", "custom");
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      yield* net(a, b);
      yield* net(a, b);
      yield* net(a, b);
      yield* check([a, b], "current.md", "custom");
      expect(a.engine.state().links[0]?.route).toBe("custom");
      expect(a.engine.state().issues).toEqual([]);
      expect(a.engine.state().limit).toBeNull();
      const before = a.routeMock.proofs;
      a.routeMock.publicTarget = other.url;
      expect((yield* net(a, b).pipe(Effect.result))._tag).toBe("Failure");
      expect(a.routeMock.proofs).toBeGreaterThan(before);
      expect(other.received()).toBe(0);
      const fresh = yield* a.links.get(b.env);
      expect(fresh._tag === "Some" && fresh.value.urls).toEqual(
        urls._tag === "Some" && urls.value.urls,
      );
      a.routeMock.publicTarget = b.url;
      yield* b.write("current.md", "return");
      yield* b.engine.rescan();
      yield* net(a, b);
      yield* check([a, b], "current.md", "return");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("serves all sync routes through the CLI application with peer authentication", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "sync-serve-" });
    const host = "127.0.0.1";
    const port = yield* (yield* Net.NetService).reserveLoopbackPort(host);
    const origin = `http://${host}:${port}`;
    const entry = yield* path.fromFileUrl(new URL("../bin.ts", import.meta.url));
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const { SystemRoot } = yield* HostProcess.Environment;
    const child = yield* spawner.spawn(
      ChildProcess.make(
        yield* HostProcess.ExecutablePath,
        [
          entry,
          "serve",
          root,
          "--base-dir",
          root,
          "--host",
          host,
          "--port",
          String(port),
          "--no-browser",
          "--dev-url",
          "http://127.0.0.1:5173",
        ],
        {
          cwd: root,
          env: {
            HOME: root,
            USERPROFILE: root,
            // Startup discovery must not launch agent CLIs from the developer's PATH.
            PATH: root,
            SystemRoot,
            TMPDIR: root,
            TEMP: root,
            TMP: root,
            T3CODE_HOME: root,
            CODEX_HOME: path.join(root, ".codex"),
            CLAUDE_CONFIG_DIR: path.join(root, ".claude"),
            DO_NOT_TRACK: "1",
          },
          extendEnv: false,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          forceKillAfter: "5 seconds",
        },
      ),
    );
    // Wait until the CLI announces this listener, without printing its pairing details.
    yield* child.all.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.includes(origin)),
      Stream.runHead,
    );
    // The CLI builds the real HTTP router. A missing runtime fails before authentication.
    const client = yield* HttpClient.HttpClient;
    const statuses = yield* Effect.forEach(Object.values(syncPeer), ({ path }) =>
      client.post(origin + path).pipe(Effect.map((response) => response.status)),
    );
    expect(statuses).toEqual([401, 401, 401]);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, Net.layer, FetchHttpClient.layer)),
  ),
);

it.live(
  "pauses the group when an online peer cannot read its configuration and resumes after recovery",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { a, b, nodes, enable } = yield* trio;
      yield* enable;
      yield* settle(nodes);
      expect(a.engine.state().phase).toBe("synced");
      const config = (yield* Rules.resolvePaths.pipe(Effect.provide(b.ctx))).configPath;
      yield* fs.rename(config, config + ".moved");
      yield* b.engine.rescan();
      yield* net(a, b);
      const state = a.engine.state();
      expect(state.devices.find((d) => d.environmentId === b.env)).toMatchObject({
        included: true,
        online: true,
        phase: "paused",
        issues: expect.arrayContaining([expect.objectContaining({ reason: "read_failed" })]),
      });
      expect(state.phase).toBe("paused");
      yield* fs.rename(config + ".moved", config);
      yield* b.engine.rescan();
      yield* net(a, b);
      expect(a.engine.state().phase).toBe("synced");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "pauses missing skill libraries and configuration files without exporting their absence",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      const fs = yield* FileSystem.FileSystem;
      yield* pair(a, b);
      yield* net(a, b);
      yield* a.edit({ leadRules: "retain", members: [teammate("a", "writer", "retain")] });
      yield* putSkill(a, "kept/SKILL.md", "retain");
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      yield* net(a, b);
      yield* net(a, b);
      yield* net(a, b);
      const config = (yield* Rules.resolvePaths.pipe(Effect.provide(a.ctx))).configPath;
      const dir = skillDir(a);
      yield* fs.rename(dir, dir + "-moved");
      yield* fs.rename(config, config + ".moved");
      yield* a.engine.rescan();
      expect(a.engine.state().issues.some((i) => i.reason === "folder_missing")).toBe(true);
      yield* net(a, b);
      expect(yield* fs.exists(config)).toBe(false);
      expect((yield* b.config).leadRules).toBe("retain");
      expect((yield* b.config).members).toHaveLength(1);
      expect(yield* fs.readFileString(skill(b, "kept/SKILL.md"))).toBe("retain");
      yield* fs.rename(dir + "-moved", dir);
      yield* fs.rename(config + ".moved", config);
      yield* a.edit({ leadRules: "back" });
      yield* putSkill(a, "kept/SKILL.md", "back");
      yield* a.engine.rescan();
      yield* net(a, b);
      expect((yield* b.config).leadRules).toBe("back");
      expect(yield* fs.readFileString(skill(b, "kept/SKILL.md"))).toBe("back");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "skips absent agents and merges a selected skill again after exclusion without replaying its old deletion",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      const fs = yield* FileSystem.FileSystem;
      b.providers.pop();
      yield* pair(a, b);
      yield* net(a, b);
      yield* putSkill(a, "kept/SKILL.md", "codex");
      yield* putSkill(a, "kept/SKILL.md", "claude", "claude");
      yield* putSkill(a, "kept/data.md", "retained");
      yield* a.handlers[methods.vibebossSyncSetEnabled]({
        enabled: true,
        expectedVersion: a.engine.state().version,
      });
      yield* net(a, b);
      yield* net(a, b);
      yield* net(a, b);
      expect(yield* fs.readFileString(skill(b, "kept/SKILL.md"))).toBe("codex");
      expect(yield* fs.exists(skill(b, "kept/SKILL.md", "claude"))).toBe(false);
      const select = (excludedSkillIds: string[]) =>
        a.handlers[methods.vibebossSyncSetContent]({
          expectedVersion: a.engine.state().version,
          selection: { ...a.engine.state().selection, excludedSkillIds },
        });
      const saved = (yield* a.engine.offer(b.env)).entries.find(
        (e) => e.item.kind === "skill" && e.item.path === "data.md",
      )!;
      yield* select(["codex:kept"]);
      yield* net(a, b);
      yield* fs.remove(skill(a, "kept/data.md"));
      yield* a.engine.rescan();
      yield* net(a, b);
      expect(yield* fs.readFileString(skill(b, "kept/data.md"))).toBe("retained");
      yield* select([]);
      yield* net(a, b);
      yield* net(a, b);
      yield* net(a, b);
      expect(yield* fs.readFileString(skill(a, "kept/data.md"))).toBe("retained");
      const newer = (yield* a.engine.offer(b.env)).entries.find(
        (e) => e.item.kind === "skill" && e.item.path === "data.md",
      )!;
      expect(newer.scopeJoinId).not.toBe(saved.scopeJoinId);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const enabled = (node: Machine, enabled: boolean) =>
  node.handlers[methods.vibebossSyncSetEnabled]({
    enabled,
    expectedVersion: node.engine.state().version,
  });
const join = Effect.fn("SyncTest.join")(function* (a: Machine, b: Machine) {
  yield* pair(a, b);
  yield* net(a, b);
  yield* enabled(a, true);
  yield* net(a, b);
  yield* net(a, b);
  yield* net(a, b);
});

it.live("removes all aliases of a deleted skill but keeps independent copies intact", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const a = yield* machine("A"),
      b = yield* machine("B");
    const second = skillDir(b) + "-1";
    yield* fs.makeDirectory(second, { recursive: true });
    yield* fs.makeDirectory(skillDir(b));
    for (const name of ["aliases", "copy"]) {
      yield* putSkill(b, name + "/SKILL.md", name, "claude");
      yield* putSkill(b, name + "/tool", "keep", "claude");
      yield* fs.symlink(skill(b, name, "claude"), skill(b, name));
    }
    yield* fs.symlink(skill(b, "aliases", "claude"), second + "/aliases");
    yield* fs.makeDirectory(second + "/copy");
    yield* fs.writeFileString(second + "/copy/SKILL.md", "independent");
    yield* putSkill(b, "dupe/SKILL.md", "first");
    yield* fs.makeDirectory(second + "/dupe");
    yield* fs.writeFileString(second + "/dupe/SKILL.md", "second");
    yield* fs.makeDirectory(second + "/plain");
    yield* putSkill(b, "plain/SKILL.md", "plain");
    yield* putSkill(b, "plain/tool", "remove");
    yield* join(a, b);
    yield* fs.remove(skill(a, "plain/tool"));
    yield* a.engine.rescan();
    yield* net(a, b);
    expect(yield* fs.readDirectory(skill(b, "plain"))).toEqual(["SKILL.md"]);
    for (const name of ["aliases", "copy", "dupe", "plain"])
      yield* fs.remove(skill(a, name), { recursive: true });
    for (let i = 0; i < 3; i++) {
      yield* a.engine.rescan(true);
      yield* b.engine.rescan(true);
      yield* net(a, b);
    }
    expect(yield* fs.exists(skill(b, "plain/SKILL.md"))).toBe(false);
    expect(yield* fs.exists(skill(b, "aliases"))).toBe(false);
    expect.soft(yield* fs.exists(second + "/aliases")).toBe(false);
    expect.soft(yield* fs.exists(skill(a, "aliases/SKILL.md"))).toBe(false);
    expect.soft(yield* fs.exists(skill(b, "copy"))).toBe(true);
    expect
      .soft(b.engine.state().issues.concat(a.engine.state().issues))
      .toContainEqual(expect.objectContaining({ skillId: "codex:copy" }));
    expect(yield* fs.readFileString(second + "/copy/SKILL.md")).toBe("independent");
    expect(yield* fs.readFileString(skill(b, "dupe/SKILL.md"))).toBe("first");
    expect(yield* fs.readFileString(second + "/dupe/SKILL.md")).toBe("second");
    expect(a.engine.state().issues).toContainEqual(
      expect.objectContaining({ skillId: "codex:dupe", environmentId: b.env }),
    );
    for (const name of ["aliases", "copy"]) {
      expect(yield* fs.readFileString(skill(b, name + "/SKILL.md", "claude"))).toBe(name);
      expect(yield* fs.readFileString(skill(b, name + "/tool", "claude"))).toBe("keep");
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("protects the original skill until the other agent's link is removed", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const a = yield* machine("A"),
      b = yield* machine("B");
    for (const n of [a, b])
      n.providers.push({ ...n.providers[0]!, driver: ProviderDriverKind.make("antigravity") });
    yield* putSkill(b, "demo/SKILL.md", "demo");
    yield* putSkill(b, "demo/tool", "keep");
    yield* fs.makeDirectory(skillDir(b, "agy"), { recursive: true });
    yield* fs.symlink(skill(b, "demo"), skill(b, "demo", "agy"));
    yield* join(a, b);
    yield* fs.remove(skill(a, "demo"), { recursive: true });
    yield* a.engine.rescan();
    yield* net(a, b);
    for (const n of [a, b])
      expect(yield* fs.readFileString(skill(n, "demo/tool", "agy"))).toBe("keep");
    yield* fs.remove(skill(a, "demo", "agy"), { recursive: true });
    yield* a.engine.rescan();
    yield* net(a, b);
    expect(yield* fs.exists(skill(b, "demo", "agy"))).toBe(false);
    expect(yield* fs.readDirectory(skill(b, "demo"))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("retains the whole skill when a newer marker beats an offline deletion", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const a = yield* machine("A"),
      b = yield* machine("B");
    yield* putSkill(a, "demo/SKILL.md", "old");
    yield* putSkill(a, "demo/tool", "keep");
    yield* join(a, b);
    yield* fs.remove(skill(b, "demo"), { recursive: true });
    yield* b.engine.rescan();
    yield* putSkill(a, "demo/SKILL.md", "new");
    const later = Date.parse(yield* now) / 1000 + 1;
    yield* fs.utimes(skill(a, "demo/SKILL.md"), later, later);
    yield* a.engine.rescan(true);
    yield* net(a, b);
    yield* net(a, b);
    for (const n of [a, b]) {
      expect(yield* fs.readFileString(skill(n, "demo/SKILL.md"))).toBe("new");
      expect(yield* fs.readFileString(skill(n, "demo/tool"))).toBe("keep");
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "keeps unconfigured removals local through restart, rename, rejoin and removal by the owner",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const scope = yield* Scope.make();
      const a = yield* machine("A", { home, port: 0 }).pipe(
        Effect.provideService(Scope.Scope, scope),
      );
      const b = yield* machine("B");
      const writer = teammate("b", "writer", "original");
      const helper = teammate("h", "helper", "help");
      yield* b.edit({ members: [writer, helper] });
      yield* join(b, a);
      const originalId = (yield* a.config).members.find((m) => m.name === "writer")!.id;
      yield* a.edit({ members: [] });
      yield* a.engine.rescan();
      yield* net(b, a);
      expect((yield* b.config).members).toEqual([writer, helper]);
      yield* Scope.close(scope, Exit.void);
      const resumed = yield* machine("A", { home, port: a.port });
      yield* net(b, resumed);
      const editor = { ...writer, name: "editor", note: "updated" };
      yield* b.edit({ members: [editor] });
      yield* b.engine.rescan();
      yield* net(b, resumed);
      expect((yield* resumed.config).members).toEqual([]);
      yield* enabled(b, false);
      yield* net(b, resumed);
      yield* enabled(b, true);
      yield* net(b, resumed);
      yield* net(b, resumed);
      expect((yield* resumed.config).members).toEqual([]);
      expect((yield* b.config).members).toEqual([editor]);
      const added = { ...teammate("new", "editor", ""), id: originalId };
      const saved = yield* Personal.saveUserConfig(
        {
          patch: { members: [teammate("new", "editor", "")] },
          expectedVersion: Versions.configVersion(yield* resumed.config),
        },
        resumed.providers,
      ).pipe(Effect.provide(resumed.ctx));
      expect(saved.state.config.members).toEqual([{ ...added, note: "updated" }]);
      yield* resumed.engine.rescan();
      yield* net(b, resumed);
      expect((yield* resumed.config).members).toEqual([{ ...added, note: "updated" }]);
      expect((yield* b.config).members).toEqual([editor]);
      yield* resumed.edit({ members: [added] });
      yield* resumed.engine.rescan();
      yield* net(b, resumed);
      expect((yield* b.config).members).toEqual([{ ...editor, note: "" }]);
      yield* b.edit({ members: [{ ...editor, note: "" }, helper] });
      yield* b.engine.rescan();
      yield* net(b, resumed);
      expect((yield* resumed.config).members.map((m) => m.name)).toEqual(["editor", "helper"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "distinguishes immediate replacement, default model and offline removal of a hidden member",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      const writer = teammate("b", "writer", "original");
      const helper = teammate("h", "helper", "help");
      const owner = teammate("o", "owner", "lead");
      yield* b.edit({ members: [writer, helper, owner] });
      yield* join(a, b);
      const members = (yield* a.config).members;
      yield* a.edit({
        members: members.map((m) =>
          m.name === "helper"
            ? { ...m, providerInstanceId: "codex" }
            : m.name === "owner"
              ? teammate(m.id, m.name, m.note)
              : m,
        ),
      });
      const newWriter = teammate("new", "writer", "");
      yield* a.edit({ members: [newWriter] });
      const restored = (yield* a.config).members[0]!;
      expect(restored.id).toBe(members.find((m) => m.name === "writer")!.id);
      expect(restored.note).toBe("original");
      yield* a.engine.rescan();
      yield* net(a, b);
      expect((yield* b.config).members).toEqual([writer]);
      yield* a.edit({ members: [{ ...restored, providerInstanceId: "", model: "" }] });
      yield* a.edit({ members: [] });
      const dir = (yield* Rules.resolvePaths.pipe(Effect.provide(a.ctx))).dir;
      yield* (yield* FileSystem.FileSystem).remove(dir + "/lead-history", { recursive: true });
      yield* a.engine.rescan();
      yield* net(a, b);
      expect((yield* b.config).members).toEqual([writer]);
      yield* enabled(a, false);
      yield* net(a, b);
      yield* b.edit({ members: [] });
      yield* enabled(a, true);
      yield* net(a, b);
      yield* net(a, b);
      for (const n of [a, b]) expect((yield* n.config).members).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.each(["enabled", "disabled", "deselected"])(
  "reuses an unconfigured member removed in an earlier save while members are %s",
  (mode) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const a = yield* machine("A"),
        b = yield* machine("B");
      const unsynced = { ...teammate("old", "local", "unsynced"), providerInstanceId: "" };
      yield* a.edit({ members: [unsynced] });
      yield* a.edit({ members: [teammate("local", "local", "")] });
      expect((yield* a.config).members).toEqual([teammate("local", "local", "")]);
      yield* a.edit({ members: [] });
      const writer = teammate("b", "writer", "original");
      const helper = teammate("h", "helper", "help");
      yield* b.edit({ members: [writer, helper] });
      yield* join(a, b);
      const select = (on: boolean) =>
        mode === "disabled"
          ? enabled(a, on)
          : a.handlers[methods.vibebossSyncSetContent]({
              selection: { ...a.engine.state().selection, members: on },
              expectedVersion: a.engine.state().version,
            });
      if (mode !== "enabled") yield* select(false);
      yield* net(a, b);
      yield* a.edit({ members: [] });
      const rows = yield* a.db<{ digest: string }>`
        SELECT digest FROM vibeboss_sync_items WHERE json_extract(entry,'$.item.kind')='member'`;
      const stored = (yield* Rules.resolvePaths.pipe(Effect.provide(a.ctx))).dir + "/sync/";
      for (const { digest } of rows) yield* fs.rename(stored + digest, stored + digest + "-held");
      const reviewer = teammate("r", "reviewer", "");
      yield* a.edit({ members: [reviewer] });
      expect((yield* a.config).members).toEqual([reviewer]);
      for (const { digest } of rows) yield* fs.rename(stored + digest + "-held", stored + digest);
      yield* a.edit({
        members: [teammate("w", "writer", ""), teammate("n", "helper", "changed")],
      });
      if (mode !== "enabled") yield* select(true);
      yield* a.engine.rescan();
      yield* net(a, b);
      yield* net(a, b);
      expect((yield* b.config).members).toEqual([writer, { ...helper, note: "changed" }]);
      expect((yield* a.config).members).toMatchObject([
        { name: "writer", note: "original", providerInstanceId: "codex" },
        { name: "helper", note: "changed", providerInstanceId: "codex" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.each(["rules", "sync", "new"])(
  "restores a hidden member or reuses its former name: %s",
  (mode) =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      const writer = teammate("b", "writer", "original");
      const editor = { ...writer, name: "editor", note: "updated" };
      yield* b.edit({ members: [writer] });
      yield* join(a, b);
      yield* a.edit({ members: [] });
      yield* a.engine.rescan();
      yield* b.edit({ members: [editor] });
      yield* b.engine.rescan();
      yield* net(a, b);
      if (mode === "rules") {
        const dir = (yield* Rules.resolvePaths.pipe(Effect.provide(a.ctx))).dir;
        const history = yield* Versions.history(dir, yield* a.config).pipe(Effect.provide(a.ctx));
        yield* Guide.restore(
          { expectedVersion: history.version, versionId: history.versions[0]!.id },
          a.providers,
        ).pipe(Effect.provide(a.ctx));
      } else if (mode === "sync") {
        const { recordId } = (yield* a.history()).entries.find(
          (e) => e.item?.kind === "member" && e.action === "updated",
        )!;
        const diff = yield* a.handlers[methods.vibebossSyncDiff]({ recordId });
        expect(diff.current.content.kind).toBe("deleted");
        yield* a.handlers[methods.vibebossSyncRestore]({
          recordId,
          expectedItemVersion: diff.currentVersion,
          expectedVersion: a.engine.state().version,
        });
      } else yield* a.edit({ members: [teammate("fresh", "writer", "distinct")] });
      yield* a.engine.rescan();
      yield* net(a, b);
      if (mode === "new") {
        expect((yield* b.config).members).toMatchObject([
          editor,
          { name: "writer", note: "distinct" },
        ]);
        return;
      }
      expect((yield* a.config).members).toMatchObject([{ name: "writer", note: "original" }]);
      expect((yield* b.config).members).toEqual([writer]);
      yield* b.edit({ members: [editor] });
      yield* b.engine.rescan();
      yield* net(a, b);
      expect((yield* a.config).members).toMatchObject([{ name: "editor", note: "updated" }]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.each(["pull", "push", "edited", "chain", "missing"])(
  "reconciles a superseded pitfall on rejoin: %s",
  (mode) =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      const [caller, peer] = mode === "push" ? [b, a] : [a, b];
      const source = {
        quote: "private",
        threadId: ThreadId.make("fixture"),
        threadTitle: "fixture",
        at: yield* now,
      };
      const old = yield* Taste.create(a.db, tasteFields, source);
      yield* join(caller, peer);
      yield* enabled(caller, false);
      yield* net(caller, peer);
      if (mode === "chain")
        yield* Taste.change(a.db, {
          id: old.id,
          expectedVersion: old.version,
          fields: { ...tasteFields, title: "earlier" },
        });
      const replace = Effect.fnUntraced(function* (id: string, title: string) {
        const change = yield* Changes.prepareChange(
          undefined,
          {
            kind: "supersede",
            id,
            expectedVersion: (yield* Taste.get(a.db, id))!.version,
            fields: { ...tasteFields, title },
            source,
          },
          title,
        ).pipe(Effect.provide(a.ctx));
        yield* Changes.commit(change.patch).pipe(Effect.provide(a.ctx));
        return (yield* Taste.get(a.db, id))!.supersededBy!;
      });
      const chain = mode === "chain" || mode === "missing";
      const first = yield* replace(old.id, chain ? "middle" : "replacement");
      if (chain) {
        const last = yield* replace(first, "replacement");
        if (mode === "missing")
          yield* Taste.change(a.db, {
            id: last,
            expectedVersion: (yield* Taste.get(a.db, last))!.version,
          });
      }
      if (mode === "edited")
        yield* Taste.change(b.db, {
          id: old.id,
          expectedVersion: (yield* Taste.get(b.db, old.id))!.version,
          fields: { ...tasteFields, title: "edited" },
        });
      yield* b.write("current.md", "notes");
      yield* putSkill(b, "demo/SKILL.md", "demo");
      yield* enabled(caller, true);
      yield* net(caller, peer);
      expect(yield* a.read("current.md")).toBe("notes");
      const fs = yield* FileSystem.FileSystem;
      expect(yield* fs.readFileString(skill(a, "demo/SKILL.md"))).toBe("demo");
      yield* net(caller, peer);
      if (mode !== "edited" && mode !== "missing") {
        expect(yield* Taste.get(b.db, old.id)).toBeNull();
        expect((yield* Taste.get(a.db, old.id))?.supersededBy).toBeTruthy();
        const { recordId } = (yield* b.history()).entries.find(
          (e) => e.action === "deleted" && e.item?.kind === "pitfall",
        )!;
        const diff = yield* b.handlers[methods.vibebossSyncDiff]({ recordId });
        if (mode === "push") {
          yield* enabled(caller, false);
          yield* net(caller, peer);
        }
        yield* b.handlers[methods.vibebossSyncRestore]({
          recordId,
          expectedItemVersion: diff.currentVersion,
          expectedVersion: b.engine.state().version,
        });
        if (mode === "push") yield* enabled(caller, true);
      }
      yield* net(caller, peer);
      yield* a.engine.rescan();
      yield* net(caller, peer);
      for (const n of [a, b]) {
        const entries = (yield* Taste.entries(n.db)).filter((e) => !e.supersededBy);
        expect(entries.map((e) => e.title).toSorted()).toEqual([
          mode === "edited" ? "edited" : "Review",
          ...(mode === "missing" ? [] : ["replacement"]),
        ]);
        expect(entries.find((e) => e.id === old.id)?.sources).toHaveLength(n === a ? 1 : 0);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.each(["pull", "push"])(
  "reports a failed rule without skipping sibling rules, projects or skills: %s",
  (mode) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let blocked = true;
      const a = yield* machine("A"),
        b = yield* machine("B", undefined, {
          ...fs,
          rename: (src, dst) =>
            blocked && dst.endsWith("config.json")
              ? fs
                  .readFileString(src)
                  .pipe(
                    Effect.flatMap((body) =>
                      fs.rename(src, body.includes("important") ? dst + "/blocked" : dst),
                    ),
                  )
              : fs.rename(src, dst),
        });
      yield* a.edit({ perAgent: { codex: "important", claude: "other" } });
      yield* a.write("current.md", "notes");
      yield* putSkill(a, "demo/SKILL.md", "demo");
      const [caller, peer] = mode === "push" ? [a, b] : [b, a];
      yield* pair(caller, peer);
      yield* net(caller, peer);
      yield* enabled(caller, true);
      yield* net(caller, peer);
      expect(yield* b.read("current.md")).toBe("notes");
      expect(yield* fs.readFileString(skill(b, "demo/SKILL.md"))).toBe("demo");
      expect.soft(caller.engine.state().issues).toContainEqual({
        reason: "write_failed",
        environmentId: b.env,
      });
      expect((yield* b.config).perAgent).toEqual({ claude: "other" });
      expect(caller.engine.state().lastMerge).toBeNull();
      blocked = false;
      let first = true;
      yield* caller.engine.connectionSignals.pipe(
        Stream.filter((signal) => typeof signal === "string"),
        Stream.take(2),
        Stream.runForEach(() => {
          if (!first) return net(caller, peer);
          first = false;
          return caller.engine.refreshAll;
        }),
        Effect.timeout("3 seconds"),
      );
      yield* net(caller, peer);
      expect((yield* b.config).perAgent).toEqual({ codex: "important", claude: "other" });
      expect(caller.engine.state().issues).toEqual([]);
      expect(caller.engine.state().phase).toBe("synced");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live.each(["upload", "download", "stop"])(
  "interrupts a stalled transfer after a session change: %s",
  (mode) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const a = yield* machine("A"),
        b = yield* machine("B");
      const source = mode === "download" ? b : a;
      yield* b.edit({ members: [teammate("b", "writer", "local")] });
      yield* putSkill(source, "demo/SKILL.md", "demo");
      yield* join(a, b);
      yield* a.edit({ members: [] });
      yield* a.engine.rescan();
      yield* net(a, b);
      const size = 1024 * 1024;
      yield* putSkill(source, "demo/large.bin", new Uint8Array(size));
      yield* source.engine.rescan();
      const started = Promise.withResolvers<AbortSignal>();
      const aborted = Promise.withResolvers<void>();
      a.routeMock.hold = (signal) => {
        a.routeMock.hold = undefined;
        signal.addEventListener("abort", () => aborted.resolve(), { once: true });
        started.resolve(signal);
        return aborted.promise;
      };
      let disconnects = 0;
      const monitored = yield* makeTransport({
        ...a.engine,
        disconnect: (id, issue) => {
          disconnects++;
          return a.engine.disconnect(id, issue);
        },
      }).pipe(Effect.provide(a.ctx));
      yield* monitored.connect(b.env).pipe(Effect.forkScoped);
      const signal = yield* Effect.promise(() => started.promise);
      yield* a.write("tasks/other.md", "next");
      yield* a.engine.rescan();
      expect(signal.aborted).toBe(false);
      const include = (included: boolean) =>
        a.handlers[methods.vibebossSyncSetMember]({
          environmentId: b.env,
          included,
          expectedVersion: a.engine.state().version,
        });
      yield* include(false);
      if (mode !== "stop") yield* include(true);
      yield* Effect.promise(() => aborted.promise);
      if (mode === "stop") {
        yield* b.wait((s) => s.phase === "disconnected");
        return;
      }
      yield* a.wait((s) => s.phase === "synced");
      expect(Number((yield* fs.stat(skill(source === a ? b : a, "demo/large.bin"))).size)).toBe(
        size,
      );
      expect(yield* b.read("tasks/other.md")).toBe("next");
      expect(disconnects).toBe(0);
      expect((yield* a.config).members).toEqual([]);
      expect((yield* b.config).members).toHaveLength(1);
    }).pipe(Effect.timeout("10 seconds"), Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("commits the received file and version together when interrupted after rename", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const renamed = Promise.withResolvers<void>(),
      finish = Promise.withResolvers<void>();
    const a = yield* machine("A", undefined, {
      ...fs,
      rename: (src, dst) =>
        fs.rename(src, dst).pipe(
          Effect.andThen(() => {
            if (!dst.endsWith("/demo/SKILL.md")) return Effect.void;
            renamed.resolve();
            return Effect.promise(() => finish.promise);
          }),
        ),
    });
    const b = yield* machine("B");
    yield* join(a, b);
    yield* putSkill(b, "demo/SKILL.md", "demo");
    yield* b.engine.rescan();
    const exchange = yield* net(a, b).pipe(Effect.forkScoped);
    yield* Effect.promise(() => renamed.promise);
    yield* Fiber.interrupt(exchange).pipe(Effect.forkScoped({ startImmediately: true }));
    finish.resolve();
    yield* Fiber.await(exchange);
    yield* a.engine.rescan(true);
    yield* net(a, b);
    expect(yield* fs.readFileString(skill(a, "demo/SKILL.md"))).toBe("demo");
    expect((yield* a.history()).entries.filter((e) => e.item?.kind === "skill")).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("delivers a stop between small uploads over a one-way connection", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B");
    yield* join(a, b);
    yield* a.write("tasks/one.md", "one");
    yield* a.write("tasks/two.md", "two");
    yield* a.engine.rescan();
    let remaining = 2;
    const transport = yield* makeTransport({
      ...a.engine,
      transfer: (request, session) =>
        Effect.gen(function* () {
          if (--remaining === 0) yield* enabled(a, false);
          return yield* a.engine.transfer(request, session);
        }),
    }).pipe(Effect.provide(a.ctx));
    yield* (yield* transport.open(b.env)).exchange;
    expect(b.engine.state().phase).toBe("off");
    expect(
      [yield* b.read("tasks/one.md"), yield* b.read("tasks/two.md")].filter(Boolean),
    ).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("propagates market updates, removal and undo even with leftover machine caches", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B"),
      fs = yield* FileSystem.FileSystem;
    yield* pair(a, b);
    yield* net(a, b);
    const left = yield* MarketFiles.make.pipe(Effect.provide(a.ctx));
    const right = yield* MarketFiles.make.pipe(Effect.provide(b.ctx));
    const folder = "market-example";
    const pkg = (revision: string) => ({
      folder,
      sha256: revision.repeat(64),
      files: new Map([
        ["SKILL.md", Buffer.from(revision)],
        ["ref/data", Buffer.from("example")],
      ]),
    });
    const update = Effect.fn("SyncTest.marketInstall")(function* (
      client: typeof left,
      revision: string,
    ) {
      const plan = yield* client.plan("codex", folder, pkg(revision), yield* now);
      expect(plan).not.toBeNull();
      yield* plan!.apply;
    });
    const sync = Effect.gen(function* () {
      yield* a.engine.refreshAll;
      yield* b.engine.refreshAll;
      yield* net(a, b);
      yield* net(a, b);
    });
    yield* a.handlers[methods.vibebossSyncSetEnabled]({
      enabled: true,
      expectedVersion: a.engine.state().version,
    });
    yield* update(left, "a");
    yield* sync;
    expect((yield* right.locate("codex", folder, pkg("a"))).state).toBe("installed");
    yield* update(left, "b");
    yield* sync;
    expect(yield* fs.readFileString(skill(b, folder + "/SKILL.md"))).toBe("b");
    yield* putSkill(b, folder + "/__pycache__/cached.pyc", "cache");
    const at = yield* now;
    yield* left.remove("codex", folder, pkg("b"), at);
    yield* sync;
    expect((yield* right.locate("codex", folder, pkg("b"))).state).toBe("missing");
    yield* left.undo("codex", folder, pkg("b"), at);
    yield* sync;
    expect((yield* right.locate("codex", folder, pkg("b"))).state).toBe("installed");
    yield* left.remove("codex", folder, pkg("b"), yield* now);
    yield* sync;
    yield* update(right, "b");
    yield* sync;
    expect((yield* left.locate("codex", folder, pkg("b"))).state).toBe("installed");
    expect(yield* fs.readFileString(skill(b, folder + "/__pycache__/cached.pyc"))).toBe("cache");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
