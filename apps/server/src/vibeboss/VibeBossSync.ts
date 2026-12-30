import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { allowLongUpload } from "../httpResponseErrorGuard.ts";
import { contentLimit, contentTimeout } from "./SyncModel.ts";
import * as Clock from "effect/Clock";
import { compress, gzipType, parseManifest, readManifest } from "./SyncCompression.ts";
import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { DesktopTelemetryReceiver } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { eventStreamResponse } from "../eventStreamResponse.ts";
import { LINK_EXPIRES_AT_HEADER } from "../mcp/McpInvocationContext.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Projects from "../project/ProjectService.ts";
import * as PeerHttp from "./PeerHttpClient.ts";
import { makeEngine, type Engine } from "./SyncEngine.ts";
import { failure } from "./SyncFiles.ts";
import { start } from "./SyncTransport.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  SYNC_DEVICE_LIMIT,
  SYNC_METHODS,
  SyncDeviceLimitError,
  SyncError,
  syncPeer,
  type SyncState,
} from "@t3tools/contracts/vibebossSync";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as SessionStore from "../auth/SessionStore.ts";
import type { makeMobileIngress } from "./MobileIngress.ts";

type Group = Pick<SyncState, "devices" | "links">;

// Count from the server's group, including its own device and offline members.
// The ingress knows the actual route even if the caller reported a direct link.
export function deviceLimit(
  group: Group,
  action:
    | { joining: EnvironmentId }
    | {
        request: HttpServerRequest.HttpServerRequest;
        ingress: ReturnType<typeof makeMobileIngress> | undefined;
        joining?: EnvironmentId;
      },
) {
  const members = new Set(
    group.devices.filter((device) => device.included).map((device) => device.environmentId),
  );
  const count = members.size;
  if (action.joining) members.add(action.joining);
  const managed =
    ("request" in action && action.ingress?.acceptsFree(action.request)) ||
    (action.joining &&
      group.links.some(
        (link) => link.route === "vibeboss" && members.has(link.from) && members.has(link.to),
      ));
  if (managed && members.size > SYNC_DEVICE_LIMIT)
    return new SyncDeviceLimitError({
      count,
      limit: SYNC_DEVICE_LIMIT,
      requestedCount: members.size,
    });
  return null;
}

const unavailable = () => Effect.fail(new SyncError({ reason: "unavailable" }));
export const handlers = {
  [SYNC_METHODS.vibebossSyncGetState]: unavailable,
  [SYNC_METHODS.vibebossSyncSubscribe]: () => Stream.fromEffect(unavailable()),
  [SYNC_METHODS.vibebossSyncCatalog]: unavailable,
  [SYNC_METHODS.vibebossSyncHistory]: unavailable,
  [SYNC_METHODS.vibebossSyncDiff]: unavailable,
  [SYNC_METHODS.vibebossSyncSetEnabled]: unavailable,
  [SYNC_METHODS.vibebossSyncSetContent]: unavailable,
  [SYNC_METHODS.vibebossSyncSetMember]: unavailable,
  [SYNC_METHODS.vibebossSyncSaveProject]: unavailable,
  [SYNC_METHODS.vibebossSyncRestore]: unavailable,
};

export const Runtime = Context.Reference<Engine | undefined>("vibeboss/Sync", {
  defaultValue: () => undefined,
});
export const layer = Layer.effect(
  Runtime,
  Effect.gen(function* () {
    const env = yield* (yield* ServerEnvironment.ServerEnvironment).getDescriptor;
    if (!env.capabilities.linkFileSync) return undefined;
    const desktop = yield* DesktopTelemetryReceiver;
    const ingress = (yield* SessionStore.SessionStore).mobileAccess;
    const engine = yield* makeEngine(
      env,
      yield* Projects.ProjectService,
      (yield* Providers.ProviderRegistry).getProviders,
      {
        status:
          desktop.mobileAccess?.("status").pipe(Effect.orElseSucceed(() => undefined)) ??
          Effect.undefined,
        publicOrigin: () => ingress?.publicOrigin() ?? null,
      },
    );
    yield* start(engine);
    return engine;
  }),
).pipe(Layer.provide(PeerHttp.layer));

const noStore = { "cache-control": "no-store" };
const refuse = (status: number, error: SyncError | SyncDeviceLimitError) =>
  HttpServerResponse.jsonUnsafe(error, { status, headers: noStore });
const json = (value: unknown) => HttpServerResponse.jsonUnsafe(value, { headers: noStore });
const decodeCheck = Schema.decodeUnknownEffect(syncPeer.check.request);
const decodeContent = Schema.decodeUnknownEffect(syncPeer.content.request);
const decodeEvents = Schema.decodeUnknownEffect(syncPeer.events.request);
const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(syncPeer.events.event));

const peerEndpoint = Effect.fn("Sync.peerEndpoint")(
  function* (action: keyof typeof syncPeer, engine: Engine | undefined) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) return refuse(403, failure("permission_denied"));
    if (!engine) return refuse(503, failure("unavailable"));
    const auth = yield* Effect.serviceOption(EnvironmentAuth.EnvironmentAuth);
    const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    if (
      auth._tag === "None" ||
      settings._tag === "None" ||
      settings.value.managedPolicy?.limits?.linkedEnvironments === false
    )
      return refuse(403, failure("policy_disabled"));
    const ingress = (yield* SessionStore.SessionStore).mobileAccess;
    if (
      action === "check" &&
      request.headers.authorization === undefined &&
      ingress?.accepts(request)
    ) {
      const proof = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(2048)),
        Effect.flatMap(decodeCheck),
        Effect.mapError(() => failure("invalid_request")),
      );
      if (proof.action !== "prove") return refuse(401, failure("relink_required"));
      return json(yield* engine.identity.sign(proof, engine.publicOrigin()));
    }
    const verify = auth.value.authenticateMcpClient(request).pipe(Effect.option);
    const session = yield* verify;
    if (session._tag === "None") return refuse(401, failure("relink_required"));
    if (!session.value.peerLink || session.value.access !== "full-access")
      return refuse(403, failure("permission_denied"));
    const { sessionId, linkExpiresAt } = session.value;
    const lineIssue = engine.ingressProblem();
    if (lineIssue && ingress?.accepts(request)) return refuse(503, failure(lineIssue));
    const managed = ingress?.acceptsFree(request) === true;
    if (action !== "check") {
      const error = deviceLimit(engine.state(), { request, ingress });
      if (error) return refuse(409, error);
    }
    const body = request.json.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(contentLimit)),
      Effect.mapError(() => failure("invalid_request")),
    );
    const invalid = () => failure("invalid_request");
    let reply: HttpServerResponse.HttpServerResponse;
    if (action === "check") {
      const gzip = request.headers["content-type"] === gzipType;
      const bytes = yield* readManifest(request.stream, "request");
      const start = yield* Clock.currentTimeMillis;
      const check = yield* parseManifest(bytes, gzip).pipe(
        Effect.flatMap(decodeCheck),
        Effect.mapError(invalid),
        Effect.ensuring(
          Effect.gen(function* () {
            yield* Effect.annotateCurrentSpan(
              "sync.parseMs",
              (yield* Clock.currentTimeMillis) - start,
            );
          }),
        ),
      );
      if (check.action !== "exchange") return refuse(400, failure("invalid_request"));
      const { inventory } = yield* engine.handleCheck(
        check.inventory,
        managed ? "vibeboss" : ingress?.accepts(request) ? "custom" : "direct",
        managed,
        sessionId,
      );
      const payload = { action: "exchange", inventory };
      reply = gzip
        ? HttpServerResponse.uint8Array(yield* compress(payload), {
            contentType: gzipType,
            headers: noStore,
          })
        : json(payload);
    } else if (action === "content") {
      // Node otherwise terminates an active upload after five minutes. Only
      // authenticated content requests use the size-based limit and idle guard.
      allowLongUpload(NodeHttpServerRequest.toIncomingMessage(request));
      const bytes = Number(request.headers["content-length"] ?? contentLimit);
      const data = yield* body.pipe(
        Effect.timeout(contentTimeout(bytes)),
        Effect.mapError(invalid),
      );
      const transfer = yield* decodeContent(data).pipe(Effect.mapError(invalid));
      reply = json(yield* engine.transfer(transfer, sessionId));
    } else {
      const params = yield* decodeEvents(yield* body).pipe(Effect.mapError(invalid));
      const events = yield* engine.events(params, sessionId);
      const revoked = verify.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("30 seconds"),
          until: (c) =>
            c._tag === "None" ||
            !c.value.peerLink ||
            c.value.access !== "full-access" ||
            !!deviceLimit(engine.state(), { request, ingress }),
        }),
      );
      reply = eventStreamResponse(events.pipe(Stream.interruptWhen(revoked)), encodeEvent);
    }
    return linkExpiresAt
      ? HttpServerResponse.setHeader(
          reply,
          LINK_EXPIRES_AT_HEADER,
          DateTime.formatIso(linkExpiresAt),
        )
      : reply;
  },
  Effect.catch((error) =>
    Effect.succeed(
      refuse(
        error._tag === "SyncDeviceLimitError" || error.reason === "version_conflict" ? 409 : 400,
        error,
      ),
    ),
  ),
);

// Like the WebSocket handlers, capture the server's runtime while building the
// routes. The layer providing it is local to registration, not each request.
export const http = HttpRouter.addAll(
  Effect.map(Runtime, (engine) =>
    (["check", "content", "events"] as const).map((action) =>
      HttpRouter.route("POST", syncPeer[action].path, peerEndpoint(action, engine)),
    ),
  ),
);
