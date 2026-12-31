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
  Move.Request,
]);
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

export const start = Effect.fn("SuperAgent.peer")(function* (host: Replica.Local) {
  const links = yield* PeerLinks;
  const sql = yield* SqlClient.SqlClient;
  const client = yield* PeerHttpClient;
  const bind = bindPeerSession(sql);
  const store = yield* Replica.make(host);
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
  const skip = new Set<EnvironmentId>();
  const silent = new Set<EnvironmentId>();
  const offline = (e: unknown) =>
    isLinkedPeerSilent(e) || Cause.isTimeoutError(e) || HttpClientError.isHttpClientError(e);
  const invalidate = (id: EnvironmentId) =>
    sql`UPDATE vibeboss_super_agent_peer SET linked_at=NULL WHERE peer=${id}`;
  const disconnected = Effect.fn("SuperAgent.disconnected")(
    function* (id: EnvironmentId) {
      silent.add(id);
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
  const resolve = Effect.fn("SuperAgent.resolve")(function* (id: EnvironmentId) {
    const target = yield* links.resolve(id, true).pipe(
      Effect.tapError((e) => {
        if (e.reason !== "incompatible" && e.reason !== "expired" && e.reason !== "unknown_link")
          return Effect.void;
        skip.add(id);
        return invalidate(id);
      }),
    );
    if (!target.capabilities.linkSuperAgentV1 || target.link.access !== "full-access") {
      skip.add(id);
      yield* invalidate(id);
      return yield* Profile.error(
        "unavailable",
        target.link.access !== "full-access"
          ? "请先关联为完全访问。"
          : "请先更新另一台电脑上的 VibeBoss。",
      );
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
    return { link: target.link, post };
  });
  const send = Effect.fn("SuperAgent.sendMove")(function* (request: typeof Move.Request.Type) {
    const peer = yield* resolve(request.move.to).pipe(Effect.timeout("5 seconds"));
    const data = yield* peer
      .post(request)
      .pipe(Effect.timeout(request.action === "prepare" ? "135 seconds" : "10 seconds"));
    return yield* moveReply(data);
  }, Effect.mapError(Profile.failed));
  const exchange = Effect.fn("SuperAgent.exchange")(
    function* (id: EnvironmentId) {
      const { post, link } = yield* resolve(id);
      const incoming = yield* reply(
        yield* post({ action: "exchange", copy: yield* store.send(id, true) }),
      );
      if (incoming.from !== id) return yield* Profile.error("conflict", "关联电脑不匹配。");
      yield* store.accept(incoming, DateTime.formatIso(link.linkedAt));
      silent.delete(id);
      return incoming;
    },
    Effect.timeout("5 seconds"),
    (effect, id) =>
      effect.pipe(Effect.tapError((e) => (offline(e) ? disconnected(id) : Effect.void))),
  );
  const probe = Effect.fn("SuperAgent.probe")(function* (peer: EnvironmentId, takeover: boolean) {
    const linked = yield* linkDate(peer);
    if (!linked)
      return yield* Profile.error("unavailable", "关联已失效，请重新关联并允许完全访问。");
    if (skip.has(peer))
      return yield* Profile.error("unavailable", "请先更新另一台电脑上的 VibeBoss。");
    const result = yield* exchange(peer).pipe(Effect.result);
    if (result._tag === "Success") return { copy: result.success, offline: false };
    if (!offline(result.failure)) return yield* Profile.failed(result.failure);
    if (!takeover) return yield* Profile.error("unavailable", "主机不在线，无法手动切换。");
    const copy = yield* store.copy(peer);
    if (!copy?.snapshot) return yield* Profile.error("unavailable", "没有主机副本，请先连接主机。");
    if (!copy.reverse) return yield* Profile.error("unavailable", "断网接手需要两台电脑双向关联。");
    const [valid] =
      yield* sql`SELECT 1 FROM vibeboss_super_agent_peer WHERE peer=${peer} AND linked_at=${linked}`;
    if (!valid || (yield* linkDate(peer)) !== linked)
      return yield* Profile.error("unavailable", "关联已变化，请先连接主机更新副本。");
    return { copy, offline: true };
  }, Effect.mapError(Profile.failed));
  const moves = yield* Move.make(host, store, send, probe);
  const receive: Receive = Effect.fn("SuperAgent.receive")(function* (request, session) {
    const { from, to } =
      request.action === "exchange"
        ? request.copy
        : request.action === "first"
          ? request
          : request.move;
    if (self !== to || from === self) return yield* Profile.error("conflict", "关联电脑不匹配。");
    yield* bind(session, from, request.action === "exchange");
    if (request.action === "first") {
      if (self >= from || request.host.environmentId !== from || request.host.epoch !== 1)
        return yield* Profile.error("conflict", "首任主机不匹配。");
      return yield* host.agent.reserve(request.host);
    }
    if (request.action !== "exchange") return yield* moves.receive(request);
    silent.delete(from);
    skip.delete(from);
    const date = yield* linkDate(from);
    yield* store.accept(request.copy, date);
    return yield* store.send(from, !!date);
  }, Effect.mapError(Profile.failed));
  yield* Effect.acquireRelease(
    Effect.sync(() => endpoints.set(host.stateDir, receive)),
    () =>
      Effect.sync(() => {
        if (endpoints.get(host.stateDir) === receive) endpoints.delete(host.stateDir);
      }),
  );
  const names = links.names.pipe(Effect.orElseSucceed(() => []));
  const sync = Effect.fn("SuperAgent.sync")(function* (force: boolean) {
    for (const { environmentId: id } of yield* names)
      if (!skip.has(id) && (force || !silent.has(id)))
        yield* exchange(id).pipe(Effect.andThen(moves.recover(id)), Effect.ignore);
  });
  const refresh = sync(true);
  const cards = Effect.gen(function* () {
    const result = [];
    for (const { environmentId: id } of yield* names) {
      if (!(yield* linkDate(id))) continue;
      const copy = yield* store.copy(id);
      if (copy) result.push({ label: copy.label, cards: copy.cards });
    }
    return result;
  }).pipe(Effect.orElseSucceed(() => []));
  // Only the higher id calls across the link. Neither side waits on its own request.
  const elect = Effect.fn("SuperAgent.elect")(function* (candidate: SuperAgentHost) {
    const lower = (yield* names).find((n) => n.environmentId < self);
    if (!lower || skip.has(lower.environmentId) || silent.has(lower.environmentId))
      return candidate;
    const to = lower.environmentId;
    return yield* Effect.gen(function* () {
      const { post } = yield* resolve(to);
      const winner = yield* hostReply(
        yield* post({ action: "first", from: self, to, host: candidate }),
      );
      if (winner.environmentId !== self && winner.environmentId !== to)
        return yield* Profile.error("conflict", "首任主机不匹配。");
      return winner;
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.catchIf(offline, () => Effect.succeed(candidate)),
      Effect.mapError(Profile.failed),
    );
  });
  host.agent.attach({ refresh, cards, claim: moves.claim, elect });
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
    Stream.mapEffect(({ id, online }) => {
      if (!online) return disconnected(id);
      skip.delete(id);
      silent.delete(id);
      return Effect.void;
    }),
  );
  yield* Stream.merge(Stream.merge(changes, messages), connected).pipe(
    Stream.debounce("150 millis"),
    Stream.runForEach(() => sync(false)),
    Effect.forkScoped,
  );
  yield* refresh.pipe(Effect.forkScoped);
  return { ...store, exchange, refresh };
});
