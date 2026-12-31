// oxlint-disable-next-line effecttsgo/node-builtin-import -- two independent loopback listeners.
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import { importedMessageEvents } from "../../orchestration-v2/importedHistory.ts";
import { threadId } from "./Identity.ts";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import { MessageId, RunId, CommandId } from "@t3tools/contracts/baseSchemas";
import { dispatchErrorCode } from "../../orchestration-v2/UserFacingErrors.ts";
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

import * as Adapters from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as Config from "../../config.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as Runtime from "./Runtime.ts";
import { dispatchCommand } from "../../orchestration-v2/ThreadMessageIntake.ts";
import { userFacingDispatchErrorMessage } from "../../orchestration-v2/UserFacingErrors.ts";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import * as DateTime from "effect/DateTime";
import { EventId, TurnItemId } from "@t3tools/contracts/baseSchemas";
const instanceId = ProviderInstanceId.make("codex");
const adapter = makeScriptedProviderAdapter({
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  model: "mini",
  cwd: ".",
  capabilities: CodexProviderCapabilities,
  turns: [],
});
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
  const net = { online: true, requests: 0, available: true, loseCommit: false };
  const wrap: typeof PeerHttp.WrapFetch.Service = (next) => (input, init) => {
    if (!net.online) return Promise.reject(new TypeError("disconnected"));
    if ((input instanceof Request ? input.url : String(input)).endsWith("/super-agent"))
      net.requests++;
    if (
      net.loseCommit &&
      init?.body &&
      new TextDecoder().decode(init.body as Uint8Array).includes('"action":"commit"')
    )
      return next(input, init).then(async (response) => {
        await response.text();
        net.loseCommit = false;
        net.online = false;
        throw new TypeError("reply lost");
      });
    return next(input, init);
  };
  const ctx = yield* Layer.build(
    Layer.mergeAll(Auth.layer, PeerHttp.layer, DocumentText.layer).pipe(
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
    yield* Runtime.install(host);
    const peer = yield* Peer.start(host);
    return {
      cards,
      host,
      peer,
      state: cards.agent.state,
      claim: cards.agent.handlers[M.vibebossSuperAgentClaimHost],
      open: cards.agent.handlers[M.vibebossSuperAgentOpen],
    };
  }).pipe(Effect.provide(ctx));
  const serve = Effect.fn("Hosts.serve")(function* (port: number) {
    const scope = yield* Scope.make();
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
    const service = yield* start.pipe(Scope.provide(scope));
    const socket = yield* Layer.build(
      NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port }).pipe(Layer.fresh),
    ).pipe(Scope.provide(scope));
    const address = Context.get(socket, HttpServer.HttpServer).address;
    if (address._tag === "UnixPathAddress") return yield* Effect.die("Missing TCP address");
    yield* HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provide(Layer.succeedContext(ctx)),
      Layer.provide(Layer.succeedContext(socket)),
      Layer.fresh,
      Layer.build,
      Scope.provide(scope),
    );
    return { ...service, port: address.port, stop: Scope.close(scope, Exit.void) };
  });
  const server = yield* serve(0);
  return {
    ...server,
    restart: server.stop.pipe(Effect.andThen(serve(server.port))),
    ctx,
    net,
    id: descriptor.environmentId,
    dir: Context.get(ctx, Config.ServerConfig).stateDir,
    url: "http://127.0.0.1:" + server.port,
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
const linked = Effect.gen(function* () {
  const a = yield* machine("A"),
    b = yield* machine("B");
  const original = yield* a.open();
  yield* pair(a, b);
  yield* pair(b, a);
  yield* b.peer.exchange(a.id);
  return { a, b, original };
});
const request = (n: number, takeover = false) => ({ expectedEpoch: n, takeover });
const message = (id: string) => ({
  type: "message.dispatch" as const,
  commandId: CommandId.make("send-" + id),
  threadId,
  messageId: MessageId.make(id),
  text: "continue",
  attachments: [],
  dispatchMode: { type: "start_immediately" as const },
  createdBy: "user" as const,
  creationSource: "web" as const,
});
const firstNote = Effect.fn("Hosts.firstNote")(function* (machine: Machine) {
  const cmd = yield* machine.host.intake(message("next"));
  expect(cmd.freshContext).toBe(true);
  return yield* machine.host.prepare(
    instanceId,
    {
      attemptId: "a",
      providerThreadId: "pt",
      nativeThreadId: "native",
      compactionId: null,
      resetRunId: null,
      runId: RunId.make("new"),
    },
    { messageId: cmd.messageId },
  );
});
it.live(
  "1 and 4: moves the thread once, carries memory and recent context and deduplicates a return trip",
  () =>
    Effect.gen(function* () {
      const { a, b, original } = yield* linked;
      yield* history(a, 25);
      const at = yield* DateTime.now;
      yield* Context.get(a.ctx, EventSinkV2).write({
        events: [
          {
            type: "turn-item.updated",
            threadId,
            id: EventId.make("card"),
            occurredAt: at,
            payload: {
              type: "task_card",
              id: TurnItemId.make("card"),
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 26,
              status: "completed",
              title: null,
              startedAt: at,
              completedAt: at,
              updatedAt: at,
              record: {
                recordId: "card",
                revision: 1,
                threadId,
                body: {
                  kind: "cards",
                  cards: [
                    {
                      id: "one",
                      number: 1,
                      title: "January",
                      kind: "doc",
                      size: "small",
                      environmentId: a.id,
                    },
                  ],
                },
              },
            },
          },
        ],
      });
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(a.host.root + "/.vibeboss-memory", { recursive: true });
      yield* fs.writeFileString(a.host.root + "/.vibeboss-memory/current.md", "Check the figures.");
      yield* fs.writeFileString(a.host.root + "/.vibeboss-memory/decisions.md", "January report.");
      const states = yield* Effect.all([b.claim(request(1)), b.claim(request(1))], {
        concurrency: 2,
      });
      for (const s of states)
        expect(s).toMatchObject({
          host: { environmentId: b.id, epoch: 2 },
          threadId,
          firstOpenedAt: original.firstOpenedAt,
        });
      expect(yield* a.state).toMatchObject({
        host: { environmentId: b.id, epoch: 2 },
        threadId: null,
        projectId: null,
      });
      expect(yield* Effect.flip(a.host.intake(message("old")))).toMatchObject({ code: "not_host" });
      expect(
        (yield* b.host.projections.getThreadRecords(threadId, ["messages"])).messages,
      ).toHaveLength(25);
      expect(
        yield* b.host.projections.getTurnItem({ threadId, itemId: TurnItemId.make("card") }),
      ).toMatchObject({ record: { body: { cards: [{ environmentId: a.id }] } } });
      const delivery = yield* firstNote(b);
      expect(delivery?.note).toContain("message 24");
      expect(delivery?.note).not.toContain("message 4\n");
      expect(delivery?.note).toContain("Check the figures.");
      expect(delivery?.note).toContain("January report.");
      yield* delivery!.accepted;
      yield* history(b, 1);
      yield* a.claim(request(2, true));
      expect(
        (yield* a.host.projections.getThreadRecords(threadId, ["messages"])).messages,
      ).toHaveLength(26);
      expect(
        (yield* a.host.projections.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["task_card"],
        })).turnItems,
      ).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live(
  "5: refuses sends while preparing and cancels a failed destination without consuming the command",
  () =>
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      b.net.available = false;
      const cmd = message("not-lost");
      const dispatch = dispatchCommand(cmd, { managesProviders: true }).pipe(Effect.provide(a.ctx));
      const during = yield* a.cards.agent.handlers[M.vibebossSuperAgentSubscribe]().pipe(
        Stream.filter((s) => s.handover?.phase === "preparing"),
        Stream.runHead,
        Effect.timeout("5 seconds"),
        Effect.orDie,
        Effect.andThen(dispatch),
        Effect.flip,
        Effect.forkScoped,
      );
      yield* Effect.flip(b.claim(request(1)));
      expect(dispatchErrorCode(userFacingDispatchErrorMessage(yield* Fiber.join(during)))).toBe(
        "super_agent_handover",
      );
      expect(yield* a.state).toMatchObject({
        threadId,
        host: { environmentId: a.id, epoch: 1 },
        handover: { phase: "failed" },
      });
      expect((yield* b.state).threadId).toBeNull();
      yield* dispatch;
      yield* dispatch;
      expect(
        (yield* a.host.projections.getThreadRecords(threadId, ["messages"])).messages.map(
          (m) => m.id,
        ),
      ).toEqual([cmd.messageId]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live(
  "6: after a commit reply is lost, the restarted destination queries the original decision",
  () =>
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      yield* history(a, 2);
      b.net.loseCommit = true;
      yield* Effect.flip(b.claim(request(1)));
      expect((yield* a.state).threadId).toBeNull();
      expect((yield* b.state).handover?.phase).toBe("preparing");
      b.net.online = true;
      const recovered = yield* b.restart;
      const changes = yield* PubSub.subscribe(recovered.cards.store.changes);
      if (!(yield* recovered.state).threadId)
        yield* Stream.fromSubscription(changes).pipe(
          Stream.mapEffect(() => recovered.state),
          Stream.filter((s) => s.threadId === threadId),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        );
      expect(yield* recovered.state).toMatchObject({
        threadId,
        host: { environmentId: b.id, epoch: 2 },
      });
      expect((yield* a.state).threadId).toBeNull();
      expect(
        (yield* recovered.host.projections.getThreadRecords(threadId, ["messages"])).messages,
      ).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
const work = (node: Machine, title: string) =>
  node.cards.store.create({
    id: "draft-" + node.id,
    projectId: null,
    projectTitle: "",
    title,
    description: "Check",
    origin: "superAgent",
    stage: "draft",
    kind: "doc",
    size: "small",
  });
it.live(
  "2, 3 and 4: requires explicit takeover, resumes with 20 texts and both card lists, then retires the returning host",
  () =>
    Effect.gen(function* () {
      const { a, b, original } = yield* linked;
      yield* history(a, 28);
      yield* work(a, "January task");
      yield* work(b, "February task");
      yield* b.peer.exchange(a.id);
      yield* a.stop;
      expect(yield* Effect.flip(b.claim(request(1)))).toMatchObject({ code: "unavailable" });
      expect((yield* b.state).threadId).toBeNull();
      const states = yield* Effect.all([b.claim(request(1, true)), b.claim(request(1, true))], {
        concurrency: 2,
      });
      for (const s of states)
        expect(s).toMatchObject({
          host: { environmentId: b.id, epoch: 2 },
          hostUncertain: true,
          threadId,
          firstOpenedAt: original.firstOpenedAt,
        });
      const records = yield* b.host.projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["task_card"],
      });
      expect(records.turnItems).toMatchObject([
        { runId: null, record: { body: { kind: "hostMoved", from: "A", to: "B" } } },
      ]);
      const delivery = yield* firstNote(b);
      expect(delivery?.note).toContain("January task");
      expect(delivery?.note).toContain("February task");
      expect(delivery?.note).toContain("message 8\n");
      expect(delivery?.note).toContain("message 27");
      expect(delivery?.note).not.toContain("message 7\n");
      const back = yield* a.restart;
      yield* back.peer.refresh;
      expect(yield* back.state).toMatchObject({
        host: { environmentId: b.id, epoch: 2 },
        threadId: null,
        projectId: null,
      });
      expect(yield* Effect.flip(back.host.profile.get)).toMatchObject({ code: "not_host" });
      expect(yield* Effect.flip(back.host.intake(message("old")))).toMatchObject({
        code: "not_host",
      });
      expect((yield* b.state).hostUncertain).toBe(false);
      expect((yield* b.host.profile.get).knownDays).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live(
  "7: equal offline claims converge by id once the link is reachable, without a file-sync subscription",
  () =>
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      const left = yield* a.open(),
        right = yield* b.open();
      const leftCopy = yield* a.peer.send(b.id, true),
        rightCopy = yield* b.peer.send(a.id, true);
      yield* pair(a, b);
      yield* pair(b, a);
      a.net.online = false;
      b.net.online = false;
      // Restore the last two independent declarations from before the partition.
      for (const [local, other, remote, copy] of [
        [a, b, right, rightCopy],
        [b, a, left, leftCopy],
      ] as const) {
        const link = yield* local.links.get(other.id);
        if (link._tag === "None") throw new Error("Missing link");
        yield* local.peer.accept(copy, DateTime.formatIso(link.value.linkedAt));
        yield* local.cards.agent.update((s) => ({
          ...s,
          host: remote.host,
          threadId: null,
          projectId: null,
        }));
        expect((yield* local.claim(request(1, true))).host?.epoch).toBe(2);
      }
      a.net.online = true;
      b.net.online = true;
      const settled = yield* Stream.fromSubscription(
        yield* PubSub.subscribe(b.cards.store.changes),
      ).pipe(
        Stream.mapEffect(() => b.state),
        Stream.filter((s) => s.host?.environmentId === a.id && s.threadId === null),
        Stream.runHead,
        Effect.timeout("5 seconds"),
        Effect.forkScoped,
      );
      yield* a.links.list;
      yield* Fiber.join(settled);
      expect(yield* a.state).toMatchObject({ host: { environmentId: a.id, epoch: 2 }, threadId });
      expect(yield* b.state).toMatchObject({
        host: { environmentId: a.id, epoch: 2 },
        threadId: null,
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("rejects offline takeovers without a matching two-way link and a current replica", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B");
    yield* a.open();
    yield* pair(b, a);
    yield* b.peer.exchange(a.id);
    b.net.online = false;
    expect((yield* Effect.flip(b.claim(request(1, true)))).detail).toContain("双向");
    b.net.online = true;
    yield* pair(a, b);
    yield* b.peer.exchange(a.id);
    yield* a.stop;
    yield* Context.get(
      b.ctx,
      SqlClient.SqlClient,
    )`UPDATE vibeboss_super_agent_peer SET replica=NULL`;
    b.net.online = false;
    expect((yield* Effect.flip(b.claim(request(1, true)))).detail).toContain("副本");
    yield* b.links.unlink(a.id);
    expect((yield* Effect.flip(b.claim(request(1, true)))).detail).toContain("关联");
    expect((yield* b.state).threadId).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("arbitrates simultaneous first opens before exposing a second host", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B");
    yield* pair(a, b);
    yield* pair(b, a);
    const attempts = yield* Effect.all(
      [a.open().pipe(Effect.result), b.open().pipe(Effect.result)],
      { concurrency: 2 },
    );
    expect(attempts.filter((result) => result._tag === "Success")).toHaveLength(1);
    expect((yield* a.state).host).toEqual((yield* b.state).host);
    expect([(yield* a.state).threadId, (yield* b.state).threadId].filter(Boolean)).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "pauses automatic starts when the linked host cannot be checked and catches up on the next reachability event",
  () =>
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const changes = yield* PubSub.subscribe(a.cards.store.changes);
      const wait = (uncertain: boolean) =>
        Stream.fromSubscription(changes).pipe(
          Stream.mapEffect(() => a.state),
          Stream.filter((s) => s.hostUncertain === uncertain),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        );
      const lost = yield* a.links.connectionChanges!.pipe(
        Stream.filter((event) => event.id === b.id && !event.online),
        Stream.runHead,
        Effect.timeout("5 seconds"),
        Effect.forkScoped,
      );
      a.net.online = false;
      b.net.online = false;
      yield* a.links.list;
      yield* Fiber.join(lost);
      yield* wait(true);
      expect((yield* a.state).host?.environmentId).toBe(a.id);
      yield* a.host.intake(message("manual"));
      a.net.online = true;
      b.net.online = true;
      yield* a.links.list;
      yield* wait(false);
      expect((yield* a.state).host?.epoch).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
