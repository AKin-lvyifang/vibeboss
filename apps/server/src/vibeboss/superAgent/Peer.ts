import { SuperAgentHost } from "@t3tools/contracts/vibebossSuperAgent";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SuperAgentError } from "@t3tools/contracts/vibebossSuperAgent";
import * as Cause from "effect/Cause";
import * as HttpClientError from "effect/http/HttpClientError";
import { isLinkedPeerSilent } from "../../peer/PeerLinks.ts";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as SqlClient from "effect/sql/SqlClient";
import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import { ServerConfig } from "../../config.ts";
import { LINK_EXPIRES_AT_HEADER } from "../../mcp/McpInvocationContext.ts";
import { PeerLinks } from "../../peer/PeerLinks.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { PeerHttpClient } from "../PeerHttpClient.ts";
import { bindPeerSession } from "../SyncStore.ts";
import { threadId } from "./Identity.ts";
import * as Profile from "./Profile.ts";
import * as Transfer from "./Transfer.ts";
import type { ThreadHandoff } from "../../peer/handoff/ThreadHandoff.ts";
import { error as cardError } from "../taskCards/TaskCardActions.ts";
import * as AutoStart from "./AutoStart.ts";
import * as PeerCards from "./PeerCards.ts";
import * as Move from "./Move.ts";
import * as Replica from "./Replica.ts";

const path = "/api/links/super-agent";
const Request = Schema.Union([
  Schema.Struct({ action: Schema.Literal("exchange"), copy: Replica.Replica }),
  Schema.Struct({
    action: Schema.Literal("first"),
    from: EnvironmentId,
    to: EnvironmentId,
    host: SuperAgentHost,
  }),
  Schema.Struct({
    action: Schema.Literal("collect"),
    from: EnvironmentId,
    to: EnvironmentId,
    epoch: SuperAgentHost.fields.epoch,
    ack: Schema.optionalKey(Schema.Boolean),
    transfer: Schema.optionalKey(Transfer.Transfer),
  }),
  Move.Request,
  PeerCards.Request,
]);
const decodeTransfer = Schema.decodeUnknownEffect(Schema.NullOr(Transfer.Transfer));
const hostReply = Schema.decodeUnknownEffect(SuperAgentHost);
const moveReply = Schema.decodeUnknownEffect(Move.Reply);
const decode = Schema.decodeUnknownEffect(Request);
const reply = Schema.decodeUnknownEffect(Replica.Replica);
type Receive = (
  request: typeof Request.Type,
  session: string,
) => Effect.Effect<unknown, SuperAgentError>;
const endpoints = new Map<string, Receive>();
const refused = (status: number) => HttpServerResponse.empty({ status });
const endpoint = Effect.gen(function* () {
  const req = yield* HttpServerRequest.HttpServerRequest;
  if (
    req.headers.origin !== undefined ||
    (yield* ServerSettingsService).managedPolicy?.limits?.linkedEnvironments === false
  )
    return refused(403);
  const auth = yield* (yield* EnvironmentAuth).authenticateMcpClient(req).pipe(Effect.option);
  if (Option.isNone(auth)) return refused(401);
  const { peerLink, access, sessionId, linkExpiresAt } = auth.value;
  if (!peerLink || access !== "full-access") return refused(403);
  const receive = endpoints.get((yield* ServerConfig).stateDir);
  if (!receive) return refused(503);
  const request = yield* req.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(10 * 1024 * 1024)),
    Effect.flatMap(decode),
  );
  const result = yield* receive(request, sessionId);
  return HttpServerResponse.jsonUnsafe(result, {
    headers: {
      "cache-control": "no-store",
      ...(linkExpiresAt ? { [LINK_EXPIRES_AT_HEADER]: DateTime.formatIso(linkExpiresAt) } : {}),
    },
  });
}).pipe(Effect.orElseSucceed(() => refused(400)));
export const http = HttpRouter.addAll(Effect.succeed([HttpRouter.route("POST", path, endpoint)]));

export const start = Effect.fn("SuperAgent.peer")(function* (
  host: Replica.Local,
  runtime?: PeerCards.LocalTools,
  upload?: ThreadHandoff["Service"]["uploadCard"],
  verified?: (id: EnvironmentId, at: DateTime.Utc) => Effect.Effect<string | undefined>,
  pairs: () => readonly import("../SyncModel.ts").Pair[] = () => [],
) {
  const scope = yield* Effect.scope;
  const links = yield* PeerLinks;
  const sql = yield* SqlClient.SqlClient;
  const client = yield* PeerHttpClient;
  const bind = bindPeerSession(sql);
  const store = yield* Replica.make(host, runtime?.executor, pairs);
  const self = host.local.environmentId;
  const linkDate = Effect.fn("SuperAgent.linkDate")(function* (id: EnvironmentId) {
    const link = yield* links.get(id);
    return !links.disabled &&
      Option.isSome(link) &&
      link.value.access === "full-access" &&
      DateTime.isGreaterThan(link.value.expiresAt, yield* DateTime.now)
      ? DateTime.formatIso(link.value.linkedAt)
      : undefined;
  });
  const offline = (e: unknown) =>
    isLinkedPeerSilent(e) || Cause.isTimeoutError(e) || HttpClientError.isHttpClientError(e);
  const invalidate = (id: EnvironmentId) =>
    sql`UPDATE vibeboss_super_agent_peer SET linked_at=NULL WHERE peer=${id}`;
  const disconnected = Effect.fn("SuperAgent.disconnected")(
    function* (id: EnvironmentId) {
      const state = yield* host.agent.state;
      if (
        state.host?.environmentId === self &&
        !state.hostUncertain &&
        (yield* store.copy(id))?.reverse
      )
        yield* host.agent.update((s) => ({ ...s, hostUncertain: true }));
    },
    (effect) => effect.pipe(Effect.ignore),
  );
  const outdated = Profile.error("unavailable", "请先更新另一台电脑上的 VibeBoss。");
  const resolve = Effect.fn("SuperAgent.resolve")(function* (id: EnvironmentId) {
    const target = yield* links
      .resolve(id, true, verified ? (at) => verified(id, at) : undefined)
      .pipe(
        Effect.tapError((e) => {
          if (e.reason !== "incompatible" && e.reason !== "expired" && e.reason !== "unknown_link")
            return Effect.void;
          return invalidate(id);
        }),
      );
    if (!target.capabilities.linkSuperAgentV1 || target.link.access !== "full-access") {
      yield* invalidate(id);
      return yield* target.link.access !== "full-access"
        ? Profile.error("unavailable", "请先关联为完全访问。")
        : outdated;
    }
    const post = Effect.fn("SuperAgent.request")(function* (body: typeof Request.Type) {
      const request = HttpClientRequest.post(target.url + path).pipe(
        HttpClientRequest.setHeader("authorization", "Bearer " + target.token),
        HttpClientRequest.bodyJsonUnsafe(body),
      );
      const response = yield* HttpClient.withScope(client).execute(request);
      if (response.status === 401 || response.status === 403) yield* invalidate(id);
      if (response.status !== 200)
        return yield* Profile.error(
          "unavailable",
          response.status === 401 ? "关联已失效，请重新关联。" : "对方未接受主机信息。",
        );
      const renewed = Option.flatMap(
        Option.fromNullishOr(response.headers[LINK_EXPIRES_AT_HEADER]),
        DateTime.make,
      );
      if (Option.isSome(renewed)) yield* links.recordExpiry(id, renewed.value);
      return yield* response.json;
    }, Effect.scoped);
    return { link: target.link, post, tasks: target.capabilities.linkSuperAgentCardsV1 };
  });
  const send = Effect.fn("SuperAgent.sendMove")(function* (request: typeof Move.Request.Type) {
    const peer = yield* resolve(request.move.to);
    const data = yield* peer
      .post(request)
      .pipe(Effect.timeout(request.action === "prepare" ? "135 seconds" : "10 seconds"));
    return yield* moveReply(data);
  }, Effect.mapError(Profile.failed));
  const exchange = Effect.fn("SuperAgent.exchange")(
    function* (id: EnvironmentId) {
      const { post, link, tasks: capable } = yield* resolve(id);
      const incoming = yield* reply(
        yield* post({ action: "exchange", copy: yield* store.send(id, true, capable) }).pipe(
          Effect.timeout("5 seconds"),
        ),
      );
      if (incoming.from !== id) return yield* Profile.error("conflict", "关联电脑不匹配。");
      yield* store.accept(incoming, DateTime.formatIso(link.linkedAt));
      if (incoming.reverse) {
        const owner = (yield* host.agent.state).host;
        if (owner) {
          const body = { action: "collect" as const, from: self, to: id, epoch: owner.epoch };
          if (owner.environmentId === self && incoming.retired) {
            const transfer = yield* decodeTransfer(
              yield* post(body).pipe(Effect.timeout("135 seconds")),
            );
            if (transfer) {
              yield* moves.accept(id, owner.epoch, transfer);
              yield* post({ ...body, ack: true }).pipe(Effect.timeout("10 seconds"));
            }
          } else if (owner.environmentId === id) {
            const transfer = yield* moves.collect(id, owner.epoch, false);
            if (transfer) {
              yield* post({ ...body, transfer }).pipe(Effect.timeout("10 seconds"));
              yield* moves.collect(id, owner.epoch, true);
            }
          }
        }
      }
      return incoming;
    },
    (effect, id) =>
      effect.pipe(Effect.tapError((e) => (offline(e) ? disconnected(id) : Effect.void))),
  );
  const probe: Parameters<typeof Move.make>[3] = Effect.fn("SuperAgent.probe")(function* (
    peer: EnvironmentId,
    takeover: boolean,
  ) {
    const info = yield* links.get(peer);
    if (links.disabled || (Option.isSome(info) && info.value.access !== "full-access"))
      return yield* Profile.error("unavailable", "请先关联为完全访问。");
    const linked = yield* linkDate(peer);
    const local = Effect.gen(function* () {
      const copy = yield* store.copy(peer);
      return {
        snapshot: copy?.snapshot ?? (yield* store.localSnapshot),
        offline: true,
        alone: true,
      };
    });
    if (!linked) return yield* local;
    const result = yield* exchange(peer).pipe(Effect.result);
    if (result._tag === "Success")
      return { snapshot: result.success.snapshot, offline: false, alone: false };
    if (!offline(result.failure)) return yield* Profile.failed(result.failure);
    const copy = yield* store.copy(peer);
    if (copy && !copy.reverse) return yield* local;
    if (!takeover) return yield* Profile.error("unavailable", "主机不在线，无法手动切换。");
    if (!copy?.snapshot) return yield* Profile.error("unavailable", "没有主机副本，请先连接主机。");
    const [valid] =
      yield* sql`SELECT 1 FROM vibeboss_super_agent_peer WHERE peer=${peer} AND linked_at=${linked}`;
    if (!valid || (yield* linkDate(peer)) !== linked)
      return yield* Profile.error("unavailable", "关联已变化，请先连接主机更新副本。");
    return { snapshot: copy.snapshot, offline: true, alone: false };
  }, Effect.mapError(Profile.failed));
  const moves = yield* Move.make(host, store, send, probe);
  const names = links.names.pipe(Effect.orElseSucceed(() => []));
  const copies = Effect.fn("SuperAgent.copies")(
    function* (only?: EnvironmentId) {
      const result = [];
      for (const { environmentId: id } of yield* names) {
        if (only && only !== id) continue;
        const date = yield* linkDate(id);
        if (!date) continue;
        const copy = yield* store.copy(id);
        if (copy) result.push(copy);
      }
      return result;
    },
    Effect.mapError((e) => cardError("failed", String(e))),
  );
  const connect = Effect.fn("SuperAgent.cardsConnect")(
    function* (id: EnvironmentId) {
      const peer = yield* resolve(id);
      if (!peer.tasks) return yield* cardError("unavailable", "请先更新另一台电脑上的 VibeBoss。");
      // A link's first exchange binds this authenticated session to the sending computer.
      yield* exchange(id);
      return (body: typeof PeerCards.Request.Type) =>
        peer.post(body).pipe(
          Effect.timeout("30 seconds"),
          Effect.mapError((e) => cardError("unreachable", String(e))),
        );
    },
    Effect.mapError((e) => {
      if ("_tag" in e && e._tag === "TaskCardError") return e;
      if ("reason" in e && e.reason === "expired")
        return cardError("forbidden", "电脑关联已过期，请重新关联。");
      if (offline(e)) return cardError("unreachable", "关联电脑不在线。");
      return cardError("unavailable", "detail" in e ? String(e.detail) : String(e));
    }),
  );
  const linked = names.pipe(
    Effect.flatMap((peers) =>
      Effect.filter(peers, (p) => linkDate(p.environmentId).pipe(Effect.map(Boolean))),
    ),
    Effect.mapError((e) => cardError("failed", String(e))),
  );
  const tasks = yield* PeerCards.make(host, runtime, upload, copies, connect, store.copy, linked);
  const receive: Receive = Effect.fn("SuperAgent.receive")(function* (request, session) {
    const { from, to } =
      request.action === "exchange" ? request.copy : "from" in request ? request : request.move;
    if (self !== to || from === self) return yield* Profile.error("conflict", "关联电脑不匹配。");
    yield* bind(session, from, request.action === "exchange");
    if (
      request.action === "memoryRead" ||
      request.action === "cardWithdraw" ||
      request.action === "cardReceipt" ||
      request.action === "cardRun" ||
      request.action === "cardAuto" ||
      request.action === "cardAutoList"
    )
      return yield* tasks.receive(request, session);
    if (request.action === "collect") {
      if (!(yield* linkDate(from))) return yield* Profile.notHost();
      if (request.transfer) {
        yield* moves.accept(from, request.epoch, request.transfer);
        return null;
      }
      return yield* moves.collect(from, request.epoch, !!request.ack);
    }
    if (request.action === "first") {
      if (self >= from || request.host.environmentId !== from || request.host.epoch !== 1)
        return yield* Profile.error("conflict", "首任主机不匹配。");
      return yield* host.agent.reserve(request.host);
    }
    if (request.action !== "exchange") return yield* moves.receive(request);
    const date = yield* linkDate(from);
    yield* store.accept(request.copy, date);
    if (date) yield* moves.recover(from).pipe(Effect.ignore, Effect.forkIn(scope));
    return yield* store.send(from, !!date, request.copy.preferences !== undefined);
  }, Effect.mapError(Profile.failed));
  yield* Effect.acquireRelease(
    Effect.sync(() => endpoints.set(host.stateDir, receive)),
    () =>
      Effect.sync(() => {
        if (endpoints.get(host.stateDir) === receive) endpoints.delete(host.stateDir);
      }),
  );
  const refresh = Effect.gen(function* () {
    const active = yield* names;
    if (!active.length) {
      const current = yield* host.agent.state;
      if (current.host?.environmentId === self && current.hostUncertain)
        yield* host.agent.update((s) => ({ ...s, hostUncertain: false }));
    }
    for (const { environmentId: id } of active)
      if (yield* linkDate(id))
        yield* exchange(id).pipe(Effect.andThen(moves.recover(id)), Effect.ignore);
  }).pipe(Effect.ignore);
  const cards = Effect.gen(function* () {
    const result = [];
    for (const { environmentId: id } of yield* names) {
      if (!(yield* linkDate(id))) continue;
      const copy = yield* store.copy(id);
      if (copy) result.push({ environmentId: id, label: copy.label, cards: copy.cards });
    }
    return result;
  }).pipe(Effect.orElseSucceed(() => []));
  // Only the higher id calls across the link. Neither side waits on its own request.
  const elect = Effect.fn("SuperAgent.elect")(function* (candidate: SuperAgentHost) {
    const lower = yield* Effect.findFirst(yield* names, (n) =>
      n.environmentId < self
        ? linkDate(n.environmentId).pipe(Effect.map(Boolean))
        : Effect.succeed(false),
    ).pipe(Effect.map(Option.getOrUndefined), Effect.mapError(Profile.failed));
    if (!lower) return candidate;
    const to = lower.environmentId;
    return yield* Effect.gen(function* () {
      const { post } = yield* resolve(to);
      const winner = yield* hostReply(
        yield* post({ action: "first", from: self, to, host: candidate }).pipe(
          Effect.timeout("5 seconds"),
        ),
      );
      if (winner.environmentId !== self && winner.environmentId !== to)
        return yield* Profile.error("conflict", "首任主机不匹配。");
      return winner;
    }).pipe(
      Effect.catchIf(
        (e) => offline(e) || e === outdated,
        () => Effect.succeed(candidate),
      ),
      Effect.mapError(Profile.failed),
    );
  });
  const notifyLinked = Effect.gen(function* () {
    if (!(yield* copies()).some((c) => c.notices !== undefined)) {
      yield* store.told;
      return false;
    }
    yield* store.deliver(undefined).pipe(Effect.catch(Effect.logWarning));
    return true;
  }).pipe(Effect.orElseSucceed(() => false));
  host.agent.attach({
    refresh,
    tasks,
    cards,
    names,
    claim: moves.claim,
    elect,
    notifyLinked,
  });
  const changes = Stream.fromPubSub(host.store.changes).pipe(
    Stream.filter((e) => !!(e.agent || e.ids)),
    Stream.map(() => undefined),
  );
  const messages = host.engine.streamDomainEvents.pipe(
    Stream.filter(
      (e) =>
        (e.type === "message.updated" && e.payload.threadId === threadId && !e.payload.streaming) ||
        (e.type === "run.updated" && e.payload.threadId === threadId && !!e.payload.completedAt),
    ),
    Stream.map(() => undefined),
  );
  const connected = (links.connectionChanges ?? Stream.empty).pipe(
    Stream.mapEffect(({ id, online }) => (online ? Effect.void : disconnected(id))),
  );
  yield* Stream.merge(Stream.merge(changes, messages), connected).pipe(
    Stream.debounce("150 millis"),
    Stream.runForEach(() => refresh),
    Effect.forkScoped,
  );
  yield* refresh.pipe(Effect.forkScoped);
  const owners = Effect.fn("SuperAgent.autoOwners")(
    function* (epoch: number) {
      const result = [];
      for (const { environmentId: id } of yield* links.names) {
        if (yield* linkDate(id)) result.push(yield* tasks.automatic(id, epoch));
      }
      return result;
    },
    Effect.mapError((e) => cardError("unavailable", String(e))),
  );
  const tick = runtime ? yield* AutoStart.start(host, runtime.executor, owners) : Effect.void;
  return { ...store, tasks, exchange, refresh, tick };
});
