// oxlint-disable effecttsgo/node-builtin-import -- the fake OAuth server is a plain node:http server the client reaches over a real socket
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";

interface TokenRequest {
  readonly grant: string;
  readonly basic: boolean;
  readonly secretInBody: boolean;
}

/**
 * An OAuth MCP server that registers clients itself; its first token expires in a minute.
 * Options point its resource at another authorization server or change what its metadata says.
 */
const oauthServer = (
  options: {
    readonly tokenEndpointBase?: string;
    readonly authorizationServer?: string;
    readonly issuer?: string;
    readonly basicOnly?: boolean;
    readonly method?: string;
    readonly registration?: { token_endpoint_auth_method: string; client_secret?: string };
    readonly cimd?: boolean | "both";
    readonly resourceScopes?: readonly string[];
    readonly challengeHeader?: string;
    readonly serverScopes?: readonly string[];
    readonly resource?: string;
    readonly tokenError?: string;
    readonly holdGrant?: { readonly arrived: () => void; readonly release: Promise<void> };
    /** Where the metadata lives: the usual well-knowns, only under an issuer's path (OpenID
     * Connect), or only in the challenge to an unauthenticated request. */
    readonly discovery?: "standard" | "oidc-appended" | "challenge";
    /** Metadata past the size VibeBoss reads. */
    readonly oversizedMetadata?: boolean;
  } = {},
) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{
          readonly base: string;
          readonly url: string;
          readonly grants: Array<string>;
          readonly tokenRequests: Array<TokenRequest>;
          /** What the next refresh answers; a normal grant when unset. */
          refresh: { readonly status: number; readonly body: unknown } | undefined;
          /** A refresh with a set answer says it arrived, and sends it once released. */
          held: { readonly arrived: () => void; readonly release: Promise<void> } | undefined;
          readonly close: () => void;
        }>((resolve) => {
          const discovery = options.discovery ?? "standard";
          const grants: Array<string> = [];
          const tokenRequests: Array<TokenRequest> = [];
          const server = NodeHttp.createServer((request, response) => {
            let body = "";
            request.on("data", (chunk) => (body += chunk));
            request.on("end", () => {
              const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
              const json = (status: number, value: unknown) => {
                response.writeHead(status, { "content-type": "application/json" });
                response.end(JSON.stringify(value));
              };
              const path = (request.url ?? "").split("?")[0] ?? "";
              if (path !== "/mcp" && request.headers["x-simulation"]) return json(400, {});
              const issuer =
                options.issuer ?? (discovery === "oidc-appended" ? `${base}/tenant` : base);
              const resourceDocument = {
                resource: options.resource ?? `${base}/mcp`,
                authorization_servers: [options.authorizationServer ?? issuer],
                scopes_supported: options.resourceScopes,
              };
              if (path.startsWith("/.well-known/oauth-protected-resource")) {
                return discovery === "challenge" ? json(404, {}) : json(200, resourceDocument);
              }
              if (discovery === "challenge" && path === "/prm") return json(200, resourceDocument);
              if (discovery === "challenge" && path === "/mcp" && request.method === "GET") {
                if (
                  options.challengeHeader &&
                  request.headers["x-simulation"] !== options.challengeHeader
                )
                  return json(403, {});
                response.writeHead(401, {
                  "www-authenticate": `Bearer resource_metadata="${base}/prm"`,
                });
                return response.end();
              }
              const metadataPath =
                discovery === "oidc-appended"
                  ? "/tenant/.well-known/openid-configuration"
                  : "/.well-known/oauth-authorization-server";
              if (path === metadataPath) {
                if (options.oversizedMetadata) {
                  response.writeHead(200, { "content-type": "application/json" });
                  return response.end(JSON.stringify({ issuer, padding: "x".repeat(1024 * 1024) }));
                }
                return json(200, {
                  issuer,
                  authorization_endpoint: `${base}/authorize`,
                  token_endpoint: `${options.tokenEndpointBase ?? base}/token`,
                  scopes_supported: options.serverScopes,
                  ...(options.cimd ? { client_id_metadata_document_supported: true } : {}),
                  ...(options.cimd === true
                    ? {}
                    : { registration_endpoint: `${options.tokenEndpointBase ?? base}/register` }),
                  ...(options.method
                    ? { token_endpoint_auth_methods_supported: [options.method] }
                    : {}),
                  ...(options.basicOnly
                    ? { token_endpoint_auth_methods_supported: ["client_secret_basic"] }
                    : {}),
                });
              }
              if (path === "/register") {
                if (
                  options.method &&
                  JSON.parse(body).token_endpoint_auth_method !== options.method
                )
                  return json(400, {});
                return json(201, {
                  client_id: "registered",
                  ...(options.registration ??
                    (options.method && options.method !== "none"
                      ? { client_secret: "issued-secret" }
                      : {})),
                });
              }
              if (path === "/token") {
                const form = new URLSearchParams(body);
                if (form.get("grant_type") === "authorization_code" && !form.get("code_verifier"))
                  return json(400, { error: "invalid_request" });
                grants.push(form.get("grant_type") ?? "");
                tokenRequests.push({
                  grant: form.get("grant_type") ?? "",
                  basic: (request.headers.authorization ?? "").startsWith("Basic "),
                  secretInBody: form.has("client_secret"),
                });
                if (options.holdGrant) {
                  options.holdGrant.arrived();
                  return void options.holdGrant.release.then(() =>
                    json(200, { access_token: "first" }),
                  );
                }
                if (options.tokenError !== undefined) {
                  return json(400, { error: options.tokenError });
                }
                const refresh = mock.refresh;
                if (form.get("grant_type") === "refresh_token" && refresh !== undefined) {
                  const answer = () => json(refresh.status, refresh.body);
                  if (mock.held === undefined) return answer();
                  mock.held.arrived();
                  return void mock.held.release.then(answer);
                }
                return form.get("grant_type") === "refresh_token"
                  ? json(200, { access_token: "second", expires_in: 3600 })
                  : json(200, { access_token: "first", expires_in: 60, refresh_token: "r" });
              }
              return json(404, {});
            });
          });
          const mock = {
            base: "",
            url: "",
            grants,
            tokenRequests,
            refresh: undefined as { readonly status: number; readonly body: unknown } | undefined,
            held: undefined as
              | { readonly arrived: () => void; readonly release: Promise<void> }
              | undefined,
            close: () => server.close(),
          };
          server.listen(0, "127.0.0.1", () => {
            mock.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
            mock.url = `${mock.base}/mcp`;
            resolve(mock);
          });
        }),
    ),
    (server) => Effect.sync(server.close),
  );

/** Approves at the mock and returns the address the browser would land on. */
const approve = (authorizationUrl: string) => {
  const approved = new URL(authorizationUrl);
  const callback = new URL(approved.searchParams.get("redirect_uri")!);
  callback.searchParams.set("code", "c");
  callback.searchParams.set("state", approved.searchParams.get("state")!);
  return callback;
};

const layer = McpClientOAuth.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-oauth-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

it.effect("signs a server in, hands sessions its token and refreshes it before it expires", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "logs",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    assert.strictEqual(yield* oauth.status(server), "signedOut");

    const { authorizationUrl } = yield* oauth.start(server);
    const approved = new URL(authorizationUrl);
    assert.strictEqual(approved.searchParams.get("client_id"), "registered");
    const callback = new URL(approved.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "c");
    callback.searchParams.set("state", approved.searchParams.get("state")!);
    // A pasted address from another sign-in, or another page with this state, is refused.
    const stale = yield* Effect.flip(oauth.complete(server, `${callback.origin}/?code=c&state=x`));
    assert.include(stale.detail, "isn't from this sign-in");
    const elsewhere = new URL(callback);
    elsewhere.pathname = "/elsewhere";
    const misrouted = yield* Effect.flip(oauth.complete(server, elsewhere.toString()));
    assert.include(misrouted.detail, "isn't from this sign-in");
    yield* oauth.complete(server, callback.toString());
    assert.strictEqual(yield* oauth.status(server), "signedIn");

    // The first token is inside the refresh margin, so reading it refreshes it once.
    assert.strictEqual(yield* oauth.accessToken(server), "second");
    assert.strictEqual(yield* oauth.accessToken(server), "second");
    assert.deepStrictEqual(mock.grants, ["authorization_code", "refresh_token"]);
    // A moved server needs its own sign-in: the token is bound to the URL it was granted for.
    const moved: ResolvedMcpServer = {
      ...server,
      transport: { type: "http", url: `${mock.url}/elsewhere`, headers: [] },
    };
    assert.isUndefined(yield* oauth.accessToken(moved));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refuses a sign-in whose token endpoint is plain HTTP off this machine", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ tokenEndpointBase: "http://attacker.example" });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "leaky",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const error = yield* Effect.flip(oauth.start(server));
    assert.include(error.detail, "doesn't offer an OAuth sign-in");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("sends a configured client secret only to the sign-in server settings trust", () =>
  Effect.gen(function* () {
    const elsewhere = yield* oauthServer();
    const mock = yield* oauthServer({ authorizationServer: elsewhere.base });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const confidential = (issuer?: string): ResolvedMcpServer => ({
      name: "mail",
      transport: {
        type: "http",
        url: mock.url,
        headers: [],
        oauth: {
          clientId: "mine",
          clientSecret: { value: "client-secret", sensitive: true },
          ...(issuer === undefined ? {} : { issuer }),
        },
      },
    });
    // The resource names a sign-in server on another origin, which settings never pinned.
    const refused = yield* Effect.flip(oauth.start(confidential()));
    assert.include(refused.detail, "to a server it doesn't trust");
    assert.include(
      (yield* Effect.flip(oauth.start(confidential("https://accounts.example")))).detail,
      "to a server it doesn't trust",
    );

    // Pinned, it signs in there; repinning retires the grant before its secret goes anywhere.
    const pinned = confidential(elsewhere.base);
    yield* oauth.complete(
      pinned,
      approve((yield* oauth.start(pinned)).authorizationUrl).toString(),
    );
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code"]);
    assert.isUndefined(yield* oauth.accessToken(confidential("https://accounts.example")));
    assert.isUndefined(yield* oauth.accessToken(confidential()));
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("ignores metadata that names another issuer", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ issuer: "https://issuer.example" });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "spoofed",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    assert.strictEqual(yield* oauth.status(server), "noSignIn");
    assert.deepStrictEqual(mock.grants, []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refreshes a Basic-only client with Basic, and a new client ID needs a new sign-in", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ basicOnly: true });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server = (clientId: string): ResolvedMcpServer => ({
      name: "basic",
      transport: {
        type: "http",
        url: mock.url,
        headers: [],
        oauth: { clientId, clientSecret: { value: "client-secret", sensitive: true } },
      },
    });
    const current = server("mine");
    yield* oauth.complete(
      current,
      approve((yield* oauth.start(current)).authorizationUrl).toString(),
    );
    assert.strictEqual(yield* oauth.accessToken(current), "second");
    assert.deepStrictEqual(mock.tokenRequests, [
      { grant: "authorization_code", basic: true, secretInBody: false },
      { grant: "refresh_token", basic: true, secretInBody: false },
    ]);
    assert.isUndefined(yield* oauth.accessToken(server("someone-else")));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("shows only standard OAuth error codes from a token endpoint", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ tokenError: "see https://upstream.example/?token=abc" });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "noisy",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const login = yield* oauth.start(server, { dialog: {} });
    const callback = approve(login.authorizationUrl);
    const error = yield* Effect.flip(oauth.complete(server, callback.toString()));
    assert.deepEqual(yield* oauth.attempt!({ attemptId: login.attemptId!, action: "status" }), {
      status: "failed",
      detail: error.detail,
    });
    assert.notInclude(error.detail, "upstream.example");
    assert.include(error.detail, "didn't accept the sign-in");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refuses a token endpoint off the trusted issuer's origin unless settings pin it", () =>
  Effect.gen(function* () {
    const elsewhere = yield* oauthServer();
    const mock = yield* oauthServer({ tokenEndpointBase: elsewhere.base });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server = (tokenEndpoint?: string): ResolvedMcpServer => ({
      name: "split",
      transport: {
        type: "http",
        url: mock.url,
        headers: [],
        oauth: {
          clientId: "mine",
          clientSecret: { value: "client-secret", sensitive: true },
          ...(tokenEndpoint === undefined ? {} : { tokenEndpoint }),
        },
      },
    });
    // The issuer is the server's own, but its metadata sends the token exchange elsewhere.
    const refused = yield* Effect.flip(oauth.start(server()));
    assert.isTrue(refused.untrusted);
    const pinned = server(`${elsewhere.base}/token`);
    yield* oauth.complete(
      pinned,
      approve((yield* oauth.start(pinned)).authorizationUrl).toString(),
    );
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code"]);
    // A pin matches only that exact address.
    const slashed = server(`${elsewhere.base}/token/`);
    assert.isTrue((yield* Effect.flip(oauth.start(slashed))).untrusted);
    // Unpinned again, the grant is retired before a refresh could send the secret there.
    assert.isUndefined(yield* oauth.accessToken(server()));
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code"]);
    assert.deepStrictEqual(mock.grants, []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("signs a registered client in where the issuer's metadata puts its endpoints", () =>
  Effect.gen(function* () {
    // As PlanetScale does: registration and tokens on another host than the issuer.
    const elsewhere = yield* oauthServer();
    const mock = yield* oauthServer({ tokenEndpointBase: elsewhere.base });
    const server: ResolvedMcpServer = {
      name: "split",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const oauth = yield* signedIn(server);
    // The first token is near expiry, so it's refreshed, also at the issuer's token endpoint.
    assert.strictEqual(yield* oauth.accessToken(server), "second");
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code", "refresh_token"]);
    assert.deepStrictEqual(mock.grants, []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

const signedIn = Effect.fn("signedIn")(function* (server: ResolvedMcpServer) {
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  yield* oauth.complete(server, approve((yield* oauth.start(server)).authorizationUrl).toString());
  return oauth;
});

it.effect("keeps a grant through a token-endpoint outage, and forgets one the issuer refuses", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const server: ResolvedMcpServer = {
      name: "flaky",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const oauth = yield* signedIn(server);

    // The upstream refused "first" and the token endpoint is down: no token now, grant kept.
    mock.refresh = { status: 503, body: {} };
    assert.isUndefined(yield* oauth.accessToken(server, "first"));
    assert.isTrue(yield* oauth.holdsToken(server));

    // Back up, and answering without `expires_in`: the new token carries no old expiry.
    mock.refresh = { status: 200, body: { access_token: "third" } };
    assert.strictEqual(yield* oauth.accessToken(server, "first"), "third");
    assert.strictEqual(yield* oauth.accessToken(server), "third");

    // A refused client is a settings problem: the grant stays for when it's fixed.
    mock.refresh = { status: 401, body: { error: "invalid_client" } };
    assert.isUndefined(yield* oauth.accessToken(server, "third"));
    assert.isTrue(yield* oauth.holdsToken(server));

    // The issuer says the grant is gone for good: it is forgotten.
    mock.refresh = { status: 400, body: { error: "invalid_grant" } };
    assert.isUndefined(yield* oauth.accessToken(server, "third"));
    assert.isFalse(yield* oauth.holdsToken(server));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("keeps a rotated grant when the request that started its refresh is cancelled", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const server: ResolvedMcpServer = {
      name: "rotating",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const oauth = yield* signedIn(server);

    // The issuer retires "r" as it answers, and the caller stops before that answer lands.
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    mock.refresh = {
      status: 200,
      body: { access_token: "second", refresh_token: "r2", expires_in: 3600 },
    };
    mock.held = { arrived: arrived.resolve, release: release.promise };
    const request = yield* oauth.accessToken(server).pipe(Effect.forkChild);
    yield* Effect.promise(() => arrived.promise);
    const waiting = yield* oauth.accessToken(server).pipe(Effect.forkChild);
    const cancelling = yield* Fiber.interrupt(request).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    mock.held = undefined;
    mock.refresh = { status: 400, body: { error: "invalid_grant" } };
    release.resolve();
    yield* Fiber.join(cancelling);

    // The refresh finished and saved: a caller waiting behind it never presents "r" again.
    assert.strictEqual(yield* Fiber.join(waiting), "second");
    assert.strictEqual(yield* oauth.accessToken(server), "second");
    assert.deepStrictEqual(mock.grants, ["authorization_code", "refresh_token"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refreshes an idle sign-in ahead of its expiry", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const server: ResolvedMcpServer = {
      name: "idle",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    /** Resolves once the next refresh reaches the token endpoint, with no caller asking. */
    const nextRefresh = (accessToken: string) => {
      const arrived = Promise.withResolvers<void>();
      mock.refresh = { status: 200, body: { access_token: accessToken, expires_in: 3600 } };
      mock.held = { arrived: arrived.resolve, release: Promise.resolve() };
      return Effect.promise(() => arrived.promise);
    };
    const oauth = yield* signedIn(server);

    // The first token is already inside the margin: refreshed after the minimum wait.
    const second = nextRefresh("second");
    yield* TestClock.adjust("1 minute");
    yield* second;
    assert.strictEqual(yield* oauth.accessToken(server), "second");

    // Its replacement lasts an hour, so the next refresh comes five minutes before it ends.
    const third = nextRefresh("third");
    yield* TestClock.adjust("55 minutes");
    yield* third;
    assert.strictEqual(yield* oauth.accessToken(server), "third");
    assert.deepStrictEqual(mock.grants, ["authorization_code", "refresh_token", "refresh_token"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("keeps one grant per server address, even when two share a name", () =>
  Effect.gen(function* () {
    const first = yield* oauthServer();
    const second = yield* oauthServer();
    const named = (url: string): ResolvedMcpServer => ({
      name: "notes",
      transport: { type: "http", url, headers: [] },
    });
    const oauth = yield* signedIn(named(first.url));
    yield* signedIn(named(second.url));
    assert.isTrue(yield* oauth.holdsToken(named(first.url)));
    assert.isTrue(yield* oauth.holdsToken(named(second.url)));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "sends public headers only to the MCP endpoint when discovering its sign-in challenge",
  () =>
    Effect.gen(function* () {
      const mock = yield* oauthServer({
        discovery: "challenge",
        challengeHeader: "fixed",
        resourceScopes: ["docs"],
      });
      const oauth = yield* McpClientOAuth.McpClientOAuth;
      const server: ResolvedMcpServer = {
        name: "challenge",
        transport: { type: "http", url: mock.url, headers: [] },
      };
      const login = yield* oauth.start(server, { resourceHeaders: { "X-Simulation": "fixed" } });
      assert.equal(new URL(login.authorizationUrl).searchParams.get("scope"), "docs");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("finds metadata under an issuer's path and in a sign-in challenge", () =>
  Effect.gen(function* () {
    for (const discovery of ["oidc-appended", "challenge"] as const) {
      const mock = yield* oauthServer({ discovery });
      const oauth = yield* McpClientOAuth.McpClientOAuth;
      const server: ResolvedMcpServer = {
        name: `found-${discovery}`,
        transport: { type: "http", url: mock.url, headers: [] },
      };
      assert.strictEqual(yield* oauth.status(server), "signedOut", discovery);
    }
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "distinguishes an untrusted MCP certificate from a failed connection and an HTTP 405",
  () =>
    Effect.gen(function* () {
      const oauth = yield* McpClientOAuth.McpClientOAuth;
      const server: ResolvedMcpServer = {
        name: "private",
        transport: {
          type: "http",
          url: "https://private.example/mcp",
          headers: [{ name: "Authorization", value: "secret", sensitive: true }],
        },
      };
      const check = (code?: string) =>
        oauth.status(server).pipe(
          Effect.provideService(FetchHttpClient.Fetch, async (_, init) => {
            if (init?.method === "HEAD" && code !== undefined) {
              throw new TypeError("fetch failed", {
                cause: Object.assign(new Error("private details"), { code }),
              });
            }
            return new Response(null, { status: 405 });
          }),
        );
      assert.strictEqual(yield* check("UNABLE_TO_GET_ISSUER_CERT_LOCALLY"), "untrustedCertificate");
      assert.strictEqual(yield* check("ECONNREFUSED"), "unreachable");
      assert.strictEqual(yield* check(), "noSignIn");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("reads no metadata past its size limit", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ oversizedMetadata: true });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "huge",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    assert.strictEqual(yield* oauth.status(server), "noSignIn");
    // Nothing listening is told apart from a server without a sign-in.
    mock.close();
    assert.strictEqual(yield* oauth.status(server), "unreachable");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("authenticates a confidential client with Basic when the server lists no method", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const server: ResolvedMcpServer = {
      name: "default-basic",
      transport: {
        type: "http",
        url: mock.url,
        headers: [],
        oauth: { clientId: "mine", clientSecret: { value: "client-secret", sensitive: true } },
      },
    };
    yield* signedIn(server);
    assert.deepStrictEqual(mock.tokenRequests, [
      { grant: "authorization_code", basic: true, secretInBody: false },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("cancels only the dialog's own listener and reports its automatic result", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const client = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "manual",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const start = Effect.fnUntraced(function* () {
      const login = yield* client.start(server, { dialog: {} });
      assert.isString(login.attemptId);
      return { attemptId: login.attemptId!, url: approve(login.authorizationUrl) };
    });
    const check = (login: { attemptId: string }, action: "status" | "cancel" = "status") =>
      client.attempt!({ attemptId: login.attemptId, action });
    const visit = (url: URL) =>
      HttpClient.get(url).pipe(
        Effect.map((res) => res.status),
        Effect.orElseSucceed(() => 0),
      );
    const first = yield* start();
    assert.equal((yield* check(first)).status, "pending");
    assert.equal((yield* check(first, "cancel")).status, "cancelled");
    assert.equal(yield* visit(first.url), 0);
    yield* Effect.flip(client.complete(server, first.url.toString()));
    assert.isFalse(yield* client.holdsToken(server));
    const old = yield* start();
    const current = yield* start();
    yield* check(old, "cancel");
    assert.equal(yield* visit(old.url), 0);
    assert.equal(yield* visit(current.url), 200);
    assert.equal((yield* check(current)).status, "succeeded");
    assert.isTrue(yield* client.holdsToken(server));
    const denied = yield* start();
    denied.url.searchParams.delete("code");
    denied.url.searchParams.set("error", "access_denied");
    assert.equal(yield* visit(denied.url), 400);
    assert.equal((yield* check(denied)).status, "declined");
    const expired = yield* start();
    yield* TestClock.adjust("11 minutes");
    assert.equal((yield* check(expired)).status, "expired");
    const paste = yield* start();
    yield* client.complete(server, paste.url.toString());
    assert.equal((yield* check(paste)).status, "succeeded");
    assert.lengthOf(mock.grants, 2);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "a browser returning during a paste shares its result, unless the dialog was cancelled",
  () =>
    Effect.gen(function* () {
      const client = yield* McpClientOAuth.McpClientOAuth;
      for (const cancel of [false, true]) {
        const arrived = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const mock = yield* oauthServer({
          holdGrant: { arrived: arrived.resolve, release: release.promise },
        });
        const server: ResolvedMcpServer = {
          name: "manual",
          transport: { type: "http", url: mock.url, headers: [] },
        };
        const login = yield* client.start(server, { dialog: {} });
        const url = approve(login.authorizationUrl);
        const paste = yield* client
          .complete(server, url.toString())
          .pipe(Effect.isSuccess, Effect.forkChild);
        yield* Effect.promise(() => arrived.promise);
        const attemptId = login.attemptId!;
        assert.equal((yield* client.attempt!({ attemptId, action: "status" })).status, "finishing");
        const browser = Promise.withResolvers<number>();
        // Wait until the browser has actually sent its callback before releasing the token.
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              NodeHttp.get(url, (response) => {
                response.resume();
                browser.resolve(response.statusCode ?? 0);
              })
                .once("finish", resolve)
                .once("error", () => {
                  browser.resolve(0);
                  resolve();
                });
            }),
        );
        // An invalid probe must still get a response: a socket write alone doesn't
        // mean the listener has accepted the browser's connection yet.
        assert.equal((yield* HttpClient.get(new URL("/probe", url))).status, 400);
        if (cancel) yield* client.attempt!({ attemptId, action: "cancel" });
        release.resolve();
        assert.equal(yield* Fiber.join(paste), !cancel);
        assert.equal(yield* Effect.promise(() => browser.promise), cancel ? 400 : 200);
        assert.equal(yield* client.holdsToken(server), !cancel);
        assert.lengthOf(mock.grants, 1);
      }
    }).pipe(Effect.provide(layer)),
);

it.effect("completes browser sign-in with a 24 KiB loopback Cookie header", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const client = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "logs",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const { authorizationUrl } = yield* client.start(server);
    const cookie = Array.from({ length: 32 }, (_, i) => `session_${i}=${"x".repeat(756)}`).join(
      "; ",
    );
    const response = yield* HttpClient.get(approve(authorizationUrl), { headers: { cookie } });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(yield* client.status(server), "signedIn");
  }).pipe(Effect.provide(layer)),
);

it.effect("uses one callback for automatic and pasted sign-in and frees every listener", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const client = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "manual",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const start = Effect.fnUntraced(function* (callbackPort?: number) {
      const auth = yield* client.start(server, callbackPort ? { callbackPort } : {});
      return approve(auth.authorizationUrl);
    });
    const visit = (url: URL) =>
      HttpClient.get(url).pipe(
        Effect.map((res) => res.status),
        Effect.orElseSucceed(() => 0),
      );
    const first = yield* start();
    const port = Number(first.port);
    const wrong = new URL(first);
    wrong.searchParams.set("state", "incorrect");
    assert.equal(yield* visit(wrong), 400);
    assert.deepEqual(mock.grants, []);
    assert.equal(yield* visit(first), 200);
    assert.isTrue(yield* client.holdsToken(server));
    const paste = yield* start(port);
    yield* client.complete(server, paste.toString());
    const both = yield* start(port);
    yield* Effect.all([visit(both), client.complete(server, both.toString()).pipe(Effect.ignore)], {
      concurrency: 2,
    });
    assert.lengthOf(mock.grants, 3);
    const stale = yield* start(port);
    const current = yield* start();
    assert.equal(yield* visit(stale), 0);
    yield* client.cancel!(server);
    assert.equal(yield* visit(current), 0);
    const expired = yield* start(port);
    yield* TestClock.adjust("11 minutes");
    assert.equal(yield* visit(expired), 0);
    const logout = yield* start(port);
    yield* client.signOut(server);
    assert.equal(yield* visit(logout), 0);
    assert.isTrue(
      (yield* Effect.flip(client.start(server, { callbackPort: Number(new URL(mock.url).port) })))
        .portBusy,
    );
  }).pipe(Effect.provide(layer)),
);

it.effect.each([
  { token_endpoint_auth_method: "none" },
  { token_endpoint_auth_method: "none", client_secret: "unused" },
])(
  "honors a public registration for exchange and refresh despite advertised secret auth (%#)",
  (registration) =>
    Effect.gen(function* () {
      const mock = yield* oauthServer({ method: "client_secret_post", registration });
      const client = yield* McpClientOAuth.McpClientOAuth;
      const server: ResolvedMcpServer = {
        name: "gitlab",
        transport: { type: "http", url: mock.url, headers: [] },
      };
      const { authorizationUrl } = yield* client.start(server);
      const params = new URL(authorizationUrl).searchParams;
      assert.equal(params.get("code_challenge_method"), "S256");
      assert.isNotEmpty(params.get("code_challenge"));
      yield* client.complete(server, approve(authorizationUrl).href);
      assert.equal(yield* client.accessToken(server), "second");
      assert.deepStrictEqual(mock.tokenRequests, [
        { grant: "authorization_code", basic: false, secretInBody: false },
        { grant: "refresh_token", basic: false, secretInBody: false },
      ]);
    }).pipe(Effect.provide(layer)),
);

it.effect("requires a secret when registration changes a public request to Basic", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({
      method: "none",
      registration: { token_endpoint_auth_method: "client_secret_basic" },
    });
    const client = yield* McpClientOAuth.McpClientOAuth;
    const error = yield* Effect.flip(
      client.start({
        name: "logs",
        transport: { type: "http", url: mock.url, headers: [] },
      }),
    );
    assert.include(error.detail, "didn't register");
  }).pipe(Effect.provide(layer)),
);

it.effect("uses the registered method, the declared resource and CIMD without registration", () =>
  Effect.gen(function* () {
    const client = yield* McpClientOAuth.McpClientOAuth;
    const resource = "https://resource.example/api";
    for (const method of ["none", "client_secret_post", "client_secret_basic", "cimd"]) {
      const mock = yield* oauthServer(method === "cimd" ? { cimd: true, resource } : { method });
      const server: ResolvedMcpServer = {
        name: "manual",
        transport: { type: "http", url: mock.url, headers: [] },
      };
      if (method === "cimd") yield* Effect.flip(client.start(server));
      const auth = yield* client.start(server, method === "cimd" ? { resource } : {});
      const params = new URL(auth.authorizationUrl).searchParams;
      assert.equal(
        params.get("client_id"),
        method === "cimd" ? "https://vibeboss.io/oauth/client-metadata.json" : "registered",
      );
      assert.equal(params.get("resource"), method === "cimd" ? resource : mock.url);
      const callback = approve(auth.authorizationUrl);
      assert.equal(callback.pathname, "/callback");
      yield* client.complete(server, callback.toString());
      assert.deepEqual(mock.tokenRequests, [
        {
          grant: "authorization_code",
          basic: method === "client_secret_basic",
          secretInBody: method === "client_secret_post",
        },
      ]);
    }
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "prefers client id, then CIMD, then registration and requests only shared scopes plus offline access",
  () =>
    Effect.gen(function* () {
      const client = yield* McpClientOAuth.McpClientOAuth;
      const mock = yield* oauthServer({
        cimd: "both",
        resourceScopes: ["read", "write", "extra"],
        serverScopes: ["read", "offline_access", "other"],
      });
      const http = { type: "http" as const, url: mock.url, headers: [] };
      const server = { name: "client", transport: http };
      const params = new URL((yield* client.start(server)).authorizationUrl).searchParams;
      assert.equal(params.get("client_id"), "https://vibeboss.io/oauth/client-metadata.json");
      assert.equal(params.get("scope"), "read offline_access");
      const configured = { ...server, transport: { ...http, oauth: { clientId: "configured" } } };
      const explicit = new URL(
        (yield* client.start(configured, { scopes: ["other", "offline_access"] })).authorizationUrl,
      );
      assert.equal(explicit.searchParams.get("client_id"), "configured");
      assert.equal(explicit.searchParams.get("scope"), "other offline_access");
      const noCimd = yield* oauthServer({
        resourceScopes: ["read", "write"],
        serverScopes: ["write", "admin"],
      });
      const fallback = new URL(
        (yield* client.start({ ...server, transport: { ...http, url: noCimd.url } }))
          .authorizationUrl,
      );
      assert.equal(fallback.searchParams.get("client_id"), "registered");
      assert.equal(fallback.searchParams.get("scope"), "write");
    }).pipe(Effect.provide(layer)),
);
