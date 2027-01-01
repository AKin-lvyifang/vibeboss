import { compress, gzipType, parseManifest, readManifest } from "./SyncCompression.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  SyncDeviceLimitError,
  SyncError,
  syncPeer,
  type SyncIssue,
} from "@t3tools/contracts/vibebossSync";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Sse from "effect/encoding/Sse";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { LINK_EXPIRES_AT_HEADER } from "../mcp/McpInvocationContext.ts";
import * as PeerHttp from "./PeerHttpClient.ts";
import type { Engine } from "./SyncEngine.ts";
import { transferOrder } from "./SyncSkillMerge.ts";
import { transferable } from "./SyncLimits.ts";
import { failure } from "./SyncFiles.ts";
import {
  contentTimeout,
  itemKey,
  routeFor,
  compareVersions,
  sameVersion,
  type Entry,
  type Session,
  type Transfer,
} from "./SyncModel.ts";

const decodeCheck = Schema.decodeUnknownEffect(syncPeer.check.reply);
const decodeContent = Schema.decodeUnknownEffect(syncPeer.content.reply);
const decodeRefusal = Schema.decodeUnknownOption(syncPeer.content.error);
const isLimit = Schema.is(SyncDeviceLimitError);
const isFailure = Schema.is(SyncError);
const isLinkError = Schema.is(PeerLinkError);
function reason(environmentId: EnvironmentId, error: unknown): SyncIssue {
  if (isLimit(error))
    return { reason: "device_limit", count: error.requestedCount, limit: error.limit };
  if (isFailure(error)) {
    switch (error.reason) {
      case "login_required":
      case "subscription_required":
      case "subscription_expired":
      case "custom_tunnel_failed":
      case "line_offline":
      case "switch_to_custom":
      case "device_mismatch":
      case "identity_mismatch":
      case "permission_denied":
      case "update_required":
      case "policy_disabled":
      case "relink_required":
      case "folder_missing":
      case "read_failed":
      case "backup_failed":
      case "write_failed":
        return { reason: error.reason, environmentId };
    }
  }
  if (isLinkError(error)) {
    if (error.reason === "incompatible") return { reason: "update_required", environmentId };
    if (error.reason === "disabled") return { reason: "policy_disabled", environmentId };
    if (error.reason === "expired" || error.reason === "unknown_link")
      return { reason: "relink_required", environmentId };
  }
  return { reason: "waiting_online", environmentId };
}
export const confirmedOrigin = (engine: Engine, client: PeerHttp.PeerHttpClient["Service"]) => {
  const prove = (proof: Extract<typeof syncPeer.check.request.Type, { action: "prove" }>) =>
    HttpClient.withScope(client)
      .execute(
        HttpClientRequest.post(proof.origin + syncPeer.check.path).pipe(
          HttpClientRequest.bodyJsonUnsafe(proof),
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          response.status === 200 ? response.json : Effect.succeed(null),
        ),
        Effect.timeout("5 seconds"),
        Effect.scoped,
        Effect.orElseSucceed(() => null),
      );
  return {
    prove,
    verified: (peer: EnvironmentId, at: DateTime.Utc) =>
      engine.identity.resolve(peer, DateTime.formatIso(at), prove),
  };
};
export const makeTransport = Effect.fn("Sync.makeTransport")(function* (engine: Engine) {
  const links = yield* PeerLinks.PeerLinks;
  const client = yield* PeerHttp.PeerHttpClient;
  const { prove, verified } = confirmedOrigin(engine, client);
  const open = Effect.fn("Sync.open")(function* (peer: EnvironmentId) {
    const target = yield* links.resolve(peer, true, (at) => verified(peer, at));
    if (!target.capabilities.linkFileSync) return yield* failure("update_required");
    if (target.link.access !== "full-access") return yield* failure("permission_denied");
    const route = routeFor(target.url);
    const post = Effect.fn("Sync.post")(function* (path: string, body: unknown, timeout = 30_000) {
      const gzip = path === syncPeer.check.path && target.capabilities.linkFileSyncGzip;
      const request = HttpClientRequest.post(target.url + path).pipe(
        HttpClientRequest.setHeader("authorization", "Bearer " + target.token),
        gzip
          ? HttpClientRequest.bodyUint8Array(yield* compress(body), gzipType)
          : HttpClientRequest.bodyJsonUnsafe(body),
      );
      const response = yield* HttpClient.withScope(client)
        .execute(request)
        .pipe(Effect.timeout(timeout));
      if (response.status !== 200) {
        const decoded = yield* response.json.pipe(
          Effect.timeout("5 seconds"),
          Effect.map(decodeRefusal),
          Effect.orElseSucceed(() => Option.none()),
        );
        if (Option.isSome(decoded)) return yield* decoded.value;
        if (response.status === 401) return yield* failure("relink_required");
        if (response.status === 403) return yield* failure("permission_denied");
        if (path !== syncPeer.content.path) return yield* failure("unavailable");
        // The peer sent no protocol error. Treat an intermediary's response
        // like a broken connection, without guessing which status it will use.
        return yield* new HttpClientError.HttpClientError({
          reason: new HttpClientError.StatusCodeError({ request, response }),
        });
      }
      const renewed = Option.flatMap(
        Option.fromNullishOr(response.headers[LINK_EXPIRES_AT_HEADER]),
        DateTime.make,
      );
      if (Option.isSome(renewed)) yield* links.recordExpiry(peer, renewed.value);
      return response;
    });
    const read = Effect.fn("Sync.postJson")(function* (
      path: string,
      payload: unknown,
      timeout = 30_000,
    ) {
      const response = yield* post(path, payload, timeout);
      if (path === syncPeer.check.path && response.headers["content-type"] === gzipType)
        return yield* parseManifest(yield* readManifest(response.stream, "response"), true);
      return yield* response.json.pipe(Effect.timeout(timeout));
    }, Effect.scoped);
    const changed = failure("stale_join");
    const sessionChanged = (sent: Session) => {
      const current = engine.session(peer);
      return (
        current.groupId !== sent.groupId ||
        current.sender.joinId !== sent.sender.joinId ||
        current.receiver.joinId !== sent.receiver.joinId
      );
    };
    const content = (payload: Transfer) => {
      const { item, sizeBytes } = payload.entry;
      const bytes = item.kind === "skill" ? Math.ceil(sizeBytes / 3) * 4 : sizeBytes;
      const cancelled = engine.connectionSignals.pipe(
        Stream.filter(() => sessionChanged(payload)),
        Stream.runHead,
        Effect.andThen(Effect.fail(changed)),
      );
      return read(syncPeer.content.path, payload, contentTimeout(bytes)).pipe(
        Effect.flatMap(decodeContent),
        Effect.raceFirst(cancelled),
      );
    };
    const stale = (error: unknown) =>
      isFailure(error) && error.reason === "version_conflict" && engine.sharing(peer);
    const check = Effect.fnUntraced(function* (
      last: boolean,
      lineFailures: Map<string, SyncIssue>,
    ) {
      const inventory = yield* engine.offer(peer);
      const reply = yield* decodeCheck(
        yield* read(syncPeer.check.path, { action: "exchange", inventory }),
      );
      if (reply.action !== "exchange" || reply.inventory.environmentId !== peer)
        return yield* failure("identity_mismatch");
      const remote = reply.inventory;
      yield* engine.identity.learn(remote, DateTime.formatIso(target.link.linkedAt), prove);
      const { inventory: local, waiting } = yield* engine.handleCheck(
        remote,
        route,
        route === "vibeboss",
      );
      if (
        !local.group?.enabled ||
        remote.group?.groupId !== local.group.groupId ||
        !sameVersion(local.group.version, remote.group.version) ||
        !local.merge?.ready?.includes(peer) ||
        !remote.merge?.ready?.includes(local.environmentId) ||
        !remote.group.members.every((m) => remote.merge?.ready?.includes(m.environmentId)) ||
        !local.group.members.every((m) => local.merge?.ready?.includes(m.environmentId))
      )
        return;
      // The first acknowledgement can unlock the local manifest. The peer has
      // not seen our versions yet. Give it the next full check before uploading
      // identical bytes. Older peers still get the normal version comparison then.
      const offered = local.group.members.every((m) =>
        inventory.merge?.ready?.includes(m.environmentId),
      );
      const session = engine.session(peer);
      const ours = new Map(local.entries.map((e) => [itemKey(e), e]));
      const theirs = new Map(remote.entries.map((e) => [itemKey(e), e]));
      const canSync = transferable([...local.scopes, ...remote.scopes]);
      const failed = new Map(lineFailures);
      let environmentId = local.environmentId;
      let consecutiveFailures = 0;
      const markerKept = (sent: Entry, written: Entry) =>
        sent.item.kind === "skill" &&
        sent.item.path === "SKILL.md" &&
        !sent.digest &&
        written.digest;
      const transfer = Effect.fnUntraced(function* (
        key: string,
        a: Entry | undefined,
        b: Entry | undefined,
      ) {
        const order = a && b ? compareVersions(a.version, b.version) : null;
        if (b && (!a || order?.remote || order?.concurrent)) {
          environmentId = peer;
          const result = yield* content({ ...session, action: "read", entry: b });
          if (
            result.action !== "read" ||
            itemKey(result.entry) !== key ||
            result.entry.digest !== b.digest
          )
            return yield* failure("digest_mismatch");
          environmentId = local.environmentId;
          const written = yield* engine.transfer({
            ...session,
            action: "write",
            entry: b,
            content: result.content,
          });
          if (markerKept(b, written.entry)) return yield* failure("version_conflict");
        } else if (a) {
          environmentId = local.environmentId;
          const result = yield* engine.transfer({ ...session, action: "read", entry: a });
          if (result.action === "read") {
            environmentId = peer;
            const written = yield* content({
              ...session,
              action: "write",
              entry: a,
              content: result.content,
            });
            if (markerKept(a, written.entry)) return yield* failure("version_conflict");
          }
        }
      });
      for (const key of transferOrder(ours, theirs)) {
        const a = ours.get(key),
          b = theirs.get(key);
        const entry = (a ?? b)!;
        if (!canSync(entry) || waiting?.has(entry.scopeId) || engine.blocked(peer, entry.scopeId))
          continue;
        if (a && b && sameVersion(a.version, b.version)) continue;
        if (!offered && a && b && a.scopeJoinId === b.scopeJoinId && a.digest === b.digest)
          continue;
        if (failed.has(entry.scopeId)) continue;
        const result = yield* transfer(key, a, b).pipe(Effect.result);
        if (sessionChanged(session)) return yield* changed;
        if (result._tag === "Success") {
          consecutiveFailures = 0;
          continue;
        }
        const error = result.failure;
        const { item, scopeId } = entry;
        const issue: SyncIssue = {
          reason: "read_failed",
          environmentId,
          ...(item.kind === "skill" ? { skillId: item.skillId } : { pairId: scopeId }),
        };
        // The failed scope is skipped for this entire exchange, including stale
        // manifest retries. A second failure without progress means the link is down.
        if (
          entry.item.kind === "skill" &&
          (Cause.isTimeoutError(error) || HttpClientError.isHttpClientError(error))
        ) {
          if (++consecutiveFailures === 2) return yield* error;
          lineFailures.set(scopeId, issue);
          failed.set(scopeId, issue);
          continue;
        }
        if (!isFailure(error)) return yield* error;
        if (entry.item.kind !== "skill" && entry.item.kind !== "projectMemory") {
          if (!["version_conflict", "read_failed", "write_failed"].includes(error.reason))
            return yield* error;
          const reason = error.reason === "write_failed" ? "write_failed" : "read_failed";
          failed.set(reason + ":" + environmentId, { reason, environmentId });
          continue;
        }
        if (
          ![
            "invalid_scope",
            "version_conflict",
            "folder_missing",
            "read_failed",
            "write_failed",
          ].includes(error.reason)
        )
          return yield* error;
        failed.set(scopeId, issue);
      }
      // Retry from fresh manifests. Do not retry the same stale file or
      // discard progress on the other skills in this exchange.
      if (failed.size > lineFailures.size && !last) return yield* failure("version_conflict");
      yield* engine.reportTransfers(peer, [...failed.values()]);
    });
    const exchange = Effect.suspend(() => {
      const retries = 3;
      let attempt = 0;
      const lineFailures = new Map<string, SyncIssue>();
      return Effect.gen(function* () {
        const sent = engine.session(peer);
        const result = yield* Effect.result(check(attempt++ === retries, lineFailures));
        if (sessionChanged(sent)) return yield* changed;
        if (result._tag === "Failure") return yield* result.failure;
      }).pipe(
        Effect.retry({ while: stale, times: retries, schedule: Schedule.spaced("100 millis") }),
        Effect.catchIf(stale, () => engine.rescan(true)),
      );
    });
    return {
      post,
      exchange: exchange.pipe(Effect.retry({ while: (e) => e === changed })),
      linkedAt: target.link.linkedAt,
    };
  });
  const connected = Effect.fn("Sync.connected")(function* (peer: EnvironmentId) {
    const remote = yield* open(peer);
    if (!engine.wantsConnection(peer)) return;
    yield* engine.reconnect;
    yield* remote.exchange;
    let sharing = engine.sharing(peer);
    const session = engine.session(peer);
    const response = yield* remote.post(syncPeer.events.path, session);
    const events = response.stream.pipe(
      Stream.timeoutOrElse({
        duration: "75 seconds",
        orElse: () => Stream.fail(failure("unavailable")),
      }),
      Stream.decodeText,
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.map(() => true),
    );
    yield* Stream.merge(events, engine.connectionSignals.pipe(Stream.map(() => false)), {
      haltStrategy: "left",
    }).pipe(
      Stream.debounce("30 millis"),
      Stream.takeUntil(() => !engine.wantsConnection(peer)),
      Stream.runForEach(() =>
        Effect.gen(function* () {
          // Finish an existing session with its stop/removal revision. Closing
          // a page used only for discovery needs no further network request.
          if (!sharing && !engine.wantsConnection(peer)) return;
          const current = yield* links.get(peer);
          if (
            current._tag === "None" ||
            current.value.access !== "full-access" ||
            !DateTime.Equivalence(current.value.linkedAt, remote.linkedAt) ||
            DateTime.isLessThanOrEqualTo(current.value.expiresAt, yield* DateTime.now)
          )
            return yield* failure("relink_required");
          yield* remote.exchange;
          sharing = engine.sharing(peer);
        }),
      ),
    );
  }, Effect.scoped);
  const connect = Effect.fn("Sync.connect")(
    function* (peer: EnvironmentId) {
      if (!engine.wantsConnection(peer))
        yield* engine.connectionSignals.pipe(
          Stream.filter(() => engine.wantsConnection(peer)),
          Stream.runHead,
        );
      const result = yield* Effect.result(connected(peer));
      const error = result._tag === "Failure" ? result.failure : null;
      yield* engine.disconnect(peer, reason(peer, error)).pipe(Effect.ignore);
      if (
        isFailure(error) &&
        (error.reason === "version_conflict" ||
          error.reason === "folder_missing" ||
          error.reason === "read_failed")
      )
        yield* engine.rescan(true).pipe(Effect.ignore);
      yield* Effect.sleep("3 seconds");
    },
    (effect) => Effect.forever(effect),
  );
  return { open, connect };
});
export const start = Effect.fn("Sync.start")(function* (engine: Engine) {
  const links = yield* PeerLinks.PeerLinks;
  const { connect } = yield* makeTransport(engine);
  const lifetime = yield* Effect.scope;
  const peers = new Map<EnvironmentId, Fiber.Fiber<void>>();
  let lastDiscovery = yield* Clock.currentTimeMillis;
  const discover = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (now - lastDiscovery > 30000) yield* engine.reconnect;
    lastDiscovery = now;
    if (links.disabled) return;
    yield* engine.refreshLine;
    const names = yield* links.names;
    yield* engine.discover(names);
    for (const [env, fiber] of peers)
      if (!names.some((n) => n.environmentId === env)) {
        yield* Fiber.interrupt(fiber);
        peers.delete(env);
      }
    for (const { environmentId } of names)
      if (!peers.has(environmentId)) {
        peers.set(environmentId, yield* connect(environmentId).pipe(Effect.forkIn(lifetime)));
      }
  });
  yield* engine.watch.pipe(Effect.forkScoped);
  yield* discover.pipe(
    Effect.ignore,
    Effect.repeat(Schedule.spaced("10 seconds")),
    Effect.forkScoped,
  );
  yield* Effect.sleep("10 minutes").pipe(
    Effect.andThen(engine.refreshAll),
    Effect.ignore,
    Effect.forever,
    Effect.forkScoped,
  );
});
