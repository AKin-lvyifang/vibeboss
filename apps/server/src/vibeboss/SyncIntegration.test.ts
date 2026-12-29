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
import { ProjectId, CommandId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { type SyncState, syncPeer, SYNC_METHODS as methods } from "@t3tools/contracts/vibebossSync";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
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
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const descriptor = descriptorOf(label, label, { linkFileSync: true });
  let advertised = descriptor;
  let received = 0;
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
  const ctx = yield* Layer.build(layers);
  const projects = Context.get(ctx, Projects.ProjectService);
  const projectId = ProjectId.make("project" + label);
  if (!restart?.port)
    yield* projects.create({
      commandId: CommandId.make("create" + label),
      projectId,
      title: label,
      workspaceRoot: root,
    });
  const engine = yield* makeEngine(descriptor, projects).pipe(Effect.provide(ctx));
  const transport = yield* makeTransport(engine).pipe(Effect.provide(ctx));
  const socket = yield* Layer.build(
    NodeHttpServer.layer(NodeHttp.createServer, {
      host: "127.0.0.1",
      port: restart?.port ?? 0,
    }).pipe(Layer.fresh),
  );
  const address = Context.get(socket, HttpServer.HttpServer).address;
  if (address._tag === "UnixPathAddress") return yield* Effect.die("Missing TCP address");
  yield* HttpRouter.serve(routes.pipe(Layer.provide(observe)), {
    disableListenLog: true,
    disableLogger: true,
  }).pipe(
    Layer.provide(Layer.succeed(Sync.Runtime, engine)),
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
    port: address.port,
    advertise: (d: typeof descriptor) => {
      advertised = d;
    },
    received: () => received,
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
      yield* Scope.close(scope, Exit.void);
      yield* a.write("current.md", "edited while offline");
      yield* fs.remove(a.file("tasks/deleted.md"));
      yield* a.engine.rescan();
      yield* a.start;
      yield* a.wait((s) => s.devices.some((d) => d.environmentId === b.env && !d.online));
      const resumed = yield* machine("B", { home, port: b.port });
      yield* resumed.start;
      yield* waitForFile(resumed, "current.md", "edited while offline");
      yield* waitForFile(resumed, "tasks/deleted.md", null);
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
