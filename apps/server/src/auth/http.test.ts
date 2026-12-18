import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as HttpServer from "effect/http/HttpServer";
import * as Cookies from "effect/http/Cookies";
import * as Option from "effect/Option";
import * as SessionStore from "./SessionStore.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthTokenExchangeGrantType,
  AuthEnvironmentBootstrapTokenType,
  AuthAccessTokenType,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Etag from "effect/http/Etag";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

const DEV_TOKEN = "reusable-dev-auth-token-that-is-long-enough";
class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

function authLayers(mode: "web" | "desktop") {
  const layerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        mode,
        devUrl: new URL("http://127.0.0.1:5173"),
        devAuthToken: Redacted.make(DEV_TOKEN),
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-http-test-" })));

  const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerConfig),
  );
  const layerRoutes = HttpApiBuilder.layer(AuthTestApi).pipe(
    Layer.provide(AuthHttp.layer),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
    Layer.provideMerge(layerEnvironmentAuth),
    Layer.provide(layerConfig),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  return { layerConfig, layerEnvironmentAuth, layerRoutes };
}
const { layerConfig, layerEnvironmentAuth, layerRoutes } = authLayers("web");

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const postJson = (path: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: encodeJson(body),
  });

it.effect("sets the selected browser session cookies through the HTTP route", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, secretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(
        () =>
          [
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
          ] as const,
      ),
      ([environmentA, environmentB]) =>
        Effect.promise(async () => {
          const devResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
            requestContext,
          );
          expect(devResponse.status).toBe(200);
          const retiredScopeResponse = await environmentA.handler(
            new Request("http://127.0.0.1/oauth/token", {
              method: "POST",
              body: new URLSearchParams({
                grant_type: AuthTokenExchangeGrantType,
                subject_token: DEV_TOKEN,
                subject_token_type: AuthEnvironmentBootstrapTokenType,
                requested_token_type: AuthAccessTokenType,
                scope: "review:write",
              }),
            }),
            requestContext,
          );
          expect(retiredScopeResponse.status).toBe(400);
          expect(await retiredScopeResponse.json()).toMatchObject({ reason: "invalid_scope" });

          const devCookies = devResponse.headers.getSetCookie();
          const devCookie = devCookies.find((cookie) => cookie.startsWith("t3_dev_session_"));
          expect(devCookie).toContain("HttpOnly");
          expect(devCookie).toContain(`=${DEV_TOKEN};`);
          expect(devCookies).toContainEqual(
            expect.stringMatching(/^t3_session_[^=]*=;.*Max-Age=0/),
          );
          expect(devCookies.filter((cookie) => /;\s*Secure/i.test(cookie))).toEqual([]);
          const httpsResponse = await environmentA.handler(
            postJson(
              "/api/auth/browser-session",
              { credential: DEV_TOKEN },
              { "x-forwarded-proto": "https" },
            ),
            requestContext,
          );
          const httpsCookies = httpsResponse.headers.getSetCookie();
          expect(httpsCookies).toHaveLength(2);
          for (const cookie of httpsCookies) expect(cookie).toMatch(/;\s*Secure/i);
          const devCookieHeader = devCookie?.split(";", 1)[0] ?? "";
          const environmentBSession = await environmentB.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { cookie: devCookieHeader },
            }),
            requestContext,
          );
          expect(environmentBSession.status).toBe(200);
          expect(await environmentBSession.json()).toMatchObject({ authenticated: true });

          const pairingResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { scopes: ["orchestration:read"] },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(pairingResponse.status).toBe(200);
          // Only a session with a proof key can bind a code to it.
          const unboundKeyResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { bindToSessionKey: true },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(unboundKeyResponse.status).toBe(400);
          expect(await unboundKeyResponse.json()).toMatchObject({ reason: "session_key_required" });
          const pairing = (await pairingResponse.json()) as { credential: string };
          const restrictedResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: pairing.credential }),
            requestContext,
          );
          expect(restrictedResponse.status).toBe(200);
          const restrictedCookies = restrictedResponse.headers.getSetCookie();
          expect(restrictedCookies).toHaveLength(1);
          expect(restrictedCookies[0]).toMatch(/^t3_session_/);
          expect(restrictedCookies[0]).not.toContain("t3_dev_session_");
        }),
      ([environmentA, environmentB]) =>
        Effect.promise(() => Promise.all([environmentA.dispose(), environmentB.dispose()])),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

// The web handler runs on its own runtime, so proofs need wall-clock time.
it.live("checks token-endpoint DPoP proofs without writing replay state", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const baseSecretStore = yield* ServerSecretStore.ServerSecretStore;
    const written: Array<string> = [];
    const recordingSecretStore = ServerSecretStore.ServerSecretStore.of({
      ...baseSecretStore,
      create: (name, value) =>
        Effect.sync(() => void written.push(name)).pipe(
          Effect.andThen(baseSecretStore.create(name, value)),
        ),
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, recordingSecretStore),
    );
    const url = "http://127.0.0.1/oauth/token";
    const key = makeDpopKey();
    const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
    const tokenRequest = (subjectToken: string, proof: string) =>
      new Request(url, {
        method: "POST",
        headers: { host: "127.0.0.1", dpop: proof },
        body: new URLSearchParams({
          grant_type: AuthTokenExchangeGrantType,
          subject_token: subjectToken,
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
        }),
      });
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const unknownToken = await environment.handler(
            tokenRequest("not-a-pairing-token", key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(unknownToken.status).toBe(401);
          expect(await unknownToken.json()).not.toHaveProperty("dpopFailureReason");

          const accepted = await environment.handler(
            tokenRequest(DEV_TOKEN, key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(accepted.status).toBe(200);
          expect(await accepted.json()).toMatchObject({ token_type: "DPoP" });

          const badProof = await environment.handler(
            tokenRequest(DEV_TOKEN, "not-a-proof"),
            requestContext,
          );
          expect(badProof.status).toBe(401);
          expect(badProof.headers.get("www-authenticate")).toBe("DPoP");
          expect(written).toEqual([]);
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("reports expired and revoked sessions on 401 without revealing unverified tokens", () =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(layerEnvironmentAuth),
        Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const serverAuth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const client = Context.get(services, HttpClient.HttpClient);

    const expired = yield* serverAuth.issueSession();
    const revoked = yield* serverAuth.issueSession();
    yield* serverAuth.revokeSession(revoked.sessionId);

    const ticket = (authorization: string) =>
      client
        .execute(
          HttpClientRequest.post("/api/auth/websocket-ticket/rpc").pipe(
            HttpClientRequest.setHeader("authorization", authorization),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            response.json.pipe(Effect.map((body) => ({ status: response.status, body }))),
          ),
        );

    const revokedReply = yield* ticket(`Bearer ${revoked.token}`);
    expect(revokedReply.status).toBe(401);
    expect(revokedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_revoked",
    });

    yield* TestClock.adjust("31 days");
    const expiredReply = yield* ticket(`Bearer ${expired.token}`);
    expect(expiredReply.status).toBe(401);
    expect(expiredReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
    });

    const forgedReply = yield* ticket("Bearer forged.token");
    expect(forgedReply.status).toBe(401);
    expect(forgedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
    });
    expect(forgedReply.body).not.toHaveProperty("credentialFailureReason");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "renews only admitted free browser sessions and rejects old, forged and revoked copies",
  () =>
    Effect.gen(function* () {
      const desktop = authLayers("desktop");
      const services = yield* Layer.build(
        HttpRouter.serve(desktop.layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.provideMerge(desktop.layerEnvironmentAuth),
          Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(desktop.layerConfig))),
          Layer.provideMerge(NodeHttpServer.layerTest),
        ),
      );
      const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
      const sessions = Context.get(services, SessionStore.SessionStore);
      const client = yield* HttpServer.makeTestClient.pipe(
        Effect.provide(NodeHttpClient.layerNodeHttp),
        Effect.provide(services),
      );
      const pair = yield* auth.issuePairingCredential({ scopes: ["orchestration:read"] });
      const browser = yield* auth.createBrowserSession(pair.credential, { deviceType: "desktop" });
      const host = "vb-" + "a".repeat(32) + ".vibeboss.io";
      const name = sessions.publicCookieName!;
      const read = Effect.fnUntraced(function* (
        value: string,
        domain = host,
        key = name,
        origin = "https://" + domain,
      ) {
        const response = yield* client.execute(
          HttpClientRequest.get("/api/auth/session").pipe(
            HttpClientRequest.setHeaders({
              host: domain,
              "x-forwarded-proto": "https",
              origin,
              cookie: key + "=" + value,
            }),
          ),
        );
        const body = yield* response.json;
        return {
          body,
          renewed: Option.getOrUndefined(Cookies.getValue(response.cookies, name)),
          cache: response.headers["cache-control"],
        };
      });
      yield* TestClock.adjust("29 days");
      sessions.mobileAccess?.update(1, "phone.example.org", false);
      expect((yield* read(browser.sessionToken, "phone.example.org")).renewed === undefined).toBe(
        true,
      );
      const local = yield* read(browser.sessionToken, "localhost", sessions.cookieName);
      expect(local.body).toMatchObject({ authenticated: true });
      expect(local.renewed === undefined).toBe(true);
      sessions.mobileAccess?.update(2, host, true);
      expect(
        (yield* read(browser.sessionToken, host, name, "https://other.example.org")).body,
      ).toMatchObject({ authenticated: false });
      const forged = yield* read(browser.sessionToken + "x");
      expect(forged.body).toMatchObject({ authenticated: false });
      expect(forged.renewed === undefined).toBe(true);
      const renewed = yield* read(browser.sessionToken);
      expect(renewed.body).toMatchObject({ authenticated: true, scopes: ["orchestration:read"] });
      expect(renewed.cache).toBe("no-store");
      expect(!!renewed.renewed && renewed.renewed !== browser.sessionToken).toBe(true);
      const original = yield* sessions.verify(browser.sessionToken);
      const current = yield* sessions.verify(renewed.renewed!);
      expect(current.sessionId === original.sessionId).toBe(true);
      expect(current.expiresAt?.epochMilliseconds).toBe(
        (yield* DateTime.now).epochMilliseconds + 60 * 86400000,
      );
      yield* TestClock.adjust("50 days");
      expect((yield* read(browser.sessionToken)).body).toMatchObject({ authenticated: false });
      sessions.mobileAccess?.update(3, null);
      sessions.mobileAccess?.update(4, host, true);
      const again = yield* read(renewed.renewed!);
      expect(again.body).toMatchObject({ authenticated: true });
      yield* auth.revokeSession(current.sessionId);
      expect((yield* read(again.renewed!)).body).toMatchObject({ authenticated: false });
      const initial = yield* client.execute(
        HttpClientRequest.post("/api/auth/browser-session").pipe(
          HttpClientRequest.setHeaders({
            host,
            "x-forwarded-proto": "https",
            origin: "https://" + host,
          }),
          HttpClientRequest.bodyText(
            encodeJson({ credential: (yield* auth.issuePairingCredential()).credential }),
            "application/json",
          ),
        ),
      );
      const first = Option.getOrThrow(Cookies.getValue(initial.cookies, name));
      const expiry = (yield* DateTime.now).epochMilliseconds + 60 * 86400000;
      expect((yield* sessions.verify(first)).expiresAt?.epochMilliseconds).toBe(expiry);
      expect(
        initial.headers["set-cookie"]?.includes(
          DateTime.toDate(DateTime.makeUnsafe(expiry)).toUTCString(),
        ),
      ).toBe(true);
      expect((yield* read("")).body).toMatchObject({ authenticated: false });
      yield* TestClock.adjust("50 days");
      const afterReturn = yield* read(first);
      expect(afterReturn.body).toMatchObject({ authenticated: true });
      expect((yield* sessions.verify(afterReturn.renewed!)).expiresAt?.epochMilliseconds).toBe(
        expiry + 50 * 86400000,
      );
      yield* TestClock.adjust("65 days");
      expect((yield* read(afterReturn.renewed!)).body).toMatchObject({ authenticated: false });
      const unused = yield* auth.createBrowserSession(
        (yield* auth.issuePairingCredential()).credential,
        { deviceType: "desktop" },
      );
      yield* TestClock.adjust("30 days");
      expect((yield* read(unused.sessionToken)).body).toMatchObject({ authenticated: false });
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
