// oxlint-disable effecttsgo/node-builtin-import -- exercise localhost HTTPS and the actual CONNECT tunnel.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, EnvironmentHttpApi, ThreadId } from "@t3tools/contracts";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import webPush from "web-push";
import { vi } from "vite-plus/test";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as AuthHttp from "../../auth/http.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { loadUndici } from "../../outboundHttp.ts";
import * as WebPush from "./WebPush.ts";
import * as PushHttp from "./http.ts";

// Non-secret, self-signed fixture trusted only by the test proxy client.
const key = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgWgMDxhf3j/+ajllr
4SULheb+SxfY5SX/Z/gqapuiJAqhRANCAAQ3xE1B3tPxAbtx9aEk91Ofq4BZ2xr4
ThpgMP8RPm/0tmhRMBUjS3HS5qwtrVtzhzbPLlzlJ93jr7znATcS9xRv
-----END PRIVATE KEY-----`;
const cert = `-----BEGIN CERTIFICATE-----
MIIBvTCCAWKgAwIBAgIUV22QqAOfeFGO3UWFiFO88R/i8zswCgYIKoZIzj0EAwIw
ITEfMB0GA1UEAwwWZml4dHVyZS5wdXNoLmFwcGxlLmNvbTAgFw0yMDAxMDEwMDAw
MDBaGA8yMTI2MDEwMTAwMDAwMFowITEfMB0GA1UEAwwWZml4dHVyZS5wdXNoLmFw
cGxlLmNvbTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABDfETUHe0/EBu3H1oST3
U5+rgFnbGvhOGmAw/xE+b/S2aFEwFSNLcdLmrC2tW3OHNs8uXOUn3eOvvOcBNxL3
FG+jdjB0MB0GA1UdDgQWBBSEWhrm2rZY2U/a2Ex7jul9JlZAVDAfBgNVHSMEGDAW
gBSEWhrm2rZY2U/a2Ex7jul9JlZAVDAPBgNVHRMBAf8EBTADAQH/MCEGA1UdEQQa
MBiCFmZpeHR1cmUucHVzaC5hcHBsZS5jb20wCgYIKoZIzj0EAwIDSQAwRgIhALD4
IgH5PRzjMco7rB29B0eYalUbuMtdzHbBnldIS8bTAiEAxGgFiXTtW7JQusdySINB
8EJF5Ni7W4VPu7EWYz1LDAE=
-----END CERTIFICATE-----`;

const endpoint = "https://fixture.push.apple.com/abc";
const subscription = {
  endpoint,
  keys: { p256dh: webPush.generateVAPIDKeys().publicKey, auth: "AAAAAAAAAAAAAAAAAAAAAA" },
};
const alert: WebPush.Alert = {
  threadId: ThreadId.make("thread"),
  environmentId: EnvironmentId.make("env"),
  kind: "completed",
  body: "会话",
  at: 0,
};
const listen = async (server: NodeNet.Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as NodeNet.AddressInfo).port;
};

const fakePush = Effect.gen(function* () {
  const undici = loadUndici();
  const original = undici.getGlobalDispatcher();
  const requests: Array<{
    headers: NodeHttp.IncomingHttpHeaders;
    data: Buffer;
    url: string | undefined;
  }> = [];
  const connections: string[] = [];
  const state = { status: 201, deny: false };
  const server = NodeHttps.createServer({ key, cert }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      requests.push({ headers: req.headers, data: Buffer.concat(chunks), url: req.url });
      res.writeHead(state.status, { connection: "close", location: endpoint + "/redirect" });
      res.end();
    });
  });
  const port = yield* Effect.promise(() => listen(server));
  const proxy = NodeHttp.createServer();
  proxy.on("connect", (req, socket) => {
    connections.push(req.url ?? "");
    if (state.deny) {
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      return;
    }
    const tunnel = NodeNet.connect(port, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.pipe(tunnel);
      tunnel.pipe(socket);
    });
    socket.on("error", () => tunnel.destroy());
    tunnel.on("error", () => socket.destroy());
  });
  const proxyPort = yield* Effect.promise(() => listen(proxy));
  const dispatcher = new undici.ProxyAgent({
    uri: `http://127.0.0.1:${proxyPort}`,
    requestTls: { ca: cert },
  });
  undici.setGlobalDispatcher(dispatcher);
  const generate = vi.spyOn(webPush, "generateRequestDetails");
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      generate.mockRestore();
      undici.setGlobalDispatcher(original);
      await dispatcher.destroy();
      proxy.close();
      server.close();
    }),
  );
  return { state, requests, connections, generate };
});

const services = WebPush.layer.pipe(
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provideMerge(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "vibeboss-web-push-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
class TestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.webPush) {}

it.live(
  "protects all five routes, rejects invalid endpoints and rebinds only on explicit registration",
  () =>
    Effect.gen(function* () {
      const { requests } = yield* fakePush;
      const push = yield* WebPush.WebPush;
      const sessions = yield* SessionStore.SessionStore;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const routes = HttpApiBuilder.layer(TestApi).pipe(
        Layer.provide(PushHttp.layer),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
        Layer.provide(Layer.succeed(WebPush.WebPush, push)),
        Layer.provide(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
        Layer.provide(HttpPlatform.layer),
        Layer.provide(Etag.layerWeak),
        Layer.provide(NodeServices.layer),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const a = yield* sessions.issue();
      const b = yield* sessions.issue();
      const denied = yield* sessions.issue({ scopes: [] });
      const call = (
        session: SessionStore.IssuedSession | undefined,
        method: string,
        path: string,
        body?: unknown,
      ) =>
        Effect.promise(() =>
          handler(
            new Request(`http://127.0.0.1/api/vibeboss/web-push/${path}`, {
              method,
              headers: {
                "content-type": "application/json",
                ...(session ? { cookie: `${sessions.cookieName}=${session.token}` } : {}),
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            }),
          ),
        );
      const json = (
        session: SessionStore.IssuedSession,
        method: string,
        path: string,
        body?: unknown,
      ) =>
        call(session, method, path, body).pipe(
          Effect.flatMap((response) => Effect.promise(() => response.json())),
        );
      for (const [method, path, body] of [
        ["GET", "config", undefined],
        ["POST", "status", { endpoint }],
        ["PUT", "subscription", subscription],
        ["DELETE", "subscription", { endpoint }],
        ["POST", "test", { endpoint }],
      ] as const) {
        expect((yield* call(undefined, method, path, body)).status).toBe(401);
        expect((yield* call(denied, method, path, body)).status).toBe(403);
      }
      for (const invalid of [
        "http://fixture.push.apple.com/a",
        "https://127.0.0.1/a",
        "https://evilpush.apple.com/a",
        "https://fcm.googleapis.com.evil.example/a",
        "https://fcm.googleapis.com:8443/a",
        "https://user@fcm.googleapis.com/a",
      ]) {
        expect(
          (yield* call(a, "PUT", "subscription", { ...subscription, endpoint: invalid })).status,
        ).toBe(400);
      }
      expect(yield* json(a, "GET", "config")).toEqual({
        publicKey: expect.stringMatching(/^B.{86}$/),
      });
      expect(yield* json(b, "GET", "config")).toEqual(yield* push.config);
      expect(
        yield* json(a, "PUT", "subscription", { ...subscription, sessionId: b.sessionId }),
      ).toEqual({ registered: true });
      expect(yield* json(b, "POST", "status", { endpoint })).toEqual({ registered: false });
      expect(yield* json(b, "POST", "test", { endpoint })).toEqual({ accepted: false });
      expect(yield* json(b, "DELETE", "subscription", { endpoint })).toEqual({ registered: false });
      expect(yield* json(a, "POST", "status", { endpoint })).toEqual({ registered: true });
      expect(yield* json(a, "POST", "test", { endpoint })).toEqual({ accepted: true });
      expect(requests).toHaveLength(1);
      expect(yield* json(b, "PUT", "subscription", subscription)).toEqual({ registered: true });
      expect(yield* json(a, "POST", "status", { endpoint })).toEqual({ registered: false });
      expect(yield* json(b, "DELETE", "subscription", { endpoint })).toEqual({ registered: false });
      expect(push.hasSubscriptions()).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect("reuses the VAPID public key after recreating the service", () =>
  Effect.gen(function* () {
    const first = yield* WebPush.WebPush;
    const config = yield* first.config;
    const { sessionId } = yield* (yield* SessionStore.SessionStore).issue();
    yield* first.subscribe(sessionId, subscription);
    yield* Effect.gen(function* () {
      const second = yield* WebPush.WebPush;
      expect(yield* second.config).toEqual(config);
      expect(second.registered(sessionId, endpoint)).toBe(true);
    }).pipe(Effect.provide(WebPush.layer.pipe(Layer.provide(ServerSecretStore.layer))));
  }).pipe(Effect.provide(services)),
);

it.effect(
  "uses encrypted four-hour POSTs through CONNECT, never follows redirects or falls back on proxy error",
  () =>
    Effect.gen(function* () {
      const { requests, connections, state, generate } = yield* fakePush;
      const push = yield* WebPush.WebPush;
      const sessions = yield* SessionStore.SessionStore;
      const { sessionId } = yield* sessions.issue();
      yield* push.subscribe(sessionId, subscription);
      yield* push.notify({ ...alert, body: "行".repeat(90) });
      expect(connections).toEqual(["fixture.push.apple.com:443"]);
      expect(requests[0]?.url).toBe("/abc");
      expect(requests[0]?.headers).toMatchObject({
        ttl: "14400",
        "content-encoding": "aes128gcm",
        authorization: expect.stringMatching(/^vapid /),
      });
      expect(requests[0]?.data.includes("做完了")).toBe(false);
      expect(JSON.parse(String(generate.mock.calls[0]?.[1]))).toEqual({
        version: 1,
        kind: "completed",
        title: "做完了",
        body: "行".repeat(79) + "…",
        threadId: "thread",
        environmentId: "env",
        tag: "vibeboss:env:thread",
      });
      yield* push.subscribe(sessionId, { ...subscription, locale: "en" });
      state.status = 307;
      expect(yield* push.test(sessionId, endpoint)).toBe(false);
      expect(JSON.parse(String(generate.mock.calls[1]?.[1]))).toEqual({
        version: 1,
        kind: "test",
        title: "Test notification",
        body: "VibeBoss",
        tag: "vibeboss:test",
      });
      state.deny = true;
      expect(yield* push.test(sessionId, endpoint)).toBe(false);
      expect(connections).toHaveLength(3);
      expect(requests).toHaveLength(2);
      expect(push.hasSubscriptions()).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect("retains temporary failures and deletes 404 and 410 subscriptions", () =>
  Effect.gen(function* () {
    const { state } = yield* fakePush;
    const push = yield* WebPush.WebPush;
    const { sessionId } = yield* (yield* SessionStore.SessionStore).issue();
    for (const status of [503, 404, 410]) {
      yield* push.subscribe(sessionId, subscription);
      state.status = status;
      expect(yield* push.test(sessionId, endpoint)).toBe(false);
      expect(push.hasSubscriptions()).toBe(status === 503);
    }
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect("retries temporary failures only while the alert is still needed", () =>
  Effect.gen(function* () {
    const { state, requests } = yield* fakePush;
    const push = yield* WebPush.WebPush;
    const { sessionId } = yield* (yield* SessionStore.SessionStore).issue();
    yield* push.subscribe(sessionId, subscription);
    // Requests cross real sockets, so let each response reach the fiber before moving the test clock.
    const settle = (count: number) =>
      Effect.promise(() => vi.waitFor(() => expect(requests).toHaveLength(count))).pipe(
        Effect.andThen(TestClock.withLive(Effect.sleep("50 millis"))),
      );

    state.status = 503;
    yield* push.notify(alert).pipe(Effect.forkChild);
    yield* settle(1);
    yield* TestClock.adjust("5 seconds");
    yield* settle(2);
    state.status = 201;
    yield* TestClock.adjust("30 seconds");
    yield* settle(3);
    yield* TestClock.adjust("10 minutes");
    yield* settle(3);

    state.status = 503;
    yield* push.notify(alert).pipe(Effect.forkChild);
    yield* settle(4);
    for (const [index, delay] of (["5 seconds", "30 seconds", "2 minutes"] as const).entries()) {
      yield* TestClock.adjust(delay);
      yield* settle(5 + index);
    }
    yield* TestClock.adjust("10 minutes");
    yield* settle(7);

    yield* push.notify(alert, Effect.succeed(false)).pipe(Effect.forkChild);
    yield* settle(8);
    yield* TestClock.adjust("10 minutes");
    yield* settle(8);
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
  "skips pre-registration activity and removes revoked, expired and downgraded subscriptions before sending",
  () =>
    Effect.gen(function* () {
      const { requests } = yield* fakePush;
      const sql = yield* SqlClient.SqlClient;
      const push = yield* WebPush.WebPush;
      const sessions = yield* SessionStore.SessionStore;
      yield* TestClock.adjust("1 second");
      for (const reason of ["revoked", "expired", "downgraded"]) {
        const { sessionId } = yield* sessions.issue({ ttl: Duration.seconds(60) });
        yield* push.subscribe(sessionId, subscription);
        yield* push.notify(alert);
        if (reason === "revoked") {
          yield* sessions.revoke(sessionId);
          yield* TestClock.adjust("1 millis");
          expect(push.hasSubscriptions()).toBe(false);
        } else if (reason === "expired") yield* TestClock.adjust("61 seconds");
        else yield* sql`UPDATE auth_sessions SET scopes='[]' WHERE session_id=${sessionId}`;
        expect(yield* push.test(sessionId, endpoint)).toBe(false);
        expect(push.hasSubscriptions()).toBe(false);
      }
      expect(requests).toHaveLength(0);
    }).pipe(Effect.scoped, Effect.provide(services)),
);
