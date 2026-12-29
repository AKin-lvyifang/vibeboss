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

const unavailable = () => Effect.fail(new SyncError({ reason: "not_enabled" }));
const readState: () => Effect.Effect<SyncState, SyncError> = unavailable;

export const handlers = {
  [SYNC_METHODS.vibebossSyncGetState]: readState,
  [SYNC_METHODS.vibebossSyncSubscribe]: () => Stream.fromEffect(readState()),
  [SYNC_METHODS.vibebossSyncCatalog]: unavailable,
  [SYNC_METHODS.vibebossSyncHistory]: unavailable,
  [SYNC_METHODS.vibebossSyncDiff]: unavailable,
  [SYNC_METHODS.vibebossSyncSetEnabled]: unavailable,
  [SYNC_METHODS.vibebossSyncSetContent]: unavailable,
  [SYNC_METHODS.vibebossSyncSetMember]: Effect.fn("VibeBossSync.setMember")(function* (input: {
    environmentId: EnvironmentId;
    included: boolean;
  }) {
    if (input.included) {
      const error = deviceLimit(yield* readState(), { joining: input.environmentId });
      if (error) return yield* error;
    }
    return yield* unavailable();
  }),
  [SYNC_METHODS.vibebossSyncSaveProject]: unavailable,
  [SYNC_METHODS.vibebossSyncRestore]: unavailable,
};

const refuse = (status: number, error: SyncError | SyncDeviceLimitError) =>
  HttpServerResponse.jsonUnsafe(error, { status, headers: { "cache-control": "no-store" } });

// Fail closed before reading the body or a link credential until the sync engine is installed.
const peerEndpoint = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined)
    return refuse(403, new SyncError({ reason: "permission_denied" }));
  const state = yield* Effect.result(readState());
  if (state._tag === "Failure") return refuse(503, state.failure);
  const ingress = (yield* SessionStore.SessionStore).mobileAccess;
  const error = deviceLimit(state.success, { request, ingress });
  return error ? refuse(409, error) : refuse(503, new SyncError({ reason: "not_enabled" }));
});

export const http = Layer.mergeAll(
  HttpRouter.add("POST", syncPeer.check.path, peerEndpoint),
  HttpRouter.add("POST", syncPeer.content.path, peerEndpoint),
  HttpRouter.add("POST", syncPeer.events.path, peerEndpoint),
);
