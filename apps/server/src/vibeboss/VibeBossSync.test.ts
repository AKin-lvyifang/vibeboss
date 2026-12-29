import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { AuthSettingsWriteScope, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { SYNC_DEVICE_LIMIT, SYNC_METHODS, syncPeer } from "@t3tools/contracts/vibebossSync";
import { syncExamples } from "@t3tools/contracts/vibebossSync.examples";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { makeMobileIngress } from "./MobileIngress.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { syncPreviewEnabled } from "./SyncPreview.ts";
import * as Sync from "./VibeBossSync.ts";

it("keeps an offline seat, releases a disconnected seat and checks the incoming managed route", () => {
  const ingress = makeMobileIngress();
  const host = "vb-" + "a".repeat(32) + ".tunnel.test";
  ingress.update(1, host, true);
  const requestAt = (domain: string) => ({
    request: HttpServerRequest.fromWeb(
      new Request("https://" + domain + syncPeer.check.path, {
        method: "POST",
        headers: { host: domain, "x-forwarded-proto": "https" },
      }),
    ),
    ingress,
  });
  const incoming = requestAt(host);
  const four = syncExamples.scenario("device_limit");
  const fourth = four.devices[3]!.environmentId;
  const three = {
    devices: syncExamples
      .scenario("at_limit")
      .devices.map((device, i) => ({ ...device, online: i !== 2 })),
    links: four.links,
  };
  expect(Sync.deviceLimit(three, { joining: fourth })).toMatchObject({
    _tag: "SyncDeviceLimitError",
    count: 3,
    requestedCount: 4,
    limit: SYNC_DEVICE_LIMIT,
  });
  expect(Sync.deviceLimit(three, incoming)).toBeNull();
  const afterLeaving = three.devices.map((device, i) => ({ ...device, included: i !== 2 }));
  expect(Sync.deviceLimit({ ...three, devices: afterLeaving }, { joining: fourth })).toBeNull();
  const direct = four.links.map((link) => ({ ...link, route: "direct" as const }));
  expect(Sync.deviceLimit({ ...three, links: direct }, { joining: fourth })).toBeNull();
  expect(Sync.deviceLimit({ ...three, links: direct }, { ...incoming, joining: fourth })).toEqual(
    syncExamples.joinError,
  );
  expect(Sync.deviceLimit({ ...four, links: direct }, incoming)).toMatchObject({
    _tag: "SyncDeviceLimitError",
    count: 4,
  });
  ingress.update(2, "owned.example.org", false);
  expect(Sync.deviceLimit(four, requestAt("owned.example.org"))).toBeNull();
  const custom = four.links.map((link) => ({ ...link, route: "custom" as const }));
  expect(Sync.deviceLimit({ ...three, links: custom }, { joining: fourth })).toBeNull();
});

it.effect("only advertises the preview with both a development URL and the server flag", () =>
  Effect.gen(function* () {
    const dev = new URL("http://localhost");
    const enabled = ConfigProvider.layer(
      ConfigProvider.fromUnknown({ VIBEBOSS_DEVICE_FILE_SYNC: "1" }),
    );
    expect(yield* syncPreviewEnabled(dev).pipe(Effect.provide(enabled))).toBe(true);
    expect(yield* syncPreviewEnabled(undefined).pipe(Effect.provide(enabled))).toBe(false);
    expect(
      yield* syncPreviewEnabled(dev).pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
      ),
    ).toBe(false);
  }),
);

it.effect(
  "rejects partial grants and reports disabled reads, streams and writes without modifying settings",
  () =>
    Effect.gen(function* () {
      const selected = new Set<string>(Object.values(SYNC_METHODS));
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (
            tag,
          ): tag is Exclude<
            keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
            keyof typeof Sync.handlers
          > => !selected.has(tag),
        ),
      );
      for (const scopes of [[AuthSettingsWriteScope] as const, AuthStandardClientScopes]) {
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(Layer.merge(group.toLayer(Sync.handlers), RpcAuthorization.layer(scopes))),
        );
        const failure =
          scopes === AuthStandardClientScopes
            ? { _tag: "SyncError", reason: "unavailable" }
            : { _tag: "EnvironmentAuthorizationError" };
        expect(yield* Effect.flip(client[WS_METHODS.vibebossSyncGetState]({}))).toMatchObject(
          failure,
        );
        expect(
          yield* Effect.flip(Stream.runHead(client[WS_METHODS.vibebossSyncSubscribe]({}))),
        ).toMatchObject(failure);
        expect(
          yield* Effect.flip(
            client[WS_METHODS.vibebossSyncSetMember]({
              environmentId: syncExamples.state.environmentId,
              included: true,
              expectedVersion: "v1",
            }),
          ),
        ).toMatchObject(failure);
      }
    }),
);

it("does not consume peer payloads or issue a success response before the engine is enabled", async () => {
  const store = SessionStore.layer.pipe(
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "sync-api-" })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const routes = Sync.http.pipe(Layer.provideMerge(store));
  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
  try {
    for (const { path } of Object.values(syncPeer)) {
      const request = new Request("https://peer.example" + path, {
        method: "POST",
        body: "unread",
      });
      const response = await handler(request);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ _tag: "SyncError", reason: "unavailable" });
      expect(request.bodyUsed).toBe(false);
      const browser = await handler(
        new Request(request.url, { method: "POST", headers: { origin: "https://peer.example" } }),
      );
      expect(browser.status).toBe(403);
    }
  } finally {
    await dispose();
  }
});
