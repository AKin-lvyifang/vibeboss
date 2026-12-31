// oxlint-disable-next-line effecttsgo/node-builtin-import -- two independent loopback listeners.
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import { importedMessageEvents } from "../../orchestration-v2/importedHistory.ts";
import { threadId } from "./Identity.ts";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Auth from "../../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../../auth/http.ts";
import * as McpOAuth from "../../auth/McpOAuth.ts";
import * as McpOAuthHttp from "../../auth/mcpOAuthHttp.ts";
import * as ServerHttp from "../../http.ts";
import * as Environment from "../../environment/ServerEnvironment.ts";
import * as Links from "../../peer/PeerLinks.ts";
import { descriptorOf } from "../../peer/PeerLinks.testkit.ts";
import * as PeerHttp from "../PeerHttpClient.ts";
import * as Peer from "./Peer.ts";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SUPER_AGENT_METHODS as M } from "@t3tools/contracts/vibebossSuperAgent";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import {
  makeMcpTestBaseLayer,
  makeScriptedProviderAdapter,
} from "../../../testkit/McpToolkitSupport.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Cards from "../taskCards/TaskCards.ts";
import * as Host from "./Host.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = makeScriptedProviderAdapter({
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  model: "mini",
  cwd: ".",
  capabilities: CodexProviderCapabilities,
  turns: [],
});
import * as Adapters from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as Config from "../../config.ts";
class Api extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.mcpOAuth) {}
const routes = Layer.merge(
  Peer.http,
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
const machine = Effect.fn("Hosts.machine")(function* (label: string, capable = true) {
  const descriptor = descriptorOf(label, label, capable ? { linkSuperAgentV1: true } : {});
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "vb-host-" + label });
  const net = { online: true, requests: 0, available: true };
  const wrap: typeof PeerHttp.WrapFetch.Service = (next) => (input, init) => {
    if (!net.online) return Promise.reject(new TypeError("disconnected"));
    if ((input instanceof Request ? input.url : String(input)).endsWith("/super-agent"))
      net.requests++;
    return next(input, init);
  };
  const ctx = yield* Layer.build(
    Layer.merge(Auth.layer, PeerHttp.layer).pipe(
      Layer.provideMerge(Environment.layerIdentity),
      Layer.provideMerge(
        makeMcpTestBaseLayer({
          name: label,
          baseDir: dir,
          prefix: "vb-super-host-" + label,
          databaseLayer: Sqlite.layerFromPath(dir + "/db.sqlite").pipe(
            Layer.provide(NodeServices.layer),
          ),
          environmentDescriptor: descriptor,
          adapterRegistry: Adapters.layerFromAdapters([adapter]),
          providerRegistry: Layer.succeed(ProviderRegistry, {
            getProviders: Effect.sync(() =>
              net.available
                ? [
                    {
                      driver: "codex",
                      instanceId,
                      enabled: true,
                      installed: true,
                      models: [{ slug: "mini" }],
                    },
                  ]
                : [],
            ),
          } as unknown as ProviderRegistry["Service"]),
        }),
      ),
      Layer.provideMerge(Layer.succeed(Links.LoopbackHost, (h) => h === "localhost")),
      Layer.provideMerge(Layer.succeed(PeerHttp.WrapFetch, wrap)),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.fresh,
    ),
  );
  const start = Effect.gen(function* () {
    yield* ensureVibeBossSchema();
    const cards = yield* Cards.make();
    const host = yield* Host.make(cards);
    const peer = yield* Peer.start(host);
    return {
      cards,
      host,
      peer,
      state: cards.agent.state,
      open: cards.agent.handlers[M.vibebossSuperAgentOpen],
    };
  }).pipe(Effect.provide(ctx));
  const service = yield* start;
  const socket = yield* Layer.build(
    NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }).pipe(Layer.fresh),
  );
  const address = Context.get(socket, HttpServer.HttpServer).address;
  if (address._tag === "UnixPathAddress") return yield* Effect.die("Missing TCP address");
  yield* HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
    Layer.provide(Layer.succeedContext(ctx)),
    Layer.provide(Layer.succeedContext(socket)),
    Layer.fresh,
    Layer.build,
  );
  return {
    ...service,
    ctx,
    start,
    net,
    id: descriptor.environmentId,
    dir: Context.get(ctx, Config.ServerConfig).stateDir,
    url: "http://127.0.0.1:" + address.port,
    links: Context.get(ctx, Links.PeerLinks),
    auth: Context.get(ctx, Auth.EnvironmentAuth),
  };
});
type Machine = Effect.Success<ReturnType<typeof machine>>;
const history = Effect.fn("Hosts.history")(function* (
  machine: Machine,
  count: number,
  clear = false,
) {
  const index = (yield* machine.host.projections.getNextTurnItemOrdinal(threadId)) - 1;
  const events = Array.from({ length: count }, (_, i) =>
    importedMessageEvents({
      prefix: "test",
      threadId,
      index: index + i,
      message: {
        role: i % 2 === 0 ? "user" : "assistant",
        text: "message " + (index + i),
        createdAt: "2026-12-01T10:00:00.000Z",
      },
    }),
  ).flat();
  yield* Context.get(machine.ctx, EventSinkV2).write({
    events: events.map((event) =>
      clear && event.type === "turn-item.updated" && event.payload.type === "user_message"
        ? { ...event, payload: { ...event.payload, freshContext: true } }
        : event,
    ),
  });
});
const pair = Effect.fn("Hosts.link")(function* (a: Machine, b: Machine) {
  const pairing = yield* b.auth.issuePairingCredential();
  yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "full-access" });
});
it.live(
  "exchanges only the current host copy, keeps it private, and ignores stale deliveries",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      expect(a.dir).not.toEqual(b.dir);
      yield* a.open();
      yield* history(a, 24);
      yield* pair(a, b);
      yield* pair(b, a);
      yield* b.peer.exchange(a.id);
      const old = yield* b.peer.copy(a.id);
      expect(old?.snapshot?.host.environmentId).toBe(a.id);
      expect(old?.snapshot?.recent).toHaveLength(20);
      expect(old?.snapshot?.recent[0]?.text).toBe("message 4");
      expect(a.net.requests + b.net.requests).toBeGreaterThan(0);
      expect((yield* b.state).threadId).toBeNull();
      expect(yield* Effect.flip(b.host.profile.get)).toMatchObject({ code: "not_host" });
      yield* a.cards.agent.handlers[M.vibebossSuperAgentConfigure]({ robot: "nightcap" });
      yield* history(a, 1, true);
      yield* a.peer.exchange(b.id);
      expect((yield* b.peer.copy(a.id))?.snapshot?.recent.map((m) => m.text)).toEqual([
        "message 24",
      ]);
      yield* b.peer.accept(old!);
      expect((yield* b.peer.copy(a.id))?.snapshot?.robot).toBe("nightcap");
      expect(yield* b.state).not.toHaveProperty("snapshot");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("8 and 9: runs alone and never posts to a peer without linkSuperAgentV1", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B", false);
    expect((yield* a.open()).host?.environmentId).toBe(a.id);
    yield* pair(a, b);
    yield* a.peer.refresh;
    yield* a.peer.refresh;
    expect(a.net.requests).toBe(0);
    expect((yield* a.open()).host?.epoch).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
