// oxlint-disable-next-line effecttsgo/node-builtin-import -- two independent loopback listeners.
import * as NodeHttp from "node:http";
import * as AssetSigner from "../../assets/AssetSigner.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as SessionRegistry from "../../mcp/McpSessionRegistry.testkit.ts";
import * as Pending from "../../assets/PendingUploadOwners.ts";
import { ThreadHandoff } from "../../peer/handoff/ThreadHandoff.ts";
import { createAttachmentId, resolveAttachmentPath } from "../../attachmentStore.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import { importedMessageEvents } from "../../orchestration-v2/importedHistory.ts";
import { threadId } from "./Identity.ts";
import * as TestClock from "effect/testing/TestClock";
import * as Model from "../taskCards/TaskCardModel.ts";
import * as Tools from "../taskCards/TaskCardTools.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import { OrchestratorProviderSelectionBusyError } from "../../orchestration-v2/Orchestrator.ts";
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
import * as Replica from "./Replica.ts";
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
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TASK_CARD_METHODS, type TaskCardRecord } from "@t3tools/contracts/vibebossTaskCards";
import * as Actions from "../taskCards/TaskCardActions.ts";
import type { Source } from "../taskCards/TaskCardModel.ts";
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
const uploadRoutes = Layer.mergeAll(
  routes,
  McpHttpServer.layerMcpTransport(McpHttpServer.layerAttachmentToolkit).pipe(
    Layer.provide(SessionRegistry.layer),
    Layer.provide(McpOAuth.layerMcpClientAuthenticator),
  ),
  ServerHttp.layerAttachmentUploadRoute,
);
const machine = Effect.fn("Hosts.machine")(function* (
  label: string,
  capable = true,
  tasks = true,
  uploads = false,
) {
  const descriptor = descriptorOf(
    label,
    label,
    capable ? { linkSuperAgentV1: true, linkSuperAgentCardsV1: tasks } : {},
  );
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "vb-host-" + label });
  const net = {
    online: true,
    requests: 0,
    available: true,
    loseCommit: false,
    loseCard: false,
    autoPosts: 0,
    refreshed: [] as string[],
    failNotice: false,
    fallback: "",
    probeAt: 0,
    pairs: [] as import("../SyncModel.ts").Pair[],
    stalled: "",
  };
  const wrap: typeof PeerHttp.WrapFetch.Service = (next) => (input, init) => {
    if (
      net.stalled &&
      (input instanceof Request ? input.url : String(input)).startsWith(net.stalled)
    ) {
      return new Promise<Response>((_, reject) => {
        (input instanceof Request ? input.signal : init?.signal)?.addEventListener(
          "abort",
          () => reject(new TypeError("timeout")),
          { once: true },
        );
      });
    }
    if (!net.online) return Promise.reject(new TypeError("disconnected"));
    if ((input instanceof Request ? input.url : String(input)).endsWith("/super-agent"))
      net.requests++;
    const auto =
      !!init?.body &&
      new TextDecoder().decode(init.body as Uint8Array).includes('"action":"cardAuto"');
    if (auto) net.autoPosts++;
    if (
      net.loseCard &&
      init?.body &&
      (auto ||
        /"action":"card(Run|Withdraw)"/u.test(new TextDecoder().decode(init.body as Uint8Array)))
    ) {
      return next(input, init).then(async (response) => {
        await response.text();
        net.loseCard = false;
        throw new TypeError("card reply lost");
      });
    }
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
  const start = (owners: Pending.PendingUploadOwners["Service"]) =>
    Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      const cards = yield* Cards.make();
      const host = yield* Host.make(cards);
      yield* Runtime.install(host);
      const sent: Actions.Message[] = [],
        starts: string[] = [],
        records: TaskCardRecord[] = [];
      const source: { -readonly [K in keyof Source]: Source[K] } = {
        environmentId: descriptor.environmentId,
        threadId,
        messageId: MessageId.make("message-" + label),
        text: "校对说明",
        attachments: [],
      };
      const extraSources: Source[] = [];
      const io: Actions.Ports = {
        environmentId: descriptor.environmentId,
        prepare: (card, id, _provider, automatic) =>
          Effect.gen(function* () {
            if (automatic) net.refreshed.push(card.id);
            return {
              threadId: ThreadId.make("lead-" + id),
              usageLimits: {
                checkedAt: yield* Actions.now,
                windows: [{ id: "w", kind: "weekly" as const, label: "W", usedPercent: 30 }],
              },
              create: Effect.sync(() => {
                starts.push(id);
              }),
            };
          }),
        origin: () => Effect.sync(() => ({ messages: [source, ...extraSources] })),
        send: (m) =>
          Effect.sync(() => {
            sent.push(m);
          }).pipe(
            Effect.andThen(() =>
              net.failNotice && m.threadId === threadId
                ? Effect.fail(Actions.error("unreachable", "notice unavailable"))
                : Effect.void,
            ),
          ),
        remoteRecord: (op) => cards.agent.peerTasks()!.record(op),
        readRecord: (_, id) => Effect.succeed(records.findLast((r) => r.recordId === id)!),
        record: (r) =>
          Effect.sync(() => {
            // The live timeline ignores an already-published revision of a record.
            if (!records.some((old) => old.recordId === r.recordId && old.revision >= r.revision))
              records.push(r);
          }),
        projects: Effect.succeed([{ id: ProjectId.make("docs-" + label), title: "Docs" }]),
        stop: () => Effect.void,
        notifyHost: Effect.suspend(() => cards.agent.notifyHost()),
      };
      const executor = yield* Actions.make(cards.store, io);
      const peer = yield* Peer.start(
        host,
        { io, executor },
        (yield* ThreadHandoff).uploadCard,
        () =>
          Effect.gen(function* () {
            if (net.probeAt) {
              yield* Effect.log(
                "H2 first batch ms " + ((yield* Clock.currentTimeMillis) - net.probeAt),
              );
              net.probeAt = 0;
            }
            return net.fallback || undefined;
          }),
        () => net.pairs,
      ).pipe(Effect.provideService(Pending.PendingUploadOwners, owners));
      return {
        cards,
        host,
        peer,
        sent,
        io,
        executor,
        starts,
        source,
        extraSources,
        records,
        state: cards.agent.state,
        claim: cards.agent.handlers[M.vibebossSuperAgentClaimHost],
        open: cards.agent.handlers[M.vibebossSuperAgentOpen],
      };
    }).pipe(Effect.provide(ctx));
  const serve = Effect.fn("Hosts.serve")(function* (port: number) {
    const scope = yield* Scope.make();
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));

    const socket = yield* Layer.build(
      NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port }).pipe(Layer.fresh),
    ).pipe(Scope.provide(scope));
    const address = Context.get(socket, HttpServer.HttpServer).address;
    if (address._tag === "UnixPathAddress") return yield* Effect.die("Missing TCP address");
    const serving = yield* HttpRouter.serve(uploads ? uploadRoutes : routes, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(
      Layer.provideMerge(Pending.layer),
      Layer.provide(AssetSigner.layer),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(Layer.succeedContext(ctx)),
      Layer.provide(Layer.succeedContext(socket)),
      Layer.fresh,
      Layer.build,
      Scope.provide(scope),
    );
    const service = yield* start(Context.get(serving, Pending.PendingUploadOwners)).pipe(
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
  after = 0,
) {
  const index = (yield* machine.host.projections.getNextTurnItemOrdinal(threadId)) - 1;
  const events = Array.from({ length: count }, (_, i) =>
    importedMessageEvents({
      prefix: "test",
      messageId: MessageId.make(machine.id + "-" + (index + i)),
      threadId,
      index: index + i,
      message: {
        role: i % 2 === 0 ? "user" : "assistant",
        text: "message " + (index + i),
        createdAt: DateTime.formatIso(
          DateTime.makeUnsafe(Date.parse("2026-12-01T10:00:00.000Z") + after + (index + i) * 1000),
        ),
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
const firstNote = Effect.fn("Hosts.firstNote")(function* (machine: Pick<Machine, "host">) {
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
it.live("H4: an unreachable one-way link and a removed link both allow manual activation", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B");
    yield* a.open();
    yield* pair(b, a);
    yield* b.peer.exchange(a.id);
    b.net.online = false;
    expect((yield* b.claim(request(1, true))).threadId).toBe(threadId);
    yield* b.links.unlink(a.id);
    yield* b.peer.refresh;
    expect((yield* b.state).hostUncertain).toBe(false);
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
    const [winner, other] = attempts[0]._tag === "Success" ? [a, b] : [b, a];
    expect((yield* winner.state).setup).toMatchObject({ phase: "new", entered: false });
    expect(
      (yield* Effect.flip(
        other.cards.agent.handlers[M.vibebossSuperAgentSetup]({ action: "start" }),
      )).code,
    ).toBe("not_host");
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

it.live(
  "H1, H3: recover 25 missed messages in time order and keep both memories across a return",
  () =>
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      a.net.online = b.net.online = false;
      yield* history(a, 25);
      yield* a.host.profile.write({ path: "current.md", content: "home workflow" });
      yield* a.host.profile.write({ path: "decisions.md", append: "home choice" });
      yield* a.stop;
      yield* b.claim(request(1, true));
      yield* history(b, 2, false, 60000);
      // Share the same database, item IDs and initial positions with an ordinary
      // thread. Moving B's items must not shift or delete the other thread's rows.
      const sql = Context.get(b.ctx, SqlClient.SqlClient);
      yield* sql`INSERT INTO orchestration_v2_turn_item_positions(thread_id,turn_item_id,ordinal)
        SELECT 'thread:ordinary',turn_item_id,ordinal FROM orchestration_v2_turn_item_positions
        WHERE thread_id=${threadId}`;
      const ordinary = sql`SELECT turn_item_id,ordinal FROM orchestration_v2_turn_item_positions
        WHERE thread_id='thread:ordinary' ORDER BY ordinal`;
      const before = yield* ordinary;
      expect(before.length).toBeGreaterThanOrEqual(2);
      yield* b.host.profile.write({ path: "current.md", content: "office workflow" });
      const back = yield* a.restart;
      a.net.online = b.net.online = true;
      const started = yield* Clock.currentTimeMillis;
      yield* back.peer.exchange(b.id);
      yield* Effect.log("H1 append ms " + ((yield* Clock.currentTimeMillis) - started));
      yield* back.peer.exchange(b.id);
      expect(yield* ordinary).toEqual(before);
      const rows = yield* Replica.messages(b.host, 50);
      expect(rows.recent.map((m) => m.id)).toEqual([
        ...Array.from({ length: 25 }, (_, i) => a.id + "-" + i),
        b.id + "-1",
        b.id + "-2",
      ]);
      const first = yield* firstNote(b);
      expect(first?.note).toContain("home workflow");
      expect(first?.note).toContain("home choice");
      expect(first?.note).toContain("office workflow");
      expect(first?.note).toContain("message 24");
      yield* first!.accepted;
      yield* back.claim(request(2));
      expect((yield* Replica.messages(back.host, 50)).recent).toHaveLength(27);
      const fs = yield* FileSystem.FileSystem;
      const folder = back.host.root + "/.vibeboss-memory";
      expect(yield* fs.readFileString(folder + "/current.md")).toBe("office workflow");
      const backups = yield* fs.readDirectory(folder);
      const saved = backups.find((name) => name.includes("A") && name.includes("current"));
      expect(saved).toBeDefined();
      expect(yield* fs.readFileString(folder + "/" + saved)).toBe("home workflow");
      const decisions = backups.find((name) => name.includes("A") && name.includes("decisions"));
      expect(decisions).toBeDefined();
      expect(yield* fs.readFileString(folder + "/" + decisions)).toContain("home choice");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("H1: previously independent hosts reconcile even when the winner connects first", () =>
  Effect.gen(function* () {
    const a = yield* machine("A"),
      b = yield* machine("B");
    yield* a.open();
    yield* b.open();
    yield* history(b, 2);
    yield* history(a, 2, false, 60000);
    yield* b.host.profile.write({ path: "current.md", content: "second workflow" });
    yield* pair(a, b);
    yield* pair(b, a);
    yield* a.peer.exchange(b.id);
    expect((yield* Replica.messages(a.host, 50)).recent.map((m) => m.id)).toEqual([
      "B-0",
      "B-1",
      "A-0",
      "A-1",
    ]);
    expect((yield* firstNote(a))?.note).toContain("second workflow");
    const rows = yield* b.host.projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["task_card"],
    });
    expect(rows.turnItems.at(-1)).toMatchObject({
      record: { body: { kind: "hostMoved", from: "B", to: "A" } },
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("H2: a stalled first address still gives the verified sync address its own budget", () =>
  Effect.gen(function* () {
    const { a, b } = yield* linked;
    b.net.stalled = "http://127.0.0.1:1/";
    b.net.fallback = a.url;
    yield* Context.get(
      b.ctx,
      SqlClient.SqlClient,
    )`UPDATE peer_environment_links SET urls_json=${JSON.stringify(["http://127.0.0.1:1"])} WHERE environment_id=${a.id}`;
    const before = yield* Clock.currentTimeMillis;
    b.net.probeAt = before;
    const result = yield* b.claim(request(1, true));
    yield* Effect.log("H2 total ms " + ((yield* Clock.currentTimeMillis) - before));
    expect(result.hostUncertain).toBe(false);
    expect((yield* a.state).threadId).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("H2: local changes retry a missed exchange without a page or a link status refresh", () =>
  Effect.gen(function* () {
    const { a, b } = yield* linked;
    b.net.online = false;
    a.net.stalled = b.url + "/api/links/super-agent";
    const started = yield* Clock.currentTimeMillis;
    yield* Effect.flip(a.peer.exchange(b.id));
    expect((yield* Clock.currentTimeMillis) - started).toBeGreaterThanOrEqual(4900);
    a.net.stalled = "";
    const fresh = yield* Stream.fromSubscription(
      yield* PubSub.subscribe(a.cards.store.changes),
    ).pipe(
      Stream.mapEffect(() => a.state),
      Stream.filter((s) => !s.hostUncertain),
      Stream.runHead,
      Effect.timeout("5 seconds"),
      Effect.forkScoped,
    );
    yield* history(a, 1);
    yield* Fiber.join(fresh);
    expect((yield* b.peer.copy(a.id))?.snapshot?.recent[0]?.id).toBe("A-0");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("H3: later fresh contexts include imported history before the new local messages", () =>
  Effect.gen(function* () {
    const { a, b } = yield* linked;
    yield* history(a, 22);
    yield* b.claim(request(1));
    yield* (yield* firstNote(b))!.accepted;
    yield* history(b, 2, false, 50000);
    const rows = yield* b.host.recent(MessageId.make("next"));
    expect(rows).toHaveLength(20);
    expect(rows[0]).toContain("message 4");
    expect(rows.at(-1)).toContain("message 23");
    yield* history(b, 1, true, 60000);
    expect(yield* b.host.recent(MessageId.make("next"))).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("H3: a task notice that comes first on the new host has the history too", () =>
  Effect.gen(function* () {
    const { a, b } = yield* linked;
    yield* history(a, 6);
    yield* b.claim(request(1));
    // Notices and the command line send straight to the thread, without the intake.
    const note = yield* b.host.prepare(
      instanceId,
      {
        attemptId: "a",
        providerThreadId: "pt",
        nativeThreadId: "native",
        compactionId: null,
        resetRunId: null,
        runId: RunId.make("new"),
      },
      { messageId: MessageId.make("notice") },
    );
    expect(note?.note).toContain("user: message 0");
    expect(note?.note).toContain("assistant: message 5");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("H4: manual activation after unlink works even without a cached snapshot", () =>
  Effect.gen(function* () {
    const { a, b } = yield* linked;
    yield* b.links.unlink(a.id);
    yield* Context.get(
      b.ctx,
      SqlClient.SqlClient,
    )`UPDATE vibeboss_super_agent_peer SET replica=NULL`;
    const result = yield* b.claim(request(1));
    expect(result.setup).toMatchObject({ phase: "done", entered: true });
    expect(result).toMatchObject({
      threadId,
      hostUncertain: false,
      host: { environmentId: b.id, epoch: 2 },
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live(
  "H5: explicit takeover completes a prepared move if the commit reply and host are gone",
  () =>
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      yield* history(a, 2);
      b.net.loseCommit = true;
      yield* Effect.flip(b.claim(request(1)));
      yield* a.stop;
      expect((yield* b.claim(request(1, true))).threadId).toBe(threadId);
      expect((yield* Replica.messages(b.host, 20)).recent).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("H6: both totals, undo and the source of a story survive colliding card numbers", () =>
  Effect.gen(function* () {
    const { a, b } = yield* linked;
    for (const n of [a, b]) {
      const c = yield* work(n, n === a ? "From A" : "From B");
      yield* n.cards.store.change({ kind: "test", input: { id: c.id } }, (s, at) => ({
        ...s,
        stage: "done",
        finishedAt: at,
      }));
    }
    yield* a.host.profile.write({ path: "current.md", content: "one" });
    yield* a.host.profile.write({ path: "current.md", oldText: "one", newText: "two" });
    yield* a.host.profile.write({ path: "decisions.md", append: "#1 shipped" });
    const old = (yield* a.host.profile.get).chapters.story[0]!;
    yield* b.claim(request(1));
    const profile = yield* b.host.profile.get;
    expect(profile.finishedCards).toBe(2);
    expect((yield* a.state).level).toEqual((yield* b.state).level);
    expect(profile.chapters.story[0]?.card).toEqual(old.card);
    const change = (yield* b.host.profile.history).find((row) => row.chapter === "manner")!;
    expect(change.undoable).toBe(true);
    const result = yield* b.host.profile.undo({
      changeId: change.id,
      expectedRevision: profile.revision,
    });
    expect(result.chapters.manner[0]?.text).toBe("one");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("H6: retains image-only turns and restores the preferred provider on return", () =>
  Effect.gen(function* () {
    const { a, b } = yield* linked;
    const preferred = { instanceId: ProviderInstanceId.make("unavailable"), model: "saved" };
    yield* a.cards.agent.update((s) => ({ ...s, modelSelection: preferred }));
    yield* Context.get(a.ctx, EventSinkV2).write({
      events: importedMessageEvents({
        prefix: "test",
        threadId,
        index: 0,
        message: {
          role: "user",
          text: "",
          createdAt: "2026-12-01T10:00:00.000Z",
          attachments: [
            { type: "image", id: "only", name: "a.png", mimeType: "image/png", sizeBytes: 2 },
          ],
        },
      }),
    });
    const result = yield* b.claim(request(1));
    expect((yield* Replica.messages(b.host, 2)).recent[0]?.text).toContain("图片在A电脑上");
    expect(result.modelSelection).toEqual(preferred);
    expect((yield* b.host.intake(message("next"))).modelSelection?.instanceId).toBe(instanceId);
    expect((yield* a.claim(request(2))).modelSelection).toEqual(preferred);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("keeps the model picked in the conversation until the default changes", () =>
  Effect.gen(function* () {
    const a = yield* machine("A");
    yield* a.open();
    const chosen = { instanceId, model: "chosen" };
    yield* a.cards.agent.handlers[M.vibebossSuperAgentConfigure]({ modelSelection: chosen });
    // Task notices skip the intake and ask for the conversation's model themselves.
    expect(yield* a.host.selection(undefined)).toEqual(chosen);
    const picked = { instanceId, model: "picked" };
    const sent = yield* a.host.intake({ ...message("next"), modelSelection: picked });
    expect(sent.modelSelection).toEqual(picked);
    // A pick in the conversation leaves the default alone.
    expect((yield* a.state).modelSelection).toEqual(chosen);
    yield* a.host.engine.dispatch({
      type: "thread.model-selection.set",
      commandId: CommandId.make("pick"),
      threadId,
      modelSelection: picked,
    });
    expect(yield* a.host.selection(undefined)).toEqual(picked);
    // While a reply is being written, the new default waits for it to end.
    const engine = a.host.engine as { dispatch: typeof a.host.engine.dispatch };
    const real = engine.dispatch;
    let refused = 0;
    const applied = yield* Deferred.make<void>();
    engine.dispatch = (command) => {
      if (command.type !== "thread.model-selection.set") return real(command);
      if (refused++ === 0)
        return Effect.fail(
          new OrchestratorProviderSelectionBusyError({ commandId: command.commandId, threadId }),
        );
      return real(command).pipe(Effect.tap(() => Deferred.succeed(applied, undefined)));
    };
    const later = { instanceId, model: "later" };
    yield* a.cards.agent.handlers[M.vibebossSuperAgentConfigure]({ modelSelection: later });
    expect(yield* a.host.selection(undefined)).toEqual(picked);
    yield* Deferred.await(applied);
    expect(yield* a.host.selection(undefined)).toEqual(later);
    engine.dispatch = real;
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.live("H5: a stranded asking record does not block a new explicit request", () =>
  Effect.gen(function* () {
    const { a, b } = yield* linked;
    const move = {
      from: b.id,
      to: a.id,
      moveId: "stranded",
      label: "B",
      expectedEpoch: 1,
      offline: false,
    };
    yield* Context.get(
      b.ctx,
      SqlClient.SqlClient,
    )`UPDATE vibeboss_super_agent_peer SET decision=${JSON.stringify({ move, phase: "asking" })}`;
    yield* b.cards.agent.update((s) => ({ ...s, handover: { phase: "preparing", to: "B" } }));
    expect((yield* b.claim(request(1))).threadId).toBe(threadId);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "H5: restarting while asking sends the missing cancellation when the old host reconnects",
  () =>
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      a.net.online = b.net.online = false;
      const move = {
        from: b.id,
        to: a.id,
        moveId: "abandoned",
        label: "B",
        expectedEpoch: 1,
        offline: false,
      };
      for (const n of [a, b]) {
        const phase = n === a ? "offered" : "asking";
        yield* Context.get(
          n.ctx,
          SqlClient.SqlClient,
        )`UPDATE vibeboss_super_agent_peer SET decision=${JSON.stringify({ move, phase })}`;
        yield* n.cards.agent.update((s) => ({ ...s, handover: { phase: "preparing", to: "B" } }));
      }
      const back = yield* b.restart;
      expect((yield* back.state).handover?.phase).toBe("failed");
      const changes = yield* PubSub.subscribe(a.cards.store.changes);
      a.net.online = b.net.online = true;
      yield* a.peer.exchange(b.id);
      if ((yield* a.state).handover?.phase !== "failed")
        yield* Stream.fromSubscription(changes).pipe(
          Stream.mapEffect(() => a.state),
          Stream.filter((s) => s.handover?.phase === "failed"),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        );
      expect((yield* a.state).threadId).toBe(threadId);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const inbox = {
  role: "super",
  threadId,
  projectId: ProjectId.make("inbox"),
  title: "Inbox",
} as const;
const order = (b: Machine) =>
  ({
    kind: "open",
    input: {
      environmentId: b.id,
      project: "docs-B",
      title: "校对说明",
      description: "校对说明",
      kind: "doc",
      size: "small",
      clientRequestId: "request-1",
    },
  }) as const;
const assign = Effect.fn("Hosts.assign")(function* (a: Machine, b: Machine) {
  return (yield* a.peer.tasks.run(inbox, order(b))).cards[0]!;
});
const ask = (b: Machine, id: string, gate: "question" | "merge" = "question") =>
  b.cards.store.change({ kind: "test", input: { id } }, (c, at) => ({
    ...c,
    stage: "active",
    ask: { id: "q", gate, question: "确认吗", options: [], askedAt: at },
  }));
const done = (b: Machine, id: string) =>
  b.cards.store.change({ kind: "test", input: { id } }, (c, at) => ({
    ...c,
    ask: null,
    stage: "done",
    finishedAt: at,
  }));
const forPair = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));
it.live(
  "finds settled work on both machines, keeps local results offline and shows remote choices",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        const remote = yield* assign(a, b);
        const tools = Tools.make(a.cards.store, a.executor, a.io);
        const cmd = {
          kind: "update",
          input: {
            environmentId: b.id,
            card: remote.id,
            decided: Array.from({ length: 5 }, (_, i) => ({ text: "决定" + i })),
            clientRequestId: "decisions",
          },
        } as const;
        yield* a.peer.tasks.run(inbox, cmd);
        yield* a.peer.tasks.run(inbox, cmd);
        const choose = yield* a.peer.tasks.run(inbox, {
          kind: "read",
          input: { environmentId: b.id, show: "choose" },
        });
        expect(choose.cards).toEqual([]);
        expect(a.records.at(-1)?.body).toMatchObject({
          kind: "choose",
          cards: [{ id: remote.id, environmentId: b.id }],
        });
        expect((yield* a.cards.agent.remoteCards)[0]?.cards[0]).toMatchObject({
          decisionCount: 5,
          latestDecisions: [{ id: "d5" }, { id: "d4" }, { id: "d3" }],
        });
        yield* a.cards.store.create({
          ...order(b).input,
          id: "local",
          projectId: null,
          projectTitle: "Docs",
          stage: "active",
          origin: "superAgent",
        });
        for (const [machine, id] of [
          [a, "local"],
          [b, remote.id],
        ] as const) {
          yield* machine.cards.store.change({ kind: "finish", input: { id } }, (c) => ({
            ...c,
            stage: "done",
            finishedAt: "2026-12-10T00:00:00.000Z",
          }));
          yield* machine.cards.store.settle([id], true);
        }
        const query = { month: "2026-12", query: "Docs" };
        const read = tools
          .read(inbox, query)
          .pipe(Effect.flatMap((local) => a.peer.tasks.list(inbox, query, local)));
        const online = yield* read;
        expect(online.cards).toEqual([]);
        expect(online.summaries?.map((c) => c.environmentId)).toEqual([a.id, b.id]);
        expect((yield* a.cards.agent.remoteCards)[0]?.cards).toEqual([]);
        const historical = yield* a.peer.tasks.run(inbox, {
          kind: "read",
          input: { environmentId: b.id, month: "2026-12", query: "决定1" },
        });
        expect(historical.summaries?.map((c) => c.id)).toEqual([remote.id]);
        a.net.online = false;
        const offline = yield* read;
        expect(offline.notice).toMatch(/B.*(不在线|未查到)/u);
        expect(offline.summaries?.map((c) => c.id)).toEqual(["local"]);
      }),
    ),
);

it.live(
  "only the current host can read a linked project's index, text, search and continuation",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        const fs = yield* FileSystem.FileSystem;
        const workspaceRoot = b.dir + "/project";
        const memory = workspaceRoot + "/.vibeboss-memory";
        yield* fs.makeDirectory(memory + "/spec", { recursive: true });
        yield* Context.get(b.ctx, ProjectService).create({
          commandId: CommandId.make("docs"),
          projectId: ProjectId.make("docs-B"),
          title: "Docs",
          workspaceRoot,
        });
        yield* fs.writeFileString(memory + "/current.md", "本周准备发版");
        const path = "spec/发版.md";
        const text = "# 发版\n介绍：发版时读\n先写更新说明\n" + "文".repeat(3000) + "\n完成";
        yield* fs.writeFileString(memory + "/" + path, text);
        const read = a.peer.tasks.readMemory;
        const index = yield* read(inbox, b.id, "Docs", {}, false);
        expect(index.text).toContain("本周准备发版");
        expect(index.text).toContain(path);
        expect(index.text).not.toContain("先写更新说明");
        const first = yield* read(inbox, b.id, "docs-B", { path }, true);
        expect(first.nextCursor).toBeTruthy();
        const next = yield* read(inbox, b.id, "Docs", { path, cursor: first.nextCursor! }, true);
        expect(next.version).toBe(first.version);
        expect(first.text + next.text).toBe(text);
        expect((yield* read(inbox, b.id, "Docs", { query: "更新说明" }, false)).text).toContain(
          "先写更新说明",
        );
        for (const role of ["lead", "member"] as const)
          expect(
            (yield* Effect.flip(read({ ...inbox, role }, b.id, "Docs", { path }, false))).code,
          ).toBe("forbidden");
        expect(
          (yield* Effect.flip(b.peer.tasks.readMemory(inbox, a.id, "Docs", {}, false))).code,
        ).toBe("forbidden");
        expect((yield* Effect.flip(read(inbox, b.id, workspaceRoot, {}, false))).code).toBe(
          "not_found",
        );
        a.net.online = false;
        expect((yield* Effect.flip(read(inbox, b.id, "Docs", {}, false))).detail).toContain(
          "不在线",
        );
      }),
    ),
);

it.live(
  "S5b 1: the executor owns the only card and lead, listing and offline reads retain its identity",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        const c = yield* assign(a, b);
        expect(yield* a.cards.store.list(undefined)).toHaveLength(0);
        expect(b.starts).toHaveLength(1);
        expect(a.records[0]?.body).toMatchObject({
          kind: "cards",
          cards: [{ id: c.id, environmentId: b.id }],
        });
        yield* a.peer.exchange(b.id);
        const read = { kind: "read", input: { environmentId: b.id } } as const;
        const list = yield* a.peer.tasks.run(inbox, read);
        expect(list.summaries?.[0]).toMatchObject({ environmentId: b.id, label: "B", id: c.id });
        const detail = { kind: "read", input: { environmentId: b.id, card: c.id } } as const;
        expect((yield* a.peer.tasks.run(inbox, detail)).cards[0]?.id).toBe(c.id);
        a.net.online = false;
        const offline = yield* a.peer.tasks.run(inbox, detail);
        expect(offline.notice).toMatch(/不在线.*\d\d:\d\d/);
        const named = (value: string) => a.cards.agent.environmentNamed(value as typeof a.id);
        expect(yield* named("B")).toBe(b.id);
        expect(yield* named("A")).toBe(a.id);
        expect(yield* named("C")).toBe("C");
        expect(offline.summaries?.[0]?.id).toBe(c.id);
      }),
    ),
);
it.live(
  "S5b 2: three repeats after losing the reply create one lead and reject changed content",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        a.net.loseCard = true;
        expect((yield* Effect.flip(assign(a, b))).detail).toContain("request-1");
        for (let n = 0; n < 3; n++) yield* assign(a, b);
        expect(yield* b.cards.store.list(undefined)).toHaveLength(1);
        expect(b.starts).toHaveLength(1);
        expect(b.sent.filter((m) => m.threadId !== threadId)).toHaveLength(1);
        expect(
          (yield* Effect.flip(
            a.peer.tasks.run(inbox, {
              kind: "open",
              input: { ...order(b).input, title: "another" },
            }),
          )).code,
        ).toBe("conflict");
      }),
    ),
);
it.live("S5b 3: a quoted answer reaches the lead once even after the question closes", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* assign(a, b);
      yield* ask(b, c.id);
      yield* b.peer.exchange(a.id);
      expect(a.sent.at(-1)?.text).toContain("确认");
      expect(Actions.messageDelivery(a.sent.at(-1)!, true)).toMatchObject({
        createdBy: "system",
        mode: "queue",
      });
      const reply = {
        kind: "update",
        input: {
          environmentId: b.id,
          card: c.id,
          clientRequestId: "answer",
          answer: { askId: "q", text: "保留原文", quote: "保留原文" },
        },
      } as const;
      a.source.text = "保留原文";
      yield* a.peer.tasks.run(inbox, reply);
      yield* a.peer.tasks.run(inbox, reply);
      expect((yield* b.cards.store.get(c.id)).ask).toBeNull();
      expect(b.sent.filter((m) => m.text.includes("保留原文"))).toHaveLength(1);
    }),
  ),
);
it.live("S5b 4: a fabricated grant, an unquoted merge and a delegated caller are denied", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* assign(a, b);
      yield* ask(b, c.id, "merge");
      const input = { environmentId: b.id, card: c.id };
      expect(
        (yield* Effect.flip(
          a.peer.tasks.run(inbox, {
            kind: "update",
            input: { ...input, answer: { askId: "q", text: "合并" } },
          }),
        )).detail,
      ).toContain("本人");
      expect(
        (yield* Effect.flip(
          a.peer.tasks.run(inbox, {
            kind: "update",
            input: { ...input, allow: [{ gate: "merge", quote: "同意合并", standing: true }] },
          }),
        )).code,
      ).toBe("forbidden");
      expect(
        (yield* Effect.flip(a.peer.tasks.run({ ...inbox, role: "member" }, order(b)))).code,
      ).toBe("forbidden");
      expect((yield* b.cards.store.get(c.id)).grants).toHaveLength(0);
    }),
  ),
);
it.live("S5b 5: only verified speech is forwarded, with its source and one delivery", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* assign(a, b);
      a.source.text = "把说明改成中文";
      a.source.messageId = MessageId.make("correction");
      a.source.createdAt = "2027-01-01T00:31:45.123Z";
      a.source.runId = RunId.make("correction-run");
      const cmd = {
        kind: "update",
        input: {
          environmentId: b.id,
          card: c.id,
          tell: a.source.text,
          decided: [{ text: "说明用中文" }],
          clientRequestId: "edit",
        },
      } as const;
      yield* a.peer.tasks.run(inbox, cmd);
      yield* a.peer.tasks.run(inbox, cmd);
      expect(b.sent.filter((m) => m.text.includes(a.source.text))).toHaveLength(1);
      expect((yield* b.cards.store.get(c.id)).decisions).toMatchObject([
        { id: "d1", text: "说明用中文" },
      ]);
      expect((yield* b.cards.store.get(c.id)).meta?.sources?.at(-1)).toMatchObject({
        environmentId: a.id,
        messageId: "correction",
        runId: "correction-run",
        createdAt: a.source.createdAt,
      });
      const row = a.records.find((r) => r.body.kind === "forward")!;
      yield* a.peer.tasks.record({
        kind: "withdraw",
        threadId,
        recordId: row.recordId,
        card: { id: c.id, environmentId: b.id },
      });
      expect((yield* b.cards.store.get(c.id)).decisions).toEqual([]);
      expect(
        (yield* Effect.flip(
          a.peer.tasks.run(inbox, {
            kind: "update",
            input: { ...cmd.input, tell: "forged", clientRequestId: "other" },
          }),
        )).code,
      ).toBe("forbidden");
    }),
  ),
);
it.live("S5b 6: a missing attachment or disconnection cannot create a partial card", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      a.source.attachments = [
        { id: "missing", type: "image", mimeType: "image/png", name: "photo.png", sizeBytes: 12 },
      ];
      yield* Effect.flip(assign(a, b));
      a.net.online = false;
      yield* Effect.flip(assign(a, b));
      expect(yield* b.cards.store.list(undefined)).toHaveLength(0);
    }),
  ),
);
it.live("S5b 7: an offline question superseded by completion delivers just the completion", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* work(b, "Test");
      a.net.online = b.net.online = false;
      yield* ask(b, c.id);
      yield* done(b, c.id);
      expect(a.sent).toHaveLength(0);
      a.net.online = b.net.online = true;
      yield* a.peer.exchange(b.id);
      yield* a.peer.exchange(b.id);
      yield* b.peer.exchange(a.id);
      expect(a.sent.map((m) => m.text)).toEqual([
        expect.stringContaining("已完成\n这件事里有以后都要照做的"),
      ]);
    }),
  ),
);
it.live("tells every card once without a link, and not again when a computer is linked later", () =>
  forPair(
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      yield* a.open();
      const told = () => a.sent.filter((m) => m.threadId === threadId).map((m) => m.text);
      // Both come from one message of the user.
      const first = yield* work(a, "First");
      const second = yield* a.cards.store.create({
        projectId: null,
        projectTitle: "",
        description: "Check",
        origin: "superAgent",
        kind: "doc",
        size: "small",
        id: "second",
        title: "Second",
        stage: "draft",
      });
      yield* a.executor.notify(yield* ask(a, first.id));
      yield* a.executor.notify(yield* ask(a, second.id));
      yield* a.executor.notify(yield* done(a, first.id));
      expect(told()).toEqual([
        expect.stringContaining("#1 First 等用户确认"),
        expect.stringContaining("#2 Second 等用户确认"),
        expect.stringContaining("#1 First 已完成"),
      ]);
      yield* pair(a, b);
      yield* pair(b, a);
      yield* b.peer.exchange(a.id);
      yield* a.peer.exchange(b.id);
      expect(told()).toHaveLength(3);
      yield* a.executor.notify(yield* done(a, second.id));
      expect(told()).toHaveLength(4);
      expect(told()[3]).toContain("已完成");
    }),
  ),
);
it.live("S5b 8: a change after host transfer reaches the new local Super Agent only", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* work(b, "Test");
      yield* b.claim(request(1));
      yield* done(b, c.id);
      yield* b.peer.exchange(a.id);
      expect(a.sent).toHaveLength(0);
      expect(b.sent.at(-1)?.text).toContain("已完成");
    }),
  ),
);
it.live("S5b 9: settings reconcile per cell including defaults and independent edits", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      a.net.online = b.net.online = false;
      yield* a.cards.store.saveSettings({
        kind: "gate",
        projectId: null,
        gate: "merge",
        size: "medium",
        ask: false,
      });
      yield* b.cards.store.saveSettings({ kind: "retries", retries: 2 });
      yield* a.cards.store.saveSettings({ kind: "directCards", directCards: "ask" });
      a.net.online = b.net.online = true;
      yield* a.peer.exchange(b.id);
      for (const n of [a, b])
        expect(yield* n.cards.store.settings).toMatchObject({
          retries: 2,
          directCards: "ask",
          gates: { merge: { medium: false } },
        });
    }),
  ),
);
it.live("S5b 10: a peer with only S5a is never sent task operations", () =>
  forPair(
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B", true, false);
      yield* a.open();
      yield* pair(a, b);
      yield* a.peer.exchange(b.id);
      expect((yield* Effect.flip(assign(a, b))).detail).toContain("更新");
      expect(yield* b.cards.store.list(undefined)).toHaveLength(0);
    }),
  ),
);

it.live.each([
  { name: "S5b 6", earlierTurn: false },
  { name: "R41 5", earlierTurn: true },
])(
  "$name: transfers the actual image bytes via the signed handoff upload before dispatch",
  ({ earlierTurn }) =>
    forPair(
      Effect.gen(function* () {
        const a = yield* machine("A"),
          b = yield* machine("B", true, true, true);
        yield* a.open();
        yield* pair(a, b);
        yield* pair(b, a);
        const png = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        );
        const image = {
          id: createAttachmentId(threadId)!,
          type: "image" as const,
          mimeType: "image/png",
          name: "map.png",
          sizeBytes: png.length,
        };
        const fs = yield* FileSystem.FileSystem;
        const path = (n: Machine, attachment: Source["attachments"][number]) =>
          resolveAttachmentPath({
            attachmentsDir: Context.get(n.ctx, Config.ServerConfig).attachmentsDir,
            attachment,
          })!;
        yield* fs.writeFile(path(a, image), png);
        if (earlierTurn) {
          const previous = yield* assign(a, b);
          const old = {
            ...a.source,
            createdAt: previous.createdAt,
            attachments: [{ ...image, id: "missing-old-image" }],
          };
          const earlier = {
            ...a.source,
            messageId: MessageId.make("previous-turn-image"),
            text: "",
            attachments: [image],
            runId: RunId.make("previous-turn"),
          };
          a.source.messageId = MessageId.make("later-instruction");
          a.source.runId = RunId.make("later-turn");
          a.source.text = "放在左上角，开始吧";
          a.io.origin = (_, recent, since) =>
            Effect.succeed({
              messages: recent
                ? [...(since && since >= previous.createdAt ? [] : [old]), earlier, a.source]
                : [a.source],
            });
          const next = yield* a.peer.tasks.run(inbox, {
            kind: "open",
            input: { ...order(b).input, clientRequestId: "second", notSameAs: [previous.id] },
          });
          const sent = b.sent.at(-1)?.attachments ?? [];
          expect(sent.map((f) => f.name)).toEqual(["map.png"]);
          expect(Buffer.from(yield* fs.readFile(path(b, sent[0]!)))).toEqual(png);
          expect(
            (yield* b.cards.store.get(next.cards[0]!.id)).meta?.sources?.map((m) => m.messageId),
          ).toEqual(["previous-turn-image", "later-instruction"]);
          return;
        }
        a.source.attachments = [image];
        const c = yield* assign(a, b);
        const received = b.sent[0]?.attachments?.[0];
        expect(received?.name).toBe("map.png");
        expect(received?.id).not.toBe(image.id);
        expect(Buffer.from(yield* fs.readFile(path(b, received!)))).toEqual(png);
        const runId = RunId.make("correction-png");
        a.source.runId = runId;
        a.source.attachments = [];
        a.source.text = "请改用这张图";
        a.source.messageId = MessageId.make("text-correction");
        a.extraSources.push({
          ...a.source,
          text: "",
          messageId: MessageId.make("just-an-image"),
          attachments: [image],
        });
        yield* a.peer.tasks.run(inbox, {
          kind: "update",
          input: { environmentId: b.id, card: c.id, tell: a.source.text },
        });
        expect(
          (yield* b.cards.store.get(c.id)).meta?.sources?.slice(-2).map((m) => m.messageId),
        ).toEqual(["text-correction", "just-an-image"]);
        expect(Buffer.from(yield* fs.readFile(path(b, b.sent.at(-1)!.attachments![0]!)))).toEqual(
          png,
        );
      }),
    ),
);
it.live("S5b 9: ignores unpaired project preferences and propagates an explicit reset", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const left = ProjectId.make("docs-A"),
        right = ProjectId.make("docs-B");
      const pair = {
        pairId: "pair",
        title: "Docs",
        enabled: true,
        projects: [
          { environmentId: a.id, projectId: left },
          { environmentId: b.id, projectId: right },
        ],
      };
      a.net.pairs = [pair];
      b.net.pairs = [pair];
      for (const projectId of [left, ProjectId.make("unpaired")])
        yield* a.cards.store.saveSettings({
          kind: "gate",
          projectId,
          gate: "merge",
          size: "medium",
          ask: false,
        });
      yield* b.peer.exchange(a.id);
      expect((yield* b.cards.store.settings).projects).toEqual([
        { projectId: right, cells: [{ gate: "merge", size: "medium", ask: false }] },
      ]);
      yield* b.cards.store.saveSettings({ kind: "resetProject", projectId: right });
      yield* b.peer.exchange(a.id);
      yield* a.peer.exchange(b.id);
      expect((yield* a.cards.store.settings).projects.map((p) => p.projectId)).toEqual([
        "unpaired",
      ]);
      expect((yield* b.cards.store.settings).projects).toEqual([]);
    }),
  ),
);
it.live("S5b 7: an acknowledged question is not delivered again on the next host", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* work(b, "Question");
      yield* ask(b, c.id);
      yield* b.peer.exchange(a.id);
      expect(a.sent.filter((m) => m.threadId === threadId)).toHaveLength(1);
      yield* b.claim(request(1));
      yield* b.peer.exchange(a.id);
      expect(b.sent.filter((m) => m.threadId === threadId)).toHaveLength(0);
      yield* done(b, c.id);
      yield* b.peer.exchange(a.id);
      expect(b.sent.map((m) => m.text)).toEqual([expect.stringContaining("已完成")]);
    }),
  ),
);

it.live("S5b 3: failed system notices are logged once and never become failed lead messages", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* work(b, "Test");
      a.net.failNotice = true;
      yield* ask(b, c.id);
      yield* a.peer.exchange(b.id);
      yield* b.peer.exchange(a.id);
      expect(a.sent).toHaveLength(1);
      expect((yield* a.cards.store.recover()).deliveries).toEqual([]);
      expect((yield* b.cards.store.get(c.id)).undelivered).toBeUndefined();
    }),
  ),
);
it.live("S5b 4: a complete new grant must postdate the remote revocation", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* assign(a, b);
      const input = { environmentId: b.id, card: c.id };
      const allow = (quote: string) =>
        a.peer.tasks.run(inbox, {
          kind: "update",
          input: { ...input, allow: [{ gate: "merge", quote, standing: true }] },
        });
      a.source.text = "不要合并";
      a.source.messageId = MessageId.make("negative");
      expect((yield* Effect.flip(allow("合并"))).detail).toContain("不要合并");
      a.source.text = "做完就合并";
      a.source.messageId = MessageId.make("first");
      a.source.createdAt = "2000-01-01T00:00:00.000Z";
      yield* allow(a.source.text);
      yield* a.peer.tasks.run(inbox, { kind: "update", input: { ...input, revoke: ["merge"] } });
      expect((yield* Effect.flip(allow(a.source.text))).detail).toContain("用户后来改过主意");
      a.source.messageId = MessageId.make("recent");
      a.source.createdAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
      yield* allow(a.source.text);
      expect((yield* b.cards.store.get(c.id)).grants.at(-1)?.source).toMatchObject({
        environmentId: a.id,
        messageId: "recent",
      });
    }),
  ),
);
it.live("S5b 5: only explicit rework reopens a completed remote task", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* assign(a, b);
      yield* done(b, c.id);
      a.source.text = "收到，谢谢";
      a.source.messageId = MessageId.make("acknowledged");
      const input = { environmentId: b.id, card: c.id };
      yield* a.peer.tasks.run(inbox, { kind: "update", input: { ...input, tell: a.source.text } });
      expect((yield* b.cards.store.get(c.id)).stage).toBe("done");
      a.source.text = "重做中文版本";
      a.source.messageId = MessageId.make("again");
      yield* a.peer.tasks.run(inbox, {
        kind: "update",
        input: { ...input, tell: a.source.text, rework: true },
      });
      expect(yield* b.cards.store.get(c.id)).toMatchObject({ stage: "active", reworkCount: 1 });
    }),
  ),
);
it.live("S5b 2: choosing a remote card keeps the original message ids on the host", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* assign(a, b);
      a.source.text = "要改这里";
      a.source.messageId = MessageId.make("which-card");
      yield* a.peer.tasks.run(inbox, {
        kind: "read",
        input: { environmentId: b.id, cards: [c.id], show: "choose", tell: a.source.text },
      });
      expect(a.records.at(-1)?.body).toMatchObject({
        kind: "choose",
        cards: [{ id: c.id, environmentId: b.id }],
        messageIds: ["which-card"],
        tell: a.source.text,
      });
    }),
  ),
);

it.live("S5b 3: adopting a newer revision of a remote draft preserves the original decision", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const c = yield* assign(a, b);
      const lead = (yield* b.cards.store.get(c.id)).leadThreadId!;
      const draft = { versionId: "v1", label: "第 1 稿", draftNumber: 1, threadId: lead };
      yield* b.cards.store.change({ kind: "test", input: { id: c.id } }, (s, at) => ({
        ...s,
        ask: {
          id: "drafts",
          gate: "pick",
          question: "哪一稿",
          options: [],
          demoVersions: [draft],
          askedAt: at,
        },
      }));
      b.io.versions = () => Effect.succeed([{ ...draft, versionId: "v2" }]);
      b.io.adopt = (i, selection) =>
        b.executor
          .adopt({
            taskCardId: c.id,
            threadId: lead,
            adoption: { requestId: i.requestId, versionId: i.versionId, slot: 1 },
            message: "采用第 1 稿",
            ...selection,
          })
          .pipe(Effect.mapError((e) => Actions.error("failed", e.message)));
      a.source.messageId = MessageId.make("selected");
      a.source.createdAt = DateTime.formatIso(yield* DateTime.now);
      a.source.text = "要第一稿";
      const cmd = {
        kind: "update",
        input: {
          environmentId: b.id,
          card: c.id,
          clientRequestId: "pick",
          answer: { askId: "drafts", versionId: "v1", text: "采用第一稿", quote: a.source.text },
        },
      } as const;
      yield* a.peer.tasks.run(inbox, cmd);
      yield* a.peer.tasks.run(inbox, cmd);
      const changed = yield* b.cards.store.get(c.id);
      expect(changed.picks.map((p) => p.versionId)).toEqual(["v2"]);
      expect(changed.meta?.sources?.at(-1)).toMatchObject({
        environmentId: a.id,
        messageId: "selected",
        createdAt: a.source.createdAt,
      });
      expect(changed.ask).toBeNull();
    }),
  ),
);
it.live("S5b 10: read-only and expired links refuse work with distinct reasons", () =>
  forPair(
    Effect.gen(function* () {
      const a = yield* machine("A"),
        b = yield* machine("B");
      yield* a.open();
      const pairing = yield* b.auth.issuePairingCredential({
        access: "read-only",
        purpose: "peer-link",
      });
      yield* a.links.link({ url: b.url, pairingCode: pairing.credential, access: "read-only" });
      expect((yield* Effect.flip(assign(a, b))).detail).toContain("完全访问");
      yield* pair(a, b);
      const sql = Context.get(a.ctx, SqlClient.SqlClient);
      yield* sql`UPDATE peer_environment_links SET expires_at='2000-01-01T00:00:00.000Z'`;
      expect((yield* Effect.flip(assign(a, b))).detail).toContain("过期");
      expect(yield* b.cards.store.list(undefined)).toHaveLength(0);
    }),
  ),
);
it.live(
  "S5c 7: two stores share the limits and the card owner starts once after a lost reply",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        const remote = yield* work(b, "remote");
        yield* b.cards.store.change({ kind: "later", input: { id: remote.id } }, (c, t) =>
          Model.move(
            {
              ...c,
              idea: { priority: "high", priorityPinned: true, findings: [], mentionedAt: t },
            },
            "later",
            t,
          ),
        );
        const local = yield* work(a, "local");
        yield* a.cards.store.change({ kind: "later", input: { id: local.id } }, (c, t) =>
          Model.move(c, "later", t),
        );
        const questions = Effect.fn("questions")(function* (node: Machine) {
          for (const id of ["q1", "q2"]) {
            yield* node.cards.store.create({
              id,
              projectId: null,
              projectTitle: "",
              title: id,
              description: "Check",
              origin: "superAgent",
              stage: "active",
              kind: "doc",
              size: "small",
            });
            yield* node.cards.store.change({ kind: "ask", input: { id } }, (c, t) => ({
              ...c,
              ask: { id, gate: "question", question: "继续吗", options: [], askedAt: t },
            }));
          }
        });
        yield* questions(a);
        yield* questions(b);
        yield* a.cards.agent.handlers[M.vibebossSuperAgentConfigure]({
          autoStart: {
            ...(yield* a.state).autoStart,
            enabled: true,
            pauseWhenWaitingForUser: 3,
            maxAtOnce: 1,
          },
        });
        a.net.loseCard = true;
        yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2027-01-01T23:00:00"));
          yield* a.peer.tick;
          expect(a.net.autoPosts).toBe(0);
          yield* a.cards.store.change({ kind: "answer", input: { id: "q1" } }, (c) => ({
            ...c,
            ask: null,
          }));
          yield* TestClock.adjust("1 hour");
          yield* a.peer.tick;
          expect(a.net.autoPosts).toBe(2);
          expect(a.net.refreshed).toEqual([]);
          expect(b.net.refreshed).toEqual([remote.id]);
          expect(b.starts).toHaveLength(1);
          expect(b.sent.filter((m) => m.threadId !== threadId)).toHaveLength(1);
          yield* TestClock.adjust("1 hour");
          yield* a.peer.tick;
          expect(a.starts).toHaveLength(0);
          expect((yield* b.cards.store.get(remote.id)).autoStarted).toBe(true);
        }).pipe(Effect.provide(TestClock.layer()));
      }),
    ),
);

it.live(
  "S5c 6b: a host move transfers the setting and fences off an outstanding request on the old host",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        const c = yield* work(b, "switch");
        yield* b.cards.store.change({ kind: "later", input: { id: c.id } }, (s, t) =>
          Model.move(s, "later", t),
        );
        const autoStart = { ...(yield* a.state).autoStart, enabled: true, maxAtOnce: 1 as const };
        yield* a.cards.agent.handlers[M.vibebossSuperAgentConfigure]({ autoStart });
        const oldRequest = yield* a.peer.tasks.automatic(b.id, 1);
        expect(oldRequest.summary.candidates.map((item) => item.id)).toEqual([c.id]);
        expect((yield* b.claim(request(1))).autoStart).toEqual(autoStart);
        yield* Effect.flip(oldRequest.launch(c.id, "2027-01-01T23:00"));
        yield* Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2027-01-01T23:00:00"));
          yield* a.peer.tick;
          expect(b.starts).toHaveLength(0);
          yield* b.peer.tick;
          expect(b.starts).toHaveLength(1);
          expect(
            b.sent.filter((m) => m.text.endsWith("23:00 自动开始，之前确认过要做。")),
          ).toHaveLength(1);
        }).pipe(Effect.provide(TestClock.layer()));
      }),
    ),
);

it.live(
  "R41 10: progress, read and PR sync cannot replay a question or completion on either computer",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        for (const node of [b, a]) {
          const { id } = yield* work(node, "notification-" + node.id);
          const count = () =>
            a.sent.filter((m) => m.text.includes("notification-" + node.id)).length;
          const sync = () => a.peer.exchange(b.id);
          yield* ask(node, id);
          yield* sync();
          yield* sync();
          expect(count()).toBe(1);
          for (let i = 1; i <= 5; i++) {
            yield* node.cards.store.change({ kind: "step", input: { id } }, (c) => ({
              ...c,
              unread: true,
              steps: [...c.steps, { id: String(i), title: "step", state: "done", ask: false }],
            }));
            yield* sync();
          }
          yield* node.cards.store.change({ kind: "markRead", input: { id } }, (c) => ({
            ...c,
            unread: false,
          }));
          yield* sync();
          yield* node.cards.store.change({ kind: "sync", input: { id } }, (c) => ({
            ...c,
            pullRequests: [
              {
                host: "github.com",
                repository: "team/app",
                number: 1,
                headSha: "one",
                state: "open",
                title: "PR",
                url: "url",
                headBranch: "dev",
                baseBranch: "main",
                checks: null,
                changedFiles: null,
                additions: null,
                deletions: null,
              },
            ],
          }));
          yield* sync();
          expect(count()).toBe(1);
          yield* node.cards.store.change({ kind: "question", input: { id } }, (c) => ({
            ...c,
            ask: { ...c.ask!, id: "q2" },
          }));
          yield* sync();
          expect(count()).toBe(2);
          yield* done(node, id);
          yield* sync();
          yield* node.cards.store.change({ kind: "update", input: { id } }, (c) => ({
            ...c,
            unread: false,
          }));
          yield* sync();
          expect(count()).toBe(3);
        }
      }),
    ),
);
it.live("R41 10: a conflict or failed check that comes back is told again on either computer", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      for (const node of [b, a]) {
        const { id } = yield* work(node, "again-" + node.id);
        const count = () => a.sent.filter((m) => m.text.includes("again-" + node.id)).length;
        const pr = (state: "open" | "conflict" | "checksFailed") =>
          node.cards.store
            .change({ kind: "sync", input: { id } }, (c) => ({
              ...c,
              stage: "active",
              pullRequests: [
                {
                  host: "github.com",
                  repository: "team/app",
                  number: 1,
                  headSha: "same",
                  state,
                  title: "PR",
                  url: "url",
                  headBranch: "dev",
                  baseBranch: "main",
                  checks: null,
                  changedFiles: null,
                  additions: null,
                  deletions: null,
                },
              ],
            }))
            .pipe(Effect.andThen(a.peer.exchange(b.id)));
        let told = 0;
        for (const state of ["conflict", "checksFailed"] as const) {
          yield* pr("open");
          yield* pr(state);
          yield* pr(state);
          expect(count()).toBe(++told);
          yield* pr("open");
          yield* pr(state);
          expect(count()).toBe(++told);
        }
      }
    }),
  ),
);
it.live.each(["read-only", "expired"] as const)(
  "R41 8: ignore %s peers when electing the first host",
  (access) =>
    forPair(
      Effect.gen(function* () {
        const a = yield* machine("A"),
          b = yield* machine("B");
        if (access === "read-only") {
          const token = yield* a.auth.issuePairingCredential({ access, purpose: "peer-link" });
          yield* b.links.link({ url: a.url, pairingCode: token.credential, access });
        } else {
          yield* pair(b, a);
          yield* Context.get(
            b.ctx,
            SqlClient.SqlClient,
          )`UPDATE peer_environment_links SET expires_at='2000-01-01T00:00:00.000Z'`;
        }
        expect((yield* b.open()).host?.environmentId).toBe(b.id);
        expect((yield* a.state).host).toBeNull();
      }),
    ),
);

it.live(
  "R41 11: file-only message preserves original id, time and file location after a move",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        const messageId = MessageId.make("only-file");
        const createdAt = "2026-12-01T10:00:00.000Z";
        yield* Context.get(a.ctx, EventSinkV2).write({
          events: importedMessageEvents({
            prefix: "test",
            threadId,
            index: 0,
            messageId,
            message: {
              role: "user",
              text: "",
              createdAt,
              attachments: [
                {
                  type: "file",
                  id: "only",
                  name: "报价.pdf",
                  mimeType: "application/pdf",
                  sizeBytes: 2,
                },
              ],
            },
          }),
        });
        expect(
          (yield* a.host.projections.getMessagesById(threadId, [messageId])).has(messageId),
        ).toBe(true);
        yield* b.claim(request(1));
        expect((yield* Replica.messages(b.host, 2)).recent).toMatchObject([
          { id: messageId, createdAt, text: "（文件 报价.pdf 在A电脑上）" },
        ]);
      }),
    ),
);
it.live(
  "R41 9: memory reconciliation survives an immediate return move until delivery succeeds",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        a.net.online = b.net.online = false;
        yield* a.host.profile.write({ path: "current.md", content: "home workflow" });
        yield* a.stop;
        yield* b.claim(request(1, true));
        yield* b.host.profile.write({ path: "current.md", content: "office workflow" });
        const back = yield* a.restart;
        a.net.online = b.net.online = true;
        yield* back.peer.exchange(b.id);
        yield* back.claim(request(2));
        const readMerge = Context.get(a.ctx, SqlClient.SqlClient)<{
          merge: string | null;
        }>`SELECT json_extract(pending,'$.merge') AS merge FROM vibeboss_super_agent_peer WHERE peer=${b.id}`;
        expect((yield* readMerge)[0]?.merge).toContain("home workflow");
        const first = yield* firstNote(back);
        expect(first?.note).toContain("home workflow");
        expect(first?.note).toContain("office workflow");
        expect((yield* readMerge)[0]?.merge).toContain("office workflow");
        yield* first!.accepted;
        expect(back.host.mergingMemory("new")).toBe(true);
        expect(back.host.mergingMemory("another")).toBe(false);
        expect((yield* readMerge)[0]?.merge).toBeNull();
      }),
    ),
);

it.live("R41 reply: show the dispatched card only on the host, once even on replay", () =>
  forPair(
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      const draft = (yield* a.peer.tasks.run(inbox, {
        kind: "open",
        input: { ...order(b).input, confirmFirst: true },
      })).cards[0]!;
      expect(draft.status).toBe("draft");
      const cmd = {
        kind: "update",
        input: {
          environmentId: b.id,
          card: draft.id,
          clientRequestId: "dispatch-reply",
          send: true,
        },
      } as const;
      a.net.online = false;
      yield* Effect.flip(a.peer.tasks.run(inbox, cmd));
      a.net.online = true;
      const prepare = b.io.prepare;
      b.io.prepare = () => Effect.fail(Actions.error("failed", "no lead"));
      yield* Effect.flip(
        a.peer.tasks.run(inbox, { ...cmd, input: { ...cmd.input, clientRequestId: "failed" } }),
      );
      expect(a.records).toHaveLength(1);
      b.io.prepare = prepare;
      const dispatched = yield* a.peer.tasks.run(inbox, cmd);
      expect(dispatched.cards[0]?.status).toBe("running");
      yield* a.peer.tasks.run(inbox, cmd);
      expect(b.starts).toHaveLength(1);
      expect(a.records).toHaveLength(2);
      expect(a.records[1]?.body).toMatchObject({
        kind: "cards",
        cards: [{ id: draft.id, environmentId: b.id }],
        sent: "reply",
      });
      expect(b.records).toHaveLength(0);
    }),
  ),
);

const actOnRecord = (machine: Machine) =>
  Cards.connection(
    machine.cards.store,
    {
      canMerge: false,
      lead: () => Effect.fail(Actions.error("forbidden", "not a lead")),
      projectTitle: () => Effect.succeed("Docs"),
    },
    machine.executor,
  )[TASK_CARD_METHODS.vibebossTaskCardsActOnRecord];

it.live(
  "R41 4: a remote withdrawal cancels the queued merge and grant once, only after confirmation",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        const c = yield* assign(a, b);
        a.source.messageId = MessageId.make("approved");
        a.source.text = "做完就合并";
        yield* a.peer.tasks.run(inbox, {
          kind: "update",
          input: {
            environmentId: b.id,
            card: c.id,
            tell: a.source.text,
            clientRequestId: "tell-merge",
            allow: [{ gate: "merge", quote: a.source.text, standing: true }],
          },
        });
        const row = a.records.at(-1)!;
        expect(row.body).toMatchObject({ kind: "forward", state: "sent" });
        const before = yield* b.cards.store.change(
          { kind: "queued", input: { id: c.id } },
          (s, at) => ({
            ...s,
            qa: {
              at,
              planVersion: s.planVersion,
              verdict: "passed",
              commits: ["a"],
              selfChecked: false,
              unverified: [],
            },
            meta: {
              ...s.meta,
              merges: [
                {
                  id: "queued-1",
                  state: "waiting",
                  approved: true,
                  number: 1,
                  projectId: s.projectId!,
                  host: "github.com",
                  repository: "org/test",
                  expectedHeadSha: "a",
                  pins: [{ number: 1, headSha: "a", baseBranch: "main" }],
                  planVersion: s.planVersion,
                },
              ],
            },
          }),
        );
        expect(before.meta?.merges).toHaveLength(1);
        let cancelled = 0;
        b.io.cancelMerge = () =>
          Effect.sync(() => {
            cancelled++;
          });
        const click = (clientRequestId: string) =>
          actOnRecord(a)({
            threadId,
            recordId: row.recordId,
            clientRequestId,
            action: { kind: "withdraw" },
          });
        a.net.online = false;
        const error = yield* Effect.flip(click("offline-withdraw"));
        expect(a.records.at(-1)).toMatchObject({
          recordId: row.recordId,
          deliveryError: "withdraw",
          body: { state: "sent" },
        });
        expect(error.code).toBe("undelivered");
        expect((yield* b.cards.store.get(c.id)).grants).toHaveLength(1);
        expect(cancelled).toBe(0);
        a.net.online = true;
        a.net.loseCard = true;
        yield* Effect.flip(click("lost-withdraw"));
        expect(a.records.at(-1)?.body).toMatchObject({ state: "sent" });
        const after = yield* b.cards.store.get(c.id);
        expect(after.grants).toEqual([]);
        expect(after.meta?.merges).toBeUndefined();
        expect(after.meta?.sources?.map((s) => s.messageId)).toEqual(["message-A"]);
        const done = yield* click("retry-withdraw");
        expect(done.body).toMatchObject({ state: "withdrawn" });
        expect(done.deliveryError).toBeUndefined();
        expect(a.records.at(-1)).toEqual(done);
        expect(cancelled).toBe(1);
        expect(b.sent.filter((m) => m.text.includes("刚才那句作废"))).toHaveLength(1);
        expect(b.records).toHaveLength(0);
      }),
    ),
);

it.live(
  "R41 6: an offline remote choice stays open, then forwards the original turn to the selected lead once",
  () =>
    forPair(
      Effect.gen(function* () {
        const { a, b } = yield* linked;
        const c = yield* assign(a, b);
        const second = (yield* a.peer.tasks.run(inbox, {
          kind: "open",
          input: { ...order(b).input, notSameAs: [], clientRequestId: "another" },
        })).cards[0]!;
        a.source.messageId = MessageId.make("select-original");
        a.source.text = "把说明改成中文";
        const original = { ...a.source };
        yield* a.peer.tasks.run(inbox, {
          kind: "read",
          input: {
            environmentId: b.id,
            cards: [c.id, second.id],
            show: "choose",
            tell: original.text,
          },
        });
        const row = a.records.at(-1)!;
        a.io.origin = (_, ids) =>
          Effect.succeed({
            messages:
              Array.isArray(ids) && ids.includes(original.messageId)
                ? [original]
                : [{ ...original, text: "后来的一句", messageId: MessageId.make("later") }],
          });
        const click = (clientRequestId: string, id = second.id) =>
          actOnRecord(a)({
            threadId,
            recordId: row.recordId,
            clientRequestId,
            action: { kind: "choose", card: { environmentId: b.id, id } },
          });
        yield* Effect.flip(click("unknown", "not-offered"));
        a.net.online = false;
        const error = yield* Effect.flip(click("offline-choice"));
        expect(a.records.at(-1)).toMatchObject({
          recordId: row.recordId,
          deliveryError: "choose",
          body: { picked: null },
        });
        expect(error.code).toBe("undelivered");
        expect(b.sent).toHaveLength(2);
        a.net.online = true;
        a.net.loseCard = true;
        yield* Effect.flip(click("lost-choice"));
        expect(a.records.at(-1)?.body).toMatchObject({ picked: null });
        const done = yield* click("retry-choice");
        expect(done.body).toMatchObject({ picked: second.id });
        expect(a.records.filter((r) => r.body.kind === "forward")).toMatchObject([
          { body: { card: { id: second.id, environmentId: b.id }, state: "sent" } },
        ]);
        expect(done.deliveryError).toBeUndefined();
        expect(a.records.at(-1)).toEqual(done);
        expect(b.sent).toHaveLength(3);
        expect(b.sent.at(-1)).toMatchObject({
          threadId: second.leadThreadId,
          user: true,
          text: expect.stringContaining(original.text),
        });
        expect((yield* b.cards.store.get(second.id)).meta?.sources?.at(-1)?.messageId).toBe(
          original.messageId,
        );
        expect(b.records).toHaveLength(0);
      }),
    ),
);

it.live(
  "keeps the introduction on a move and interrupts only a running setup without losing progress",
  () =>
    Effect.gen(function* () {
      const { a, b } = yield* linked;
      expect((yield* b.claim(request(1))).setup).toMatchObject({ phase: "new", entered: false });
      yield* b.cards.agent.update((s) => ({
        ...s,
        setup: {
          phase: "running",
          entered: false,
          finished: [{ step: "personal", count: 2 }],
          notes: [{ chapter: "manner", text: "short" }],
        },
      }));
      const result = yield* a.claim(request(2));
      expect(result.setup).toEqual({
        phase: "failed",
        entered: false,
        finished: [{ step: "personal", count: 2 }],
        notes: [{ chapter: "manner", text: "short" }],
        failure: { reason: "interrupted" },
      });
      yield* a.cards.agent.handlers[M.vibebossSuperAgentSetup]({ action: "enter" });
      expect((yield* b.claim(request(3))).setup).toEqual({ ...result.setup, entered: true });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
