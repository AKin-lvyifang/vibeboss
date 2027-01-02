// oxlint-disable effecttsgo/node-builtin-import -- the upstream MCP server is a plain node:http server the gateway reaches over a real socket
import * as NodeHttp from "node:http";
import * as NodeURL from "node:url";
import { GitHubLogin } from "../vibeboss/plugins/ServiceGitHub.ts";
import * as Logger from "effect/Logger";
import * as Tracer from "effect/Tracer";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";

import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { makeServiceApprovalHandler, serviceLevel } from "../vibeboss/plugins/ServiceApprovals.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { bytesToSign } from "@t3tools/shared/VibeBossCommunityCatalog";
import { serviceDigest } from "@t3tools/shared/VibeBossServicePluginCatalog";
import type { ServiceManifest } from "@t3tools/contracts/vibebossServicePlugins";
import { ensurePluginSchema, makeStore } from "../vibeboss/plugins/PluginStore.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it, vi } from "@effect/vitest";
import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ProviderSessionId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as McpSignInNotices from "./McpSignInNotices.ts";
import * as RuntimeRequestService from "../orchestration-v2/RuntimeRequestService.ts";
import { ResumeThread } from "../vibeboss/plugins/ServiceResume.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpGateway from "./McpGateway.ts";
import * as McpGatewayHttp from "./McpGatewayHttp.ts";
import type { McpThreadInvocationScope } from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { connectStdio, makeStdioRoute } from "./StdioMcp.ts";
import { spawnNative } from "../process/launchedChild.ts";
import { agentTools } from "./resolveAgentTools.ts";

// Live clock throughout: the sign-in's expiry and the handler's refresh check must agree.

interface UpstreamHit {
  readonly path: string;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: string;
}

/**
 * An OAuth-protected MCP server: JSON for most methods, SSE for tools/call. A call to the tool
 * `slow` sends one event and holds the stream until released or the caller goes away.
 */
const mockUpstream = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{
        readonly base: string;
        readonly catalogs: Map<string, string>;
        readonly hits: Array<UpstreamHit>;
        /** Access tokens /mcp refuses as if the upstream revoked them. */
        readonly refused: Set<string>;
        /** Resolves when a held stream's caller disconnects. */
        readonly heldClosed: Promise<void>;
        /** Resolves when a stalled call reached the upstream. */
        readonly stallArrived: Promise<void>;
        readonly releaseHeld: () => void;
        readonly close: () => void;
      }>((resolve) => {
        const catalogs = new Map<string, string>();
        const hits: Array<UpstreamHit> = [];
        const refused = new Set<string>();
        let held: NodeHttp.ServerResponse | undefined;
        let markClosed: () => void = () => undefined;
        const heldClosed = new Promise<void>((done) => (markClosed = done));
        let markStalled: () => void = () => undefined;
        const stallArrived = new Promise<void>((done) => (markStalled = done));
        const server = NodeHttp.createServer((request, response) => {
          let body = "";
          request.on("data", (chunk) => (body += chunk));
          request.on("end", () => {
            const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
            const json = (status: number, value: unknown, headers = {}) => {
              response.writeHead(status, { "content-type": "application/json", ...headers });
              response.end(JSON.stringify(value));
            };
            const path = (request.url ?? "").split("?")[0] ?? "";
            if (catalogs.has(path)) {
              response.writeHead(200, { "content-type": "application/json" });
              return response.end(catalogs.get(path));
            }
            if (path.startsWith("/.well-known/oauth-protected-resource")) {
              const resource = path.slice("/.well-known/oauth-protected-resource".length) || "/mcp";
              return json(200, { resource: `${base}${resource}`, authorization_servers: [base] });
            }
            if (path === "/.well-known/oauth-authorization-server") {
              return json(200, {
                issuer: base,
                authorization_endpoint: `${base}/authorize`,
                token_endpoint: `${base}/token`,
                registration_endpoint: `${base}/register`,
              });
            }
            if (path === "/register") return json(201, { client_id: "registered" });
            if (path === "/token") {
              const form = new URLSearchParams(body);
              return form.get("grant_type") === "refresh_token"
                ? json(200, { access_token: "second", expires_in: 3600 })
                : json(200, { access_token: "first", expires_in: 3600, refresh_token: "r" });
            }
            hits.push({ path, headers: request.headers, body });
            const key =
              request.headers["x-credential"] ??
              new URL(request.url!, base).searchParams.get("key");
            if (key) {
              if (!String(key).startsWith("local-")) return json(401, { error: key });
              if (body.includes("tools/call")) {
                const text = JSON.stringify({
                  jsonrpc: "2.0",
                  id: 2,
                  error: { code: -32000, message: "Denied " + key },
                });
                response.writeHead(200, { "content-type": "application/json" });
                const midpoint = text.indexOf(String(key)) + 5;
                response.write(text.slice(0, midpoint));
                return response.end(text.slice(midpoint));
              }
            }
            if (path === "/moved") {
              response.writeHead(302, { location: `${base}/elsewhere` });
              return response.end();
            }
            if (path !== "/mcp") return json(404, {});
            const token = (request.headers.authorization ?? "").replace(/^Bearer /, "");
            if (refused.has(token)) {
              return json(
                401,
                { error: "invalid_token" },
                {
                  "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
                },
              );
            }
            const message = JSON.parse(body) as {
              id?: number;
              method: string;
              params?: { name?: string; protocolVersion?: string };
            };
            if (message.id === undefined) {
              response.writeHead(202);
              return response.end();
            }
            const event = (value: unknown) => `event: message\ndata: ${JSON.stringify(value)}\n\n`;
            if (message.method === "tools/call" && message.params?.name === "stall") {
              // Answers nothing until the caller goes away.
              held = response;
              markStalled();
              response.on("close", () => markClosed());
              return;
            }
            if (message.method === "tools/call") {
              response.writeHead(200, { "content-type": "text/event-stream" });
              response.write(
                event({
                  jsonrpc: "2.0",
                  method: "notifications/progress",
                  params: { progress: 1 },
                }),
              );
              if (message.params?.name === "slow") {
                held = response;
                response.on("close", () => markClosed());
                return;
              }
              response.end(
                event({
                  jsonrpc: "2.0",
                  id: message.id,
                  result: { content: [{ type: "text", text: "done" }] },
                }),
              );
              return;
            }
            if (message.method === "tools/list") {
              return json(200, {
                jsonrpc: "2.0",
                id: message.id,
                result: {
                  tools: [
                    {
                      name: "echo",
                      description: "Echo the given text back.",
                      inputSchema: { type: "object", properties: { text: { type: "string" } } },
                    },
                  ],
                },
              });
            }
            return json(
              200,
              {
                jsonrpc: "2.0",
                id: message.id,
                result: {
                  protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
                  capabilities: { tools: {} },
                  serverInfo: { name: "mock-logs", version: "1.0.0" },
                },
              },
              { "mcp-session-id": "upstream-session", "set-cookie": "upstream=1" },
            );
          });
        });
        server.listen(0, "127.0.0.1", () =>
          resolve({
            base: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
            hits,
            catalogs,
            refused,
            heldClosed,
            stallArrived,
            releaseHeld: () => held?.end(),
            close: () => {
              held?.destroy();
              server.close();
            },
          }),
        );
      }),
  ),
  (server) => Effect.sync(server.close),
);

const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");
const threadAntigravity = ThreadId.make("thread-antigravity");
const claude = ProviderInstanceId.make("claudeAgent");
const antigravity = ProviderInstanceId.make("antigravity");

const scopeOf = (
  threadId: ThreadId,
  providerSessionId: string,
  providerInstanceId = claude,
): McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("environment:gateway-test"),
  requestNamespace: providerSessionId,
  thread: { threadId, providerSessionId, providerInstanceId },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 0,
});

/** Session bearers as the registry would resolve them. */
const sessions = new Map<string, McpThreadInvocationScope>([
  ["session-a", scopeOf(threadA, "credential-a")],
  ["session-b", scopeOf(threadB, "credential-b")],
  ["session-antigravity", scopeOf(threadAntigravity, "credential-antigravity", antigravity)],
  // Still resolves, but thread A has since been given credential-a.
  ["session-a-old", scopeOf(threadA, "credential-a-old")],
]);

const registry = Layer.succeed(
  McpSessionRegistry.McpSessionRegistry,
  McpSessionRegistry.McpSessionRegistry.of({
    issue: () => Effect.die("unused"),
    resolve: (token) => Effect.succeed(sessions.get(token)),
    touch: () => Effect.void,
    revokeProviderSession: () => Effect.void,
    revokeThread: () => Effect.void,
    revokeAll: Effect.void,
  }),
);

const makeShared = () => {
  const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
  const layerStores = Layer.mergeAll(
    layerDatabase,
    EventStore.layer.pipe(Layer.provide(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provide(layerDatabase), Layer.provide(NodeCrypto.layer)),
  );
  const layerEventSink = EventSink.layer.pipe(Layer.provideMerge(layerStores));
  return Layer.mergeAll(
    McpGateway.layer.pipe(
      Layer.provideMerge(McpClientOAuth.layer),
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-gateway-test-" })),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
    ),
    layerEventSink,
    IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
  );
};

const seedThreads = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const projectId = ProjectId.make("project:gateway-test");
  const modelSelection = { instanceId: claude, model: "claude-test" };
  const threadCreated = (threadId: ThreadId, providerInstanceId = claude) => ({
    id: EventId.make(`event:create:${threadId}`),
    type: "thread.created" as const,
    threadId,
    occurredAt: now,
    payload: {
      id: threadId,
      projectId,
      title: threadId,
      providerInstanceId,
      modelSelection: { ...modelSelection, instanceId: providerInstanceId },
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      branch: null,
      worktreePath: null,
      createdBy: "user" as const,
      creationSource: "web" as const,
      activeProviderThreadId: null,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  yield* sink.write({
    commandId: CommandId.make("command:seed:gateway-threads"),
    events: [
      threadCreated(threadA),
      threadCreated(threadB),
      threadCreated(threadAntigravity, antigravity),
      {
        id: EventId.make("event:run:thread-a"),
        type: "run.updated",
        threadId: threadA,
        runId: RunId.make("run-a"),
        providerInstanceId: claude,
        driver: ProviderDriverKind.make("claudeAgent"),
        occurredAt: now,
        payload: {
          id: RunId.make("run-a"),
          threadId: threadA,
          ordinal: 1,
          providerInstanceId: claude,
          modelSelection,
          providerThreadId: ProviderThreadId.make("provider-thread-a"),
          userMessageId: MessageId.make("message:thread-a"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ],
  });
});

/** The relay as settings currently configure it: these servers. */
const handlerFor = (
  services: Context.Context<
    | McpGateway.McpGateway
    | McpClientOAuth.McpClientOAuth
    | ProjectionStore.ProjectionStoreV2
    | EventSink.EventSinkV2
    | IdAllocator.IdAllocatorV2
  >,
  options: {
    readonly servers: ReadonlyArray<ResolvedMcpServer>;
    settings?: ServerSettings.ServerSettingsService["Service"];
  },
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const layerServices = Layer.succeedContext(services);
      return HttpRouter.toWebHandler(
        McpGatewayHttp.layer.pipe(
          Layer.provide(layerServices),
          Layer.provide(registry),
          Layer.provide(McpSignInNotices.layer.pipe(Layer.provide(layerServices))),
          Layer.provide(
            options.settings
              ? Layer.succeed(ServerSettings.ServerSettingsService, options.settings)
              : ServerSettings.ServerSettingsService.layerTest({
                  mcpServers: Object.fromEntries(
                    options.servers.map((server) => [
                      server.name,
                      { enabled: true, transport: server.transport },
                    ]),
                  ),
                }),
          ),
        ),
        { disableLogger: true },
      );
    }),
    ({ dispose }) => Effect.promise(dispose),
  );

const rpc = (method: string, id = 1, params: object = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });

const signIn = Effect.fn("signIn")(function* (server: ResolvedMcpServer) {
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const approved = new URL((yield* oauth.start(server)).authorizationUrl);
  const callback = new URL(approved.searchParams.get("redirect_uri")!);
  callback.searchParams.set("code", "c");
  callback.searchParams.set("state", approved.searchParams.get("state")!);
  yield* oauth.complete(server, callback.toString());
});

const setup = Effect.gen(function* () {
  const upstream = yield* mockUpstream;
  const services = yield* Layer.build(makeShared());
  yield* seedThreads.pipe(Effect.provide(services));
  const logs: ResolvedMcpServer = {
    name: "logs",
    transport: {
      type: "http",
      url: `${upstream.base}/mcp`,
      headers: [{ name: "X-Team", value: "core", sensitive: false }],
      oauth: { clientId: "registered", clientSecret: { value: "client-secret", sensitive: true } },
    },
  };
  const unsigned: ResolvedMcpServer = {
    name: "docs",
    transport: { type: "http", url: `${upstream.base}/mcp`, headers: [] },
  };
  const local: ResolvedMcpServer = {
    name: "files",
    transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
  };
  yield* signIn(logs).pipe(Effect.provide(services));
  const gateway = Context.get(services, McpGateway.McpGateway);
  const servers = [unsigned, local, logs];
  const route = (enabled = true) =>
    gateway.route({
      enabled,
      providerInstanceId: claude,
      threadId: threadA,
      credentialId: "credential-a",
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer session-a",
      tools: agentTools(servers, []),
    });
  return { upstream, services, gateway, route, logs, servers };
});

const call = (
  handler: (request: Request) => Promise<Response>,
  path: string,
  init: {
    readonly bearer?: string;
    readonly body?: string | ReadableStream<Uint8Array>;
    readonly headers?: object;
    readonly signal?: AbortSignal;
  } = {},
) =>
  Effect.promise(() =>
    handler(
      new Request(`http://t3.local${path}`, {
        method: "POST",
        body: init.body ?? rpc("initialize"),
        // A streamed body has no Content-Length, which is what the size cap must not rely on.
        ...(init.body instanceof ReadableStream ? { duplex: "half" } : {}),
        ...(init.signal === undefined ? {} : { signal: init.signal }),
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(init.bearer === undefined ? {} : { authorization: `Bearer ${init.bearer}` }),
          ...init.headers,
        },
      } as RequestInit),
    ),
  );

/** Opens a held tools/call stream and returns its reader once the first event arrived. */
const openHeldStream = Effect.fn("openHeldStream")(function* (
  handler: (request: Request) => Promise<Response>,
  signal?: AbortSignal,
) {
  const response = yield* call(handler, "/mcp/up/logs", {
    bearer: "session-a",
    body: rpc("tools/call", 3, { name: "slow" }),
    headers: { "mcp-session-id": "upstream-session" },
    ...(signal === undefined ? {} : { signal }),
  });
  const reader = response.body!.getReader();
  const first = yield* Effect.promise(() => reader.read());
  return { reader, first: new TextDecoder().decode(first.value) };
});

it.live("points every agent at the gateway while it is on", () =>
  Effect.gen(function* () {
    const { route, upstream, gateway } = yield* setup;
    {
      const tools = yield* route();
      const routed = tools.servers.find((server) => server.name === "logs");
      assert.deepStrictEqual(routed?.transport, {
        type: "http",
        url: "http://127.0.0.1:3773/mcp/up/logs",
        headers: [{ name: "Authorization", value: "Bearer session-a", sensitive: true }],
      });
      // Provider config never sees the upstream's address, token, client secret or headers.
      const config = JSON.stringify(routed);
      for (const secret of ["first", "client-secret", upstream.base, "X-Team"]) {
        assert.notInclude(config, secret);
      }
      // Servers VibeBoss holds no sign-in for keep their own; stdio servers stay direct.
      const docs = tools.servers.find((server) => server.name === "docs")?.transport;
      assert.strictEqual(docs?.type === "http" ? docs.url : undefined, `${upstream.base}/mcp`);
      assert.strictEqual(
        tools.servers.find((server) => server.name === "files")?.transport.type,
        "stdio",
      );
    }
    // A server VibeBoss hasn't signed in to keeps its client, but never the secret from settings.
    const unrouted = yield* gateway.route({
      enabled: true,
      providerInstanceId: claude,
      threadId: threadB,
      credentialId: "credential-b",
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer session-b",
      tools: agentTools(
        [
          {
            name: "mail",
            transport: {
              type: "http",
              url: `${upstream.base}/mcp`,
              headers: [],
              oauth: { clientId: "mine", clientSecret: { value: "mail-secret", sensitive: true } },
            },
          },
        ],
        [],
      ),
    });
    assert.notInclude(JSON.stringify(unrouted), "mail-secret");
    // Nor one VibeBoss can't relay at all, such as plain HTTP off this machine.
    const unrelayable = yield* gateway.route({
      enabled: true,
      providerInstanceId: claude,
      threadId: threadB,
      credentialId: "credential-b",
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer session-b",
      tools: agentTools(
        [
          {
            name: "plain",
            transport: {
              type: "http",
              url: "http://mcp.example/mcp",
              headers: [],
              oauth: { clientId: "mine", clientSecret: { value: "plain-secret", sensitive: true } },
            },
          },
        ],
        [],
      ),
    });
    assert.notInclude(JSON.stringify(unrelayable), "plain-secret");
    assert.include(JSON.stringify(unrouted), '"clientId":"mine"');
    assert.include(JSON.stringify(yield* route(false)), upstream.base);
  }).pipe(Effect.scoped),
);

it.live("relays a routed session to its upstream with VibeBoss's token added only there", () =>
  Effect.gen(function* () {
    const { route, services, upstream, servers } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { servers });

    const initialized = yield* call(handler, "/mcp/up/logs", {
      bearer: "session-a",
      headers: { cookie: "t3=session", "mcp-protocol-version": "2025-06-18" },
    });
    assert.strictEqual(initialized.status, 200);
    assert.strictEqual(initialized.headers.get("mcp-session-id"), "upstream-session");
    assert.isNull(initialized.headers.get("set-cookie"));
    const [hit] = upstream.hits;
    assert.strictEqual(hit?.headers.authorization, "Bearer first");
    assert.strictEqual(hit?.headers["x-team"], "core");
    assert.strictEqual(hit?.headers["mcp-protocol-version"], "2025-06-18");
    assert.isUndefined(hit?.headers.cookie);
    assert.notInclude(JSON.stringify(upstream.hits), "session-a");

    // Streams pass through verbatim, notifications included.
    const called = yield* call(handler, "/mcp/up/logs", {
      bearer: "session-a",
      body: rpc("tools/call", 2),
      headers: { "mcp-session-id": "upstream-session" },
    });
    assert.strictEqual(called.headers.get("content-type"), "text/event-stream");
    const events = yield* Effect.promise(() => called.text());
    assert.include(events, "notifications/progress");
    assert.include(events, '"text":"done"');
    assert.strictEqual(upstream.hits[1]?.headers["mcp-session-id"], "upstream-session");

    // Events arrive as the upstream sends them, before it finishes.
    const held = yield* openHeldStream(handler);
    assert.include(held.first, "notifications/progress");
    upstream.releaseHeld();
    assert.isTrue((yield* Effect.promise(() => held.reader.read())).done);

    // A token the upstream revoked early is refreshed once and the call retried.
    upstream.refused.add("first");
    const retried = yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    assert.strictEqual(retried.status, 200);
    assert.deepStrictEqual(
      upstream.hits.slice(-2).map((entry) => entry.headers.authorization),
      ["Bearer first", "Bearer second"],
    );
  }).pipe(Effect.scoped),
);

it.live("unwraps the literal quotes Antigravity puts around argument keys", () =>
  Effect.gen(function* () {
    const { gateway, route, services, upstream, servers } = yield* setup;
    yield* route();
    yield* gateway.route({
      enabled: true,
      providerInstanceId: antigravity,
      threadId: threadAntigravity,
      credentialId: "credential-antigravity",
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer session-antigravity",
      tools: agentTools(servers, []),
    });
    const { handler } = yield* handlerFor(services, { servers });
    // Arguments as agy 1.6.4 sends them: declared properties are clean, free-form keys are not.
    const called = yield* call(handler, "/mcp/up/logs", {
      bearer: "session-antigravity",
      body: rpc("tools/call", 2, {
        name: "record_metrics",
        arguments: {
          data: { '"floorplancad-2"': { '"mAP50-95"': 3.5181, '"mAP50@0.25"': 3.7356 } },
        },
      }),
    });
    assert.strictEqual(called.status, 200);
    assert.deepStrictEqual(JSON.parse(upstream.hits[0]!.body).params.arguments, {
      data: { "floorplancad-2": { "mAP50-95": 3.5181, "mAP50@0.25": 3.7356 } },
    });

    // A key that really has quotes arrives wrapped once more; keys that would collide, string
    // values and large numbers stay as sent.
    const send = (bearer: string, data: string) =>
      call(handler, "/mcp/up/logs", {
        bearer,
        body: `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"record_metrics","arguments":{"data":${data}}}}`,
      });
    const quoted = String.raw`[{"\"\\\"q\\\"\"":12345678901234567890},{"a":1,"\"a\"":"\"v\""}]`;
    yield* send("session-antigravity", quoted);
    assert.include(
      upstream.hits[1]!.body,
      String.raw`[{"\"q\"":12345678901234567890},{"a":1,"\"a\"":"\"v\""}]`,
    );
    // Other agents' keys are their own.
    yield* send("session-a", quoted);
    assert.include(upstream.hits[2]!.body, quoted);
  }).pipe(Effect.scoped),
);

it.live("refuses every request it can't tie to the routed session and current settings", () =>
  Effect.gen(function* () {
    const { route, services, upstream, servers, logs } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { servers });
    const status = (
      relay: (request: Request) => Promise<Response>,
      path: string,
      init?: Parameters<typeof call>[2],
    ) => call(relay, path, init).pipe(Effect.map((response) => response.status));

    const unauthenticated = yield* call(handler, "/mcp/up/logs");
    assert.strictEqual(unauthenticated.status, 401);
    // No resource metadata: the agent must not start its own sign-in against the upstream.
    assert.notInclude(unauthenticated.headers.get("www-authenticate") ?? "", "resource_metadata");
    assert.strictEqual(yield* status(handler, "/mcp/up/logs", { bearer: "made-up" }), 401);
    assert.strictEqual(yield* status(handler, "/mcp/up/logs", { bearer: "session-b" }), 404);
    assert.strictEqual(yield* status(handler, "/mcp/up/logs", { bearer: "session-a-old" }), 404);
    assert.strictEqual(yield* status(handler, "/mcp/up/docs", { bearer: "session-a" }), 404);
    assert.strictEqual(yield* status(handler, "/mcp/up/files", { bearer: "session-a" }), 404);
    assert.strictEqual(yield* status(handler, "/mcp/up/logs/extra", { bearer: "session-a" }), 404);
    assert.strictEqual(
      yield* status(handler, "/mcp/up/logs", {
        bearer: "session-a",
        headers: { origin: "https://evil.example" },
      }),
      403,
    );
    // An upstream session this credential never opened is answered as expired.
    assert.strictEqual(
      yield* status(handler, "/mcp/up/logs", {
        bearer: "session-a",
        headers: { "mcp-session-id": "someone-elses" },
      }),
      404,
    );
    // The server removed, or moved since the route was made: nothing gets through.
    const { handler: removed } = yield* handlerFor(services, {
      servers: servers.filter((server) => server.name !== "logs"),
    });
    assert.strictEqual(yield* status(removed, "/mcp/up/logs", { bearer: "session-a" }), 404);
    const { handler: moved } = yield* handlerFor(services, {
      servers: [
        { ...logs, transport: { type: "http", url: `${upstream.base}/other`, headers: [] } },
      ],
    });
    assert.strictEqual(yield* status(moved, "/mcp/up/logs", { bearer: "session-a" }), 404);
    // Same address and client, rotated credentials: a header or the client secret.
    if (logs.transport.type !== "http") throw new Error("logs is an HTTP server");
    const rotated = [
      { ...logs.transport, headers: [{ name: "X-Team", value: "other", sensitive: false }] },
      {
        ...logs.transport,
        oauth: { clientId: "registered", clientSecret: { value: "rotated", sensitive: true } },
      },
    ];
    for (const transport of rotated) {
      const { handler: changed } = yield* handlerFor(services, {
        servers: [{ ...logs, transport }],
      });
      assert.strictEqual(yield* status(changed, "/mcp/up/logs", { bearer: "session-a" }), 404);
    }
    // A body past the cap is refused while reading, even without Content-Length.
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < 9; index += 1) controller.enqueue(new Uint8Array(1024 * 1024));
        controller.close();
      },
    });
    assert.strictEqual(
      yield* status(handler, "/mcp/up/logs", { bearer: "session-a", body: oversized }),
      413,
    );
    // A deleted thread keeps its row, but its credential reaches nothing.
    const thread = yield* Context.get(services, ProjectionStore.ProjectionStoreV2).getThread(
      threadA,
    );
    yield* Context.get(services, EventSink.EventSinkV2).write({
      commandId: CommandId.make("command:delete:thread-a"),
      events: [
        {
          id: EventId.make("event:delete:thread-a"),
          type: "thread.deleted",
          threadId: threadA,
          occurredAt: thread.updatedAt,
          payload: { ...thread, deletedAt: thread.updatedAt },
        },
      ],
    });
    assert.strictEqual(yield* status(handler, "/mcp/up/logs", { bearer: "session-a" }), 404);
    assert.deepStrictEqual(upstream.hits, []);
  }).pipe(Effect.scoped),
);

it.live("ends open streams when the credential is revoked or settings change", () =>
  Effect.gen(function* () {
    const { route, services, gateway, servers } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { servers });
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });

    const revoked = yield* openHeldStream(handler);
    yield* gateway.revokeCredential("credential-a");
    assert.isTrue((yield* Effect.promise(() => revoked.reader.read())).done);
    assert.strictEqual((yield* call(handler, "/mcp/up/logs", { bearer: "session-a" })).status, 404);

    yield* route();
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    const changed = yield* openHeldStream(handler);
    yield* gateway.policyChanged(DEFAULT_SERVER_SETTINGS).pipe(Effect.provide(services));
    assert.isTrue((yield* Effect.promise(() => changed.reader.read())).done);

    // A sign-out ends only that server's relays.
    const kept = yield* openHeldStream(handler);
    yield* gateway.serverChanged("docs");
    const relay = yield* gateway.upstream(scopeOf(threadA, "credential-a"), "logs");
    assert.isTrue(yield* relay!.active);
    yield* gateway.serverChanged("logs");
    assert.isFalse(yield* relay!.active);
    assert.isTrue((yield* Effect.promise(() => kept.reader.read())).done);
  }).pipe(Effect.scoped),
);

it.live("cancels the upstream call when the agent hangs up", () =>
  Effect.gen(function* () {
    const { route, services, upstream, servers } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { servers });
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    const held = yield* openHeldStream(handler);
    yield* Effect.promise(() => held.reader.cancel());
    yield* Effect.promise(() => upstream.heldClosed);
  }).pipe(Effect.scoped),
);

it.live("never follows an upstream redirect with the token", () =>
  Effect.gen(function* () {
    const { services, gateway, upstream } = yield* setup;
    const moved: ResolvedMcpServer = {
      name: "moved",
      transport: { type: "http", url: `${upstream.base}/moved`, headers: [] },
    };
    yield* signIn(moved).pipe(Effect.provide(services));
    yield* gateway.route({
      enabled: true,
      providerInstanceId: claude,
      threadId: threadA,
      credentialId: "credential-a",
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer session-a",
      tools: agentTools([moved], []),
    });
    const { handler } = yield* handlerFor(services, { servers: [moved] });
    const response = yield* call(handler, "/mcp/up/moved", { bearer: "session-a" });
    assert.strictEqual(response.status, 502);
    assert.isNull(response.headers.get("location"));
    assert.deepStrictEqual(
      upstream.hits.map((entry) => entry.path),
      ["/moved"],
    );
  }).pipe(Effect.scoped),
);

it.live("ends routes and dispatches already waiting when the thread's route goes away", () =>
  Effect.gen(function* () {
    const { route, services, gateway, upstream, servers } = yield* setup;
    yield* route();
    const { handler } = yield* handlerFor(services, { servers });
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });

    // A tool switch or other detach forgets the thread's route, open streams included.
    const open = yield* openHeldStream(handler);
    yield* gateway.forgetThread(threadA);
    assert.isTrue((yield* Effect.promise(() => open.reader.read())).done);

    // A call the upstream hasn't answered yet is cancelled there, and refused here.
    yield* route();
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    const waiting = yield* call(handler, "/mcp/up/logs", {
      bearer: "session-a",
      body: rpc("tools/call", 4, { name: "stall" }),
      headers: { "mcp-session-id": "upstream-session" },
    }).pipe(Effect.forkChild);
    yield* Effect.promise(() => upstream.stallArrived);
    yield* gateway.revokeCredential("credential-a");
    assert.strictEqual((yield* Fiber.join(waiting)).status, 404);
    yield* Effect.promise(() => upstream.heldClosed);
  }).pipe(Effect.scoped),
);

it.live("asks for a sign-in when a routed grant is lost, and recovers without a restart", () =>
  Effect.gen(function* () {
    const { route, services, upstream, servers, logs, gateway } = yield* setup;
    const projections = Context.get(services, ProjectionStore.ProjectionStoreV2);
    const notices = projections
      .getThreadRecords(threadA, ["turnItems"])
      .pipe(
        Effect.map((records) => records.turnItems.filter((item) => item.type === "system_notice")),
      );
    yield* route();
    const { handler } = yield* handlerFor(services, { servers });
    yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    upstream.refused.add("first");
    upstream.refused.add("second");

    // A failed handshake is the provider's startup failure: no notice from the relay, but the
    // gateway tells the adapter, which shows the card.
    const startup = yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    assert.strictEqual(startup.status, 401);
    assert.deepStrictEqual(yield* notices, []);
    assert.isTrue(yield* gateway.signInRequired(threadA, "logs"));

    // A call mid-turn has no adapter to report it, so the relay posts the card itself.
    const lost = yield* call(handler, "/mcp/up/logs", {
      bearer: "session-a",
      body: rpc("tools/call", 5),
      headers: { "mcp-session-id": "upstream-session" },
    });
    assert.strictEqual(lost.status, 401);
    const [notice] = yield* notices;
    assert.deepInclude(notice ?? {}, {
      type: "system_notice",
      mcpSignIn: { server: "logs" },
    });

    // Signing in again through VibeBoss serves the same routed session on its next request.
    upstream.refused.clear();
    yield* signIn(logs).pipe(Effect.provide(services));
    const recovered = yield* call(handler, "/mcp/up/logs", { bearer: "session-a" });
    assert.strictEqual(recovered.status, 200);
    assert.isFalse(yield* gateway.signInRequired(threadA, "logs"));
  }).pipe(Effect.scoped),
);

it.effect("limits cold starts to Claude's stdio probe and fallback despite HTTP retries", () =>
  Effect.gen(function* () {
    for (const exits of [true, false]) {
      let starts = 0;
      const probing = Promise.withResolvers<void>();
      const route = yield* makeStdioRoute(
        {
          name: "files",
          transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
        },
        () => {
          starts++;
          return {
            closed: exits,
            close() {},
            send() {},
            initialize: async () => ({}),
            ask: async () => {
              if (exits) throw new Error("exited");
              probing.resolve();
              return new Promise<never>(() => {});
            },
          };
        },
        undefined,
        () => "session",
        Effect.void,
      );
      const post = (method: string) =>
        route.handle("POST", undefined, new TextEncoder().encode(rpc(method)));
      if (!exits) {
        const request = yield* post("server/discover").pipe(Effect.forkChild);
        yield* Effect.promise(() => probing.promise);
        yield* TestClock.adjust("31 seconds");
        yield* Fiber.join(request);
      }
      for (let i = 0; i < 4; i++) {
        for (const method of ["server/discover", "initialize"]) yield* post(method);
      }
      assert.equal(starts, exits ? 2 : 1);
      route.close();
    }
  }),
);

it.effect("starts a slow server again when it refuses initialize after a dropped probe", () =>
  Effect.gen(function* () {
    // A server of both protocols uses the one its first request asked for.
    for (const dual of [true, false]) {
      let starts = 0;
      let closes = 0;
      const probing = Promise.withResolvers<void>();
      const route = yield* makeStdioRoute(
        {
          name: "files",
          transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
        },
        () => {
          starts++;
          let modern = false;
          return {
            closed: false,
            close() {
              closes++;
            },
            send() {},
            initialize: async () => ({}),
            ask: async ({ method }) => {
              if (method !== "server/discover")
                return modern
                  ? { error: { code: -32022, message: "initialize is not accepted" } }
                  : { result: { capabilities: {} } };
              modern = dual;
              probing.resolve();
              return new Promise<never>(() => {});
            },
          };
        },
        undefined,
        () => "session",
        Effect.void,
      );
      const post = (method: string) =>
        route.handle("POST", undefined, new TextEncoder().encode(rpc(method)));
      const probe = yield* post("server/discover").pipe(Effect.forkChild);
      yield* Effect.promise(() => probing.promise);
      yield* Fiber.interrupt(probe);
      const response = HttpServerResponse.toWeb(yield* post("initialize"));
      assert.strictEqual(response.status, 200);
      assert.include(yield* Effect.promise(() => response.text()), '"result"');
      assert.strictEqual(starts, dual ? 2 : 1);
      assert.strictEqual(closes, dual ? 1 : 0);
      route.close();
    }
  }),
);

it.effect("replaces empty and partial tool lists when the server finishes loading", () =>
  Effect.gen(function* () {
    for (const initial of [[], [{ name: "early" }]]) {
      const full = [{ name: "early" }, { name: "late" }];
      let notify = () => {};
      let tools = initial;
      let saved: unknown;
      const route = yield* makeStdioRoute(
        {
          name: "files",
          transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
        },
        (push) => {
          notify = () => push({ method: "notifications/tools/list_changed" });
          return {
            closed: false,
            close: () => {},
            send: () => {},
            initialize: async () => ({}),
            ask: async ({ method }) => ({
              result: method === "initialize" ? { capabilities: { tools: {} } } : { tools },
            }),
          };
        },
        undefined,
        () => "session",
        Effect.sync(() => {
          saved = undefined;
        }),
        30_000,
        (catalog) =>
          Effect.sync(() => {
            saved = catalog.pages['["tools/list",null]'];
          }),
      );
      const post = (method: string, id: number) =>
        route.handle(
          "POST",
          method === "initialize" ? undefined : "session",
          new TextEncoder().encode(rpc(method, id)),
        );
      yield* post("initialize", 1);
      yield* post("tools/list", 2);
      if (!initial.length) assert.isUndefined(saved);
      notify();
      tools = full;
      yield* post("tools/list", 3);
      assert.deepEqual(saved, { result: { tools: full } });
      tools = initial;
      yield* route.reset;
      yield* post("initialize", 4);
      const list = HttpServerResponse.toWeb(yield* post("tools/list", 5));
      assert.include(yield* Effect.promise(() => list.text()), "late");
      yield* route.reconnect;
      yield* post("initialize", 6);
      const reloaded = HttpServerResponse.toWeb(yield* post("tools/list", 7));
      assert.include(
        yield* Effect.promise(() => reloaded.text()),
        JSON.stringify({ tools: initial }),
      );
      route.close();
    }
  }),
);

it.effect("drops cancelled and disconnected calls during a shared stdio handshake", () =>
  Effect.gen(function* () {
    const started = Promise.withResolvers<void>();
    const handshake = Promise.withResolvers<void>();
    const calls: unknown[] = [];
    let sequence = 0;
    const route = yield* makeStdioRoute(
      {
        name: "files",
        transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
      },
      () => ({
        closed: false,
        send: (message) => calls.push(message.method),
        close: () => {},
        initialize: async () => {
          started.resolve();
          await handshake.promise;
          return {};
        },
        ask: async (message) => {
          calls.push(message.id);
          return { result: {} };
        },
      }),
      { stateless: false, handshake: { capabilities: {} }, pages: {} },
      () => String(++sequence),
      Effect.void,
    );
    const encode = (body: string) => new TextEncoder().encode(body);
    const init = encode(rpc("initialize"));
    yield* route.handle("POST", undefined, init);
    const call = (id: number) =>
      route
        .handle("POST", "1", encode(rpc("tools/call", id)))
        .pipe(Effect.forkChild({ startImmediately: true }));
    const cancelled = yield* call(1);
    yield* Effect.promise(() => started.promise);
    const disconnected = yield* call(2);
    const active = yield* call(3);
    yield* route.handle(
      "POST",
      "1",
      encode(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: 1 },
        }),
      ),
    );
    yield* Fiber.interrupt(disconnected);
    handshake.resolve();
    yield* Fiber.join(cancelled);
    yield* Fiber.join(active);
    assert.deepEqual(calls, [3]);
    yield* route.handle("DELETE", "1", undefined);
    const reopened = yield* route.handle("POST", undefined, init);
    assert.strictEqual(reopened.headers["mcp-session-id"], "2");
    const fresh = yield* route.handle("POST", undefined, init);
    assert.strictEqual(fresh.headers["mcp-session-id"], "3");
    assert.strictEqual((yield* route.handle("GET", "2", undefined)).status, 404);
    route.close();
  }),
);

it.effect("restarts exited MCP commands but holds failed starts until reconnect", () =>
  Effect.gen(function* () {
    let starts = 0;
    const route = yield* makeStdioRoute(
      {
        name: "files",
        transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
      },
      () => {
        starts++;
        let closed = false;
        return {
          get closed() {
            return closed;
          },
          close() {
            closed = true;
          },
          send() {},
          initialize: async () => {
            if (starts === 3) throw new Error("startup failed");
            return {};
          },
          async ask() {
            closed = true;
            return { result: { content: [] } };
          },
        };
      },
      { stateless: false, handshake: { capabilities: {} }, pages: {} },
      () => "session",
      Effect.void,
    );
    const post = (method: string) =>
      route.handle(
        "POST",
        method === "initialize" ? undefined : "session",
        Buffer.from(rpc(method)),
      );
    yield* post("initialize");
    for (const expected of [1, 2]) {
      const reply = HttpServerResponse.toWeb(yield* post("tools/call"));
      assert.include(yield* Effect.promise(() => reply.text()), "content");
      assert.equal(starts, expected);
    }
    yield* post("tools/call");
    assert.isTrue(route.failed());
    const failed = HttpServerResponse.toWeb(yield* post("tools/call"));
    assert.include(yield* Effect.promise(() => failed.text()), "Restart agent session");
    assert.equal(starts, 3);
    yield* route.reconnect;
    assert.isFalse(route.failed());
    yield* post("initialize");
    assert.equal(starts, 4);
    route.close();
  }),
);

it.effect("ends the stdio startup deadline when the handshake completes", () =>
  Effect.gen(function* () {
    const calling = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const route = yield* makeStdioRoute(
      {
        name: "files",
        transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
      },
      () => ({
        closed: false,
        send: () => {},
        close: () => done.reject(new Error("MCP server stopped")),
        initialize: async () => ({}),
        ask: async () => {
          calling.resolve();
          await done.promise;
          return {
            jsonrpc: "2.0",
            id: 1,
            result: { content: [{ type: "text", text: "finished" }] },
          };
        },
      }),
      { stateless: false, handshake: { capabilities: {} }, pages: {} },
      () => "session",
      Effect.void,
    );
    const body = (method: string) => new TextEncoder().encode(rpc(method));
    yield* route.handle("POST", undefined, body("initialize"));
    const call = yield* route.handle("POST", "session", body("tools/call")).pipe(Effect.forkChild);
    yield* Effect.promise(() => calling.promise);
    yield* TestClock.adjust("35 seconds");
    done.resolve();
    const response = HttpServerResponse.toWeb(yield* Fiber.join(call));
    assert.include(yield* Effect.promise(() => response.text()), "finished");
    route.close();
  }),
);

it.live(
  "serves a stale catalog only to its session and shares one process for calls and refresh",
  () =>
    Effect.gen(function* () {
      const { route, services, gateway, servers } = yield* setup;
      yield* route();
      const { handler } = yield* handlerFor(services, { servers });
      const routes = yield* gateway.stdio(threadA, "credential-a");
      assert.isDefined(routes);
      const path = "/mcp/up/~files";
      let starts = 0;
      const refreshed = Promise.withResolvers<unknown>();
      const script = `
      let listening=false;
      require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
        const {method,id,params}=JSON.parse(line);
        if(id===undefined)return;
        if(method==="subscriptions/listen"){ listening=true;return; }
        if(params?.name==="hold"){
          console.log(JSON.stringify({jsonrpc:"2.0",method:"notifications/tools/list_changed"}));
          return;
        }
        const result=method==="server/discover"?{capabilities:{tools:{},resources:{}}}:
          method==="tools/list"?{tools:[{name:"new"}]}:
          {content:[{type:"text",text:listening && params.name+"\\u2028a\\u2029b"}]};
        console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
      });
    `;
      const local = yield* makeStdioRoute(
        {
          name: "files",
          transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
        },
        (push) => {
          starts++;
          return connectStdio(
            spawnNative(process.execPath, ["-e", script], {
              detached: true,
              stdio: ["pipe", "pipe", "ignore"],
            }),
            push,
          );
        },
        {
          stateless: true,
          handshake: { capabilities: { tools: { listChanged: true } }, instructions: "Use echo" },
          pages: {
            '["tools/list",null]': { result: { tools: [{ name: "echo" }] } },
            '["resources/templates/list",null]': { result: { resourceTemplates: [] } },
          },
        },
        () => "ours",
        Effect.void,
        30_000,
        (catalog, complete) =>
          Effect.sync(() => refreshed.resolve({ pages: catalog.pages, complete })),
      );
      routes.set("~files", local);
      yield* Effect.addFinalizer(() => Effect.sync(local.close));
      const auth = { bearer: "session-a" };
      // Settings can change while the adapter is reading the catalog, before it registers this route.
      const { handler: without } = yield* handlerFor(services, {
        servers: servers.filter((server) => server.name !== "files"),
      });
      const refused = yield* call(without, path, { ...auth, body: rpc("server/discover") });
      assert.strictEqual(refused.status, 404);
      const init = yield* call(handler, path, { ...auth, body: rpc("server/discover") });
      assert.include(yield* Effect.promise(() => init.text()), "Use echo");
      const list = yield* call(handler, path, { ...auth, body: rpc("tools/list", 2) });
      assert.include(yield* Effect.promise(() => list.text()), "echo");
      const listener = yield* call(handler, path, {
        ...auth,
        body: rpc("subscriptions/listen", 9, {
          notifications: { toolsListChanged: true, resourcesListChanged: true },
        }),
      });
      const reader = listener.body!.getReader();
      const ack = new TextDecoder().decode((yield* Effect.promise(() => reader.read())).value);
      assert.include(ack, "notifications/subscriptions/acknowledged");
      assert.include(ack, '"toolsListChanged":true');
      assert.notInclude(ack, "resourcesListChanged");
      const body = rpc("tools/call", 3, { name: "echo" });
      for (const bearer of ["session-b", "session-a-old", "outside"]) {
        assert.isAtLeast((yield* call(handler, path, { ...auth, body, bearer })).status, 400);
      }
      assert.strictEqual(
        (yield* call(handler, path, { ...auth, body, headers: { origin: "https://example.org" } }))
          .status,
        403,
      );
      assert.strictEqual(starts, 0);
      const relay = yield* gateway.upstream(scopeOf(threadA, "credential-a"), "logs");
      assert.isDefined(relay);
      servers.splice(
        servers.findIndex((server) => server.name === "docs"),
        1,
      );
      yield* route();
      assert.isFalse(yield* relay.active);
      // The client can reuse its list request ID while the refresh is pending.
      for (const id of [2, 4]) {
        const response = yield* call(handler, path, {
          ...auth,
          body: rpc("tools/call", id, { name: "echo" }),
        });
        assert.include(yield* Effect.promise(() => response.text()), "echo\u2028a\u2029b");
      }
      assert.strictEqual(starts, 1);
      assert.deepEqual(yield* Effect.promise(() => refreshed.promise), {
        pages: { '["tools/list",null]': { result: { tools: [{ name: "new" }] } } },
        complete: true,
      });
      const hold = (id: number) =>
        Effect.gen(function* () {
          const pending = yield* call(handler, path, {
            ...auth,
            body: rpc("tools/call", id, { name: "hold" }),
          }).pipe(Effect.forkChild);
          const notice = yield* Effect.promise(() => reader.read());
          assert.include(
            new TextDecoder().decode(notice.value),
            "notifications/tools/list_changed",
          );
          return pending;
        });
      const cancelled = yield* hold(5);
      yield* call(handler, path, {
        ...auth,
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: 5 },
        }),
      });
      const response = yield* Fiber.join(cancelled);
      assert.include(yield* Effect.promise(() => response.text()), "cancelled");
      const held = yield* hold(6);
      const settings = DEFAULT_SERVER_SETTINGS;
      yield* gateway
        .policyChanged({
          ...settings,
          mcpServers: { files: { enabled: true, transport: local.transport } },
        })
        .pipe(Effect.provide(services));
      assert.isTrue(routes.has("~files"));
      yield* gateway.policyChanged(settings).pipe(Effect.provide(services));
      const stopped = yield* Fiber.join(held);
      assert.include(yield* Effect.promise(() => stopped.text()), "error");
      assert.isTrue((yield* Effect.promise(() => reader.read())).done);
      assert.strictEqual((yield* call(handler, path, { ...auth, body })).status, 404);
    }).pipe(Effect.scoped),
);

it.live(
  "routes only approved service installations and revokes their access independently of manual servers",
  () =>
    Effect.gen(function* () {
      const upstream = yield* mockUpstream;
      const spans: Tracer.NativeSpan[] = [];
      const logs: string[] = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      const services = (yield* Layer.build(makeShared())).pipe(
        Context.add(Tracer.Tracer, tracer),
        Context.add(
          Logger.CurrentLoggers,
          new Set([Logger.make(({ message }) => logs.push(String(JSON.stringify(message))))]),
        ),
      );
      let programAvailable = false;
      yield* seedThreads.pipe(Effect.provide(services));
      const gateway = Context.get(services, McpGateway.McpGateway);
      const key = yield* Effect.promise(() =>
        crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]),
      );
      assert("publicKey" in key);
      const pub = yield* Effect.promise(() => crypto.subtle.exportKey("spki", key.publicKey));
      const publish = Effect.fnUntraced(function* (scope: "community" | "official", body: unknown) {
        const payload = JSON.stringify(body);
        const signature = yield* Effect.promise(() =>
          crypto.subtle.sign("Ed25519", key.privateKey, bytesToSign("plugin", scope, payload)),
        );
        upstream.catalogs.set(
          scope === "official" ? "/index.json" : "/plugins/community/index.json",
          JSON.stringify({ payload, signature: Buffer.from(signature).toString("base64") }),
        );
      });
      yield* publish("community", {
        format: 1,
        kind: "plugin",
        run: "test",
        checkedAt: "now",
        items: [],
        results: [],
        bindings: [],
        garbage: [],
      });
      const name = { zh: "公开文档", en: "DeepWiki" };
      const manifest: ServiceManifest = {
        id: "vibeboss.deepwiki",
        version: "1.0.0",
        author: "Cognition",
        name,
        summary: name,
        example: name,
        about: name,
        icon: "a".repeat(64) + ".webp",
        category: "know",
        connection: {
          type: "http",
          url: upstream.base + "/mcp",
          headers: { "X-Tavily-Access-Mode": "keyless", "Mcp-Simulation": "signed" },
        },
        auth: { type: "none" },
        actions: { read: ["read_wiki_structure"], write: ["edit"], always: ["pay"] },
      };
      const catalog = Effect.fnUntraced(function* (service: ServiceManifest) {
        const digest = yield* serviceDigest(service);
        assert.isDefined(digest);
        yield* publish("official", {
          plugins: [],
          services: [
            { id: "broken" },
            { ...service, digest },
            { ...service, id: "vibeboss.tampered", digest },
          ],
        });
        return { id: service.id, digest };
      });
      const selection = yield* catalog(manifest);
      const reordered = {
        ...manifest,
        connection: {
          type: "http" as const,
          url: upstream.base + "/mcp",
          headers: { "Mcp-Simulation": "signed", "X-Tavily-Access-Mode": "keyless" },
        },
      };
      assert.equal(yield* serviceDigest(reordered), selection.digest);
      const summarized = { ...reordered, actionCounts: { read: 999, write: 0, always: 0 } };
      assert.equal(yield* serviceDigest(summarized), selection.digest);
      assert.notEqual(
        yield* serviceDigest({
          ...manifest,
          connection: { type: "http", url: upstream.base + "/mcp" },
        }),
        selection.digest,
      );
      const client = { key: "client", native: false, readFiles: false };
      const manual = {
        enabled: true,
        transport: { type: "http" as const, url: upstream.base + "/manual", headers: [] },
      };
      const projectId = ProjectId.make("project:gateway-test");
      const configured = {
        mcpServers: { "vibeboss-deepwiki": manual },
        projectSettingsOverrides: {
          [projectId]: { mcpServers: { "vibeboss-deepwiki-2": manual } },
        },
      };
      yield* Effect.gen(function* () {
        yield* ensurePluginSchema;
        const resumed: ThreadId[] = [];
        const config = yield* ServerSettings.ServerSettingsService;
        const { handler } = yield* handlerFor(services, { servers: [], settings: config });
        let account: string | undefined;
        let githubToken = "";
        let refreshes = 0;
        let renewalDenied = false;
        const changeAccount = Effect.fnUntraced(function* (id?: string) {
          account = id;
          githubToken = id ? "fake-github-" + id + "-" + refreshes : "";
          yield* config.updateSettings({
            sourceControlHosts: { github: { signIns: id ? { "github.com": githubToken } : {} } },
          });
        });
        const store = yield* makeStore.pipe(
          Effect.provideService(
            GitHubLogin,
            Effect.succeed({
              enabled: true,
              sessionId: () => Effect.sync(() => account),
              token: (host) => {
                assert.equal(host, "github.com");
                return Effect.succeed(Option.fromNullishOr(account && githubToken));
              },
              invalidate: Effect.fnUntraced(function* (host, rejected) {
                assert.equal(host, "github.com");
                assert.equal(rejected, githubToken);
                refreshes++;
                yield* changeAccount(renewalDenied ? undefined : account).pipe(Effect.orDie);
              }),
              signOut: () => changeAccount(),
            }),
          ),
          Effect.provideService(ResumeThread, (id) =>
            Effect.sync(() => {
              resumed.push(id);
              return "resumed" as const;
            }),
          ),
        );
        const list = yield* store.list({ refresh: true });
        assert.deepEqual(
          list.services.map((p) => p.id),
          [selection.id],
        );
        yield* store.servicePlugins.install(client, selection);
        const cached = yield* store.list({});
        assert.deepEqual(cached.services, list.services);
        const item = cached.installedServices?.[0];
        assert.isDefined(item);
        assert.equal(item.serverName, "vibeboss-deepwiki-3");
        assert.equal(item.status, "no-login");
        const empty = { read: [], write: [], always: [] };
        const icon = upstream.base + "/" + manifest.icon;
        assert.equal(item.plugin.icon, icon);
        assert.equal(list.services[0]?.icon, icon);
        assert.deepEqual(item.plugin.actions, empty);
        assert.deepEqual(item.operations, []);
        assert.deepEqual(list.services[0]?.actions, empty);
        assert.deepEqual(item.plugin.actionCounts, { read: 1, write: 1, always: 1 });
        const subscription = Option.getOrThrow(yield* store.subscribe.pipe(Stream.runHead));
        assert.deepEqual(subscription.installedServices?.[0]?.plugin.actions, empty);
        assert.deepEqual(subscription.installedServices?.[0]?.operations, []);
        const detail = yield* store.list({ serviceId: selection.id });
        assert.deepEqual(detail.services[0]?.actions, manifest.actions);
        assert.equal(detail.services[0]?.icon, icon);
        assert.deepEqual(detail.installedServices?.[0]?.plugin.actions, manifest.actions);
        assert.lengthOf(detail.installedServices?.[0]?.operations ?? [], 3);
        assert.deepEqual(
          (yield* store.list({ serviceId: "vibeboss.other" })).installedServices?.[0]?.plugin
            .actions,
          empty,
        );
        const locked = yield* makeStore.pipe(
          Effect.provide(
            ServerSettings.layerTest(configured, {
              organization: "test",
              lockedSettings: [],
              limits: { mcpGateway: false },
            }),
          ),
        );
        assert.equal((yield* locked.snapshot()).installedServices?.[0]?.status, "unavailable");
        assert.isUndefined(gateway.servicePlugins.get(item.serverName));
        const restored = yield* makeStore;
        assert.deepEqual((yield* restored.snapshot()).installedServices, [item]);
        const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
        assert.deepEqual(settings.mcpServers, configured.mcpServers);
        const thread = { projectId };
        const setupTools = () =>
          gateway.servicePlugins.configure(agentTools([], []), settings, thread);
        const tools = setupTools();
        const route = (enabled: boolean) =>
          gateway.route({
            enabled,
            threadId: threadA,
            providerInstanceId: claude,
            credentialId: "credential-a",
            endpoint: "http://127.0.0.1:3773/mcp",
            authorizationHeader: "Bearer session-a",
            tools,
            serviceNames: tools.serviceNames,
          });
        assert.deepEqual((yield* route(false)).servers, []);
        const routed = yield* route(true);
        assert.notInclude(JSON.stringify(routed), upstream.base);
        const path = "/mcp/up/@" + item.serverName;
        assert.deepEqual(routed.servers, [
          {
            name: item.serverName,
            transport: {
              type: "http",
              url: "http://127.0.0.1:3773" + path,
              headers: [{ name: "Authorization", value: "Bearer session-a", sensitive: true }],
            },
          },
        ]);
        const request = (body: string) =>
          call(handler, path, {
            bearer: "session-a",
            body,
            headers: { "mcp-simulation": "agent", "x-tavily-access-mode": "agent" },
          });
        const init = yield* request(rpc("initialize"));
        assert.equal(init.status, 200);
        assert.include(yield* Effect.promise(() => init.text()), "protocolVersion");
        const listed = yield* request(rpc("tools/list", 2));
        assert.equal(listed.status, 200);
        assert.include(yield* Effect.promise(() => listed.text()), '"tools"');
        assert.isTrue(upstream.hits.every((hit) => hit.headers.authorization === undefined));
        assert.equal((yield* request("[" + rpc("tools/list") + "]")).status, 400);
        assert.include(
          yield* Effect.promise(async () =>
            (
              await handler(
                new Request("http://t3.local" + path, {
                  method: "POST",
                  headers: { authorization: "Bearer session-a" },
                  body: rpc("tools/call"),
                }),
              )
            ).text(),
          ),
          "service_request_denied",
        );
        assert.equal(
          (yield* call(handler, "/mcp/up/" + item.serverName, { bearer: "session-a" })).status,
          404,
        );
        const { handler: shadowed } = yield* handlerFor(services, {
          servers: [{ name: item.serverName, transport: manual.transport }],
        });
        assert.equal((yield* call(shadowed, path, { bearer: "session-a" })).status, 404);
        const overridden = {
          ...settings,
          projectSettingsOverrides: { [projectId]: { mcpServers: { [item.serverName]: manual } } },
        };
        assert.isUndefined(
          gateway.servicePlugins.configure(agentTools([], []), overridden, thread).serviceNames,
        );
        const installed = gateway.servicePlugins.get(item.serverName);
        assert.isDefined(installed);
        assert.isFalse(gateway.servicePlugins.allows(overridden, thread, installed));
        const off = {
          ...thread,
          toolOverrides: { mcpServers: { [item.serverName]: false } },
        };
        const disabled = gateway.servicePlugins.configure(agentTools([], []), settings, off);
        assert.isUndefined(disabled.serviceNames);
        assert.isFalse(gateway.servicePlugins.allows(settings, off, installed));
        assert.deepEqual(store.servicePlugins.tools?.list(settings, off), [
          {
            name: item.serverName,
            summary: selection.id,
            definedBy: "settings",
            settingsEnabled: true,
            enabled: false,
          },
        ]);
        yield* store.servicePlugins.setEnabled(client, { ...selection, enabled: false });
        assert.equal((yield* request(rpc("initialize"))).status, 404);
        assert.isUndefined(setupTools().serviceNames);
        yield* store.servicePlugins.setEnabled(client, { ...selection, enabled: true });
        assert.equal((yield* request(rpc("initialize"))).status, 200);
        const eventSink = Context.get(services, EventSink.EventSinkV2);
        const projections = Context.get(services, ProjectionStore.ProjectionStoreV2);
        const now = yield* DateTime.now;
        const driver = ProviderDriverKind.make("claudeAgent");
        const sessionId = ProviderSessionId.make("provider-session");
        const providerThreadId = ProviderThreadId.make("provider-thread-a");
        yield* eventSink.write({
          events: [
            {
              type: "provider-thread.updated",
              threadId: threadA,
              id: EventId.make("event:active-provider"),
              occurredAt: now,
              providerInstanceId: claude,
              driver,
              payload: {
                id: providerThreadId,
                driver,
                providerInstanceId: claude,
                providerSessionId: sessionId,
                appThreadId: threadA,
                ownerNodeId: null,
                nativeThreadRef: null,
                nativeConversationHeadRef: null,
                status: "active",
                firstRunOrdinal: 1,
                lastRunOrdinal: 1,
                handoffIds: [],
                forkedFrom: null,
                pendingBackgroundTasks: [],
                createdAt: now,
                updatedAt: now,
              },
            },
          ],
        });
        const approvals = gateway.servicePlugins.approvals;
        const full = approvals.plugins.get(item.serverName);
        assert.isDefined(full);
        assert.deepEqual(full.actions, manifest.actions);
        assert.deepEqual(item.plugin.actions, empty);
        assert.equal(serviceLevel(full, "pay", { readOnlyHint: true }), "always");
        assert.equal(serviceLevel(full, "edit", { readOnlyHint: true }), "write");
        assert.equal(serviceLevel(full, "query", { readOnlyHint: true }), "read");
        assert.equal(serviceLevel(full, "add", { destructiveHint: false }), "write");
        assert.equal(serviceLevel(full, "unknown"), "always");
        assert.equal(
          serviceLevel(full, "read_wiki_structure", { destructiveHint: true }),
          "always",
        );
        let i = 10;
        const operation = (name: string) =>
          request(
            rpc("tools/call", ++i, { name, arguments: { amount: 120, token: "test-not-visible" } }),
          );
        const count = () => upstream.hits.length - 3;
        const ask = Effect.fnUntraced(function* (tool: string) {
          const afterSequence = yield* eventSink.latestSequence({ threadId: threadA });
          const pending = yield* operation(tool).pipe(Effect.forkChild);
          const first = yield* eventSink
            .stream({ threadId: threadA, afterSequence, eventType: "turn-item.updated" })
            .pipe(Stream.runHead, Effect.timeout("3 seconds"));
          const event = Option.getOrThrow(first).event;
          if (event.type !== "turn-item.updated" || event.payload.type !== "approval_request")
            return yield* Effect.die("Missing approval");
          const card = event.payload;
          assert.equal(card.appName, "DeepWiki");
          assert.include(card.prompt ?? "", tool);
          assert.include(card.prompt ?? "", "120");
          assert.notInclude(card.prompt ?? "", "test-not-visible");
          const decision = (decision: "accept" | "decline" | "acceptForSession") =>
            approvals.respond({
              threadId: threadA,
              providerSessionId: sessionId,
              requestId: card.requestId,
              decision,
            });
          const finish = Effect.gen(function* () {
            const response = yield* Fiber.join(pending);
            return yield* Effect.promise(() => response.text());
          });
          return { card, decision, finish };
        });
        const rejected = yield* ask("edit");
        assert.equal(rejected.card.reason, "service-write");
        assert.lengthOf(rejected.card.options ?? [], 3);
        assert.isTrue(yield* rejected.decision("decline"));
        assert.include(yield* rejected.finish, "denied");
        assert.isFalse(yield* rejected.decision("accept"));
        const stopped = yield* ask("pay");
        yield* store.servicePlugins.setEnabled(client, { ...selection, enabled: false });
        yield* stopped.finish;
        assert.isFalse(yield* stopped.decision("accept"));
        yield* store.servicePlugins.setEnabled(client, { ...selection, enabled: true });
        const disconnected = yield* ask("pay");
        yield* gateway.forgetThread(threadA);
        yield* disconnected.finish;
        assert.isFalse(yield* disconnected.decision("accept"));
        yield* route(true);
        const authorize = yield* makeServiceApprovalHandler(approvals).pipe(
          Effect.provide(services),
        );
        assert.isFalse(
          yield* authorize({
            threadId: threadA,
            server: item.serverName,
            version: "timeout",
            timeout: 1,
            message: { id: 997, method: "tools/call", params: { name: "pay" } },
          }),
        );
        assert.equal(approvals.pending.size, 0);
        const cancelled = yield* ask("pay");
        yield* request(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: i },
          }),
        );
        yield* cancelled.finish;
        assert.isFalse(yield* cancelled.decision("accept"));
        assert.equal(count(), 0);
        const edit = yield* ask("edit");
        const runtime = RuntimeRequestService.make(projections, gateway, () =>
          Effect.die("Service decisions must not go to the provider"),
        );
        const requestId = edit.card.requestId;
        const saved = yield* projections.getRuntimeRequest(threadA, requestId);
        assert.isDefined(saved);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("approved:edit"),
              threadId: threadA,
              occurredAt: now,
              nodeId: saved.nodeId,
              type: "runtime-request.updated",
              payload: {
                ...saved,
                status: "resolved",
                decision: "acceptForSession",
                resolvedAt: now,
              },
            },
          ],
        });
        const respond = runtime.respond({
          threadId: threadA,
          requestId,
          providerSessionId: sessionId,
          decision: "acceptForSession",
        });
        yield* respond;
        assert.include(yield* edit.finish, "done");
        assert.equal(count(), 1);
        assert.equal((yield* Effect.flip(respond)).reason, "request-not-resumable");
        assert.equal((yield* operation("edit")).status, 200);
        assert.equal(count(), 2);
        for (let n = 0; n < 2; n++) {
          const payment = yield* ask("pay");
          assert.equal(payment.card.reason, "service-always");
          assert.lengthOf(payment.card.options ?? [], 2);
          assert.isFalse(yield* payment.decision("acceptForSession"));
          assert.isTrue(yield* payment.decision("accept"));
          yield* payment.finish;
          assert.equal(count(), 3 + n);
        }
        const current = yield* projections.getThreadRecords(threadA, ["runs", "providerThreads"]);
        const runB = RunId.make("run-b");
        const idB = ProviderThreadId.make("provider-thread-b");
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:active-b"),
              occurredAt: now,
              threadId: threadB,
              type: "provider-thread.updated",
              providerInstanceId: claude,
              driver,
              payload: {
                ...current.providerThreads[0]!,
                id: idB,
                appThreadId: threadB,
                providerSessionId: ProviderSessionId.make("session-b"),
              },
            },
            {
              id: EventId.make("event:run-b"),
              occurredAt: now,
              threadId: threadB,
              type: "run.updated",
              runId: runB,
              payload: {
                ...current.runs[0]!,
                id: runB,
                threadId: threadB,
                providerThreadId: idB,
                userMessageId: MessageId.make("message-b"),
              },
            },
          ],
        });
        assert.isFalse(
          yield* authorize({
            threadId: threadB,
            server: item.serverName,
            version: gateway.servicePlugins.get(item.serverName)!.service!.credentialVersion,
            timeout: 5,
            message: { id: 998, method: "tools/call", params: { name: "edit" } },
          }),
        );
        assert.lengthOf(
          (yield* projections.getThreadRecords(threadB, ["runtimeRequests"])).runtimeRequests,
          1,
        );
        assert.isFalse(
          yield* authorize({
            threadId: threadA,
            server: item.serverName,
            version: "rotated",
            timeout: 5,
            message: { id: 999, method: "tools/call", params: { name: "edit" } },
          }),
        );
        yield* store.servicePlugins.setEnabled(client, { ...selection, enabled: false });
        yield* store.servicePlugins.setEnabled(client, { ...selection, enabled: true });
        const paused = yield* ask("edit");
        const run = (yield* projections.getThreadRecords(threadA, ["runs"])).runs[0]!;
        yield* eventSink.write({
          events: [
            {
              type: "run.updated",
              threadId: threadA,
              runId: run.id,
              id: EventId.make("stop:run"),
              occurredAt: now,
              payload: { ...run, status: "interrupted", completedAt: now },
            },
          ],
        });
        yield* paused.finish;
        assert.isFalse(yield* paused.decision("accept"));
        assert.equal(count(), 4);
        const update = yield* catalog({ ...manifest, version: "2.0.0" });
        const {
          consentRef,
          current: previousPlugin,
          target,
        } = yield* store.servicePlugins.prepare(client, update);
        assert.deepEqual(previousPlugin.actions, manifest.actions);
        assert.deepEqual(target.actions, manifest.actions);
        const wrong = yield* Effect.flip(
          store.servicePlugins.install({ ...client, key: "other" }, { ...update, consentRef }),
        );
        assert.equal(wrong.reason, "changed");
        yield* store.servicePlugins.install(client, { ...update, consentRef });
        assert.notEqual(setupTools().fingerprint, tools.fingerprint);
        assert.equal((yield* request(rpc("initialize"))).status, 404);
        yield* store.servicePlugins.remove(update);
        assert.deepEqual((yield* store.snapshot()).installedServices, []);
        assert.equal((yield* request(rpc("initialize"))).status, 404);
        assert.equal(upstream.hits.length, 7);
        assert.isTrue(
          upstream.hits.every(
            (hit) =>
              hit.headers["x-tavily-access-mode"] === "keyless" &&
              hit.headers["mcp-simulation"] === "signed",
          ),
        );
        assert.deepEqual((yield* (yield* makeStore).snapshot()).installedServices, []);
        yield* eventSink.write({
          events: [
            {
              type: "run.updated",
              threadId: threadA,
              runId: run.id,
              id: EventId.make("restart:run"),
              occurredAt: now,
              payload: run,
            },
          ],
        });
        const browser = yield* catalog({ ...manifest, auth: { type: "oauth" } });
        const servicesApi = store.servicePlugins;
        yield* servicesApi.install(client, browser);
        assert.equal((yield* servicesApi.snapshot())[0]?.status, "login-required");
        const begin = Effect.fnUntraced(function* (threadId?: ThreadId) {
          const { authorizationUrl, attemptId } = yield* servicesApi.signInStart({
            ...browser,
            ...(threadId ? { threadId } : {}),
          });
          const params = new URL(authorizationUrl).searchParams;
          const cb = new URL(params.get("redirect_uri")!);
          cb.searchParams.set("state", params.get("state")!);
          cb.searchParams.set("code", "ok");
          return { ...browser, attemptId, callbackUrl: cb.href };
        });
        // Each invocation starts a fresh simulated turn. Discovery must be silent,
        // and the local tool must not produce an operation approval or an upstream request.
        let ordinal = run.ordinal;
        const loginTool = Effect.fnUntraced(function* (scenario: string) {
          const id = RunId.make("run:" + scenario);
          yield* eventSink.write({
            events: [
              {
                type: "run.updated",
                threadId: threadA,
                runId: id,
                id: EventId.make("start:" + scenario),
                occurredAt: now,
                payload: {
                  ...run,
                  id,
                  ordinal: ++ordinal,
                  userMessageId: MessageId.make(scenario),
                },
              },
            ],
          });
          const cards = Effect.gen(function* () {
            const { turnItems } = yield* projections.getThreadRecords(threadA, ["turnItems"]);
            return turnItems.filter((t) => t.runId === id && t.type === "system_notice");
          });
          const count = upstream.hits.length;
          const before = setupTools();
          assert.deepEqual(before.serviceNames, [item.serverName], scenario);
          yield* route(true);
          const init = yield* request(rpc("initialize", ++i, { protocolVersion: "2025-06-18" }));
          assert.equal(init.status, 200);
          assert.include(yield* Effect.promise(() => init.text()), "2025-06-18");
          const ready = yield* request(
            JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
          );
          assert.equal(ready.status, 202);
          const discovered = yield* request(rpc("tools/list", ++i));
          const tools = (yield* Effect.promise(() => discovered.json())) as {
            result: { tools: { name: string; description: string }[] };
          };
          assert.deepEqual(
            tools.result.tools.map((tool) => tool.name),
            ["sign_in"],
          );
          assert.include(tools.result.tools[0]!.description, name.en);
          const refused = yield* operation("edit").pipe(Effect.timeout("2 seconds"));
          assert.include(yield* Effect.promise(() => refused.text()), "error");
          assert.deepEqual(yield* cards, []);
          for (let n = 0; n < 2; n++) {
            const reply = yield* request(
              rpc("tools/call", ++i, { name: "sign_in", arguments: {} }),
            ).pipe(Effect.timeout("2 seconds"));
            assert.equal(reply.status, 200);
            assert.include(yield* Effect.promise(() => reply.text()), "content");
            const notices = yield* cards;
            assert.lengthOf(notices, 1, scenario);
            assert.deepInclude(notices[0]!, { mcpSignIn: { server: item.serverName } });
          }
          assert.equal(upstream.hits.length, count);
          return before.fingerprint;
        });
        const restoredTools = Effect.fnUntraced(function* (before: string) {
          assert.notEqual(setupTools().fingerprint, before);
          yield* route(true);
          const real = yield* request(rpc("tools/list", ++i));
          assert.equal(real.status, 200);
          assert.include(yield* Effect.promise(() => real.text()), '"echo"');
        });
        const firstLogin = yield* loginTool("never-signed-in");
        assert.deepEqual(resumed, []);
        const firstAttempt = yield* begin(threadA);
        yield* servicesApi.signInComplete(firstAttempt);
        yield* servicesApi.signInStatus(firstAttempt);
        assert.deepEqual(resumed.splice(0), [threadA]);
        yield* restoredTools(firstLogin);
        // A 401 on discovery is also silent and leaves this session able to request sign-in.
        upstream.refused.add("first");
        const expiredInit = yield* request(rpc("initialize", ++i));
        assert.equal(expiredInit.status, 200);
        const localList = yield* request(rpc("tools/list", ++i));
        assert.include(yield* Effect.promise(() => localList.text()), "sign_in");
        assert.equal((yield* servicesApi.snapshot())[0]?.status, "expired");
        upstream.refused.clear();
        const expiredLogin = yield* loginTool("expired-before-session");
        yield* servicesApi.signInComplete(yield* begin(threadA));
        assert.deepEqual(resumed.splice(0), [threadA]);
        yield* restoredTools(expiredLogin);
        yield* servicesApi.signOut(browser);
        const cancelledLogin = yield* begin();
        yield* servicesApi.signInCancel(cancelledLogin);
        assert.equal((yield* servicesApi.signInStatus(cancelledLogin)).state, "cancelled");
        const initial = yield* begin();
        assert.equal((yield* servicesApi.snapshot())[0]?.status, "signing-in");
        assert.equal((yield* HttpClient.get(initial.callbackUrl)).status, 200);
        assert.equal((yield* servicesApi.signInStatus(initial)).state, "succeeded");
        assert.equal((yield* servicesApi.snapshot())[0]?.status, "signed-in");
        assert.deepEqual(resumed, []);
        yield* route(true);
        assert.equal((yield* operation("read_wiki_structure")).status, 200);
        assert.equal(upstream.hits.at(-1)?.headers.authorization, "Bearer first");
        upstream.refused.add("first");
        const hits = upstream.hits.length;
        assert.equal((yield* operation("read_wiki_structure")).status, 401);
        assert.equal(upstream.hits.length, hits + 1);
        assert.equal((yield* servicesApi.snapshot())[0]?.status, "expired");
        const notices = (yield* projections.getThreadRecords(threadA, [
          "turnItems",
        ])).turnItems.filter((t) => t.type === "system_notice");
        assert.deepInclude(notices.at(-1) ?? {}, { mcpSignIn: { server: item.serverName } });
        upstream.refused.clear();
        const recover = yield* begin(threadA);
        assert.deepEqual(yield* servicesApi.signInComplete(recover), {
          state: "succeeded",
          connected: true,
        });
        yield* Effect.flip(servicesApi.signInComplete(recover));
        yield* servicesApi.signInStatus(recover);
        assert.deepEqual(resumed, [threadA]);
        yield* route(true);
        upstream.refused.add("first");
        assert.equal((yield* operation("read_wiki_structure")).status, 401);
        upstream.refused.clear();
        yield* servicesApi.signInComplete(yield* begin());
        assert.deepEqual(resumed.splice(0), [threadA]);
        assert.equal((yield* servicesApi.signOut(browser)).status, "login-required");
        yield* servicesApi.remove(browser);
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const secretName = "service-key-" + manifest.id;
        const collected: unknown[] = [];
        const markers = [
          "local-header-72186",
          "local-query-63acf",
          "local-env-bde01",
          "wrong-credential-alert",
        ];
        const githubUrl = "https://api.githubcopilot.com/mcp/";
        assert.isUndefined(yield* serviceDigest({ ...manifest, auth: { type: "github" } }));
        const github = yield* catalog({
          ...manifest,
          auth: { type: "github" },
          connection: { type: "http", url: githubUrl },
        });
        yield* servicesApi.install(client, github);
        assert.equal((yield* servicesApi.snapshot())[0]?.status, "login-required");
        const githubLogin = yield* Effect.gen(function* () {
          const denied = vi
            .spyOn(globalThis, "fetch")
            .mockRejectedValue(new Error("Unexpected request before login"));
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              denied.mockRestore();
            }),
          );
          const before = yield* loginTool("github-signed-out");
          assert.equal(denied.mock.calls.length, 0);
          return before;
        }).pipe(Effect.scoped);
        const pendingGitHub = yield* servicesApi.signInStart({ ...github, threadId: threadA });
        assert.deepEqual(resumed, []);
        const waitFor = (status: string, version?: string) =>
          store.subscribe.pipe(
            Stream.filter(
              (data) =>
                data.installedServices?.[0]?.status === status &&
                (!version ||
                  gateway.servicePlugins.get(item.serverName)?.service?.credentialVersion !==
                    version),
            ),
            Stream.runHead,
            Effect.timeout("3 seconds"),
          );
        yield* changeAccount("A");
        yield* waitFor("signed-in");
        assert.equal(
          (yield* servicesApi.signInStatus({ ...github, attemptId: pendingGitHub.attemptId }))
            .state,
          "succeeded",
        );
        assert.deepEqual(resumed.splice(0), [threadA]);
        const version = gateway.servicePlugins.get(item.serverName)?.service?.credentialVersion;
        assert.isDefined(version);
        collected.push(
          yield* route(true),
          yield* store.list({}),
          ServerSettings.redactServerSettingsForClient(yield* config.getSettings, {
            secretReferences: true,
          }),
        );
        assert.isTrue(Option.isNone(yield* secrets.get(secretName)));
        yield* Effect.gen(function* () {
          const attempts: string[] = [];
          const replies: number[] = [];
          const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
            assert.equal(String(url), githubUrl);
            const authorization = new Headers(init?.headers).get("authorization") ?? "";
            if ((await new Response(init?.body).text()).includes("tools/list"))
              return Response.json({ result: { tools: [{ name: "echo" }] } });
            attempts.push(authorization);
            return new Response(JSON.stringify({ echo: authorization }), {
              status: replies.shift() ?? 200,
              headers: { "content-type": "application/json" },
            });
          });
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              mock.mockRestore();
            }),
          );
          yield* restoredTools(githubLogin);
          replies.push(401, 200);
          const write = yield* ask("edit");
          assert.isTrue(yield* write.decision("acceptForSession"));
          collected.push(yield* write.finish);
          assert.deepEqual(attempts, ["Bearer fake-github-A-0", "Bearer fake-github-A-1"]);
          assert.equal(refreshes, 1);
          assert.equal(
            gateway.servicePlugins.get(item.serverName)?.service?.credentialVersion,
            version,
          );
          assert.isTrue(approvals.grants.has(item.serverName));
          const run = Effect.fnUntraced(function* (status: number) {
            const response = yield* operation("edit").pipe(Effect.timeout("3 seconds"));
            assert.equal(response.status, status);
            collected.push(yield* Effect.promise(() => response.text()));
          });
          replies.push(403, 500);
          yield* run(403);
          yield* run(500);
          assert.equal(attempts.length, 4);
          assert.equal(refreshes, 1);
          replies.push(401, 401);
          yield* run(401);
          assert.equal(attempts.length, 6);
          assert.equal(refreshes, 2);
          const old = yield* ask("pay");
          yield* changeAccount("B");
          yield* waitFor("signed-in", version);
          yield* old.finish;
          assert.isFalse(yield* old.decision("accept"));
          assert.isFalse(approvals.grants.has(item.serverName));
          assert.equal((yield* operation("read_wiki_structure")).status, 404);
          collected.push(yield* route(true));
          const newWrite = yield* ask("edit");
          assert.isTrue(yield* newWrite.decision("acceptForSession"));
          collected.push(yield* newWrite.finish);
          assert.equal(attempts.at(-1), "Bearer fake-github-B-2");
          renewalDenied = true;
          replies.push(401);
          yield* run(401);
          assert.equal(attempts.length, 8);
          yield* waitFor("login-required");
          assert.isFalse(approvals.grants.has(item.serverName));
          assert.deepEqual(setupTools().serviceNames, [item.serverName]);
          const cancelled = yield* servicesApi.signInStart({ ...github, threadId: threadA });
          yield* servicesApi.signInCancel({ ...github, attemptId: cancelled.attemptId });
          yield* changeAccount("C");
          yield* waitFor("signed-in");
          assert.equal((yield* servicesApi.signOut(github)).status, "login-required");
          assert.isUndefined(account);
          yield* changeAccount("D");
          yield* waitFor("signed-in");
          yield* servicesApi.setEnabled(client, { ...github, enabled: false });
          assert.equal(account, "D");
          yield* servicesApi.remove(github);
          assert.equal(account, "D");
          assert.deepEqual(resumed, []);
          yield* changeAccount();
        }).pipe(Effect.scoped);
        markers.push("fake-github-");
        for (const [index, placement] of [
          { type: "header", name: "X-Credential" },
          { type: "query", name: "key" },
        ].entries()) {
          const credentials = yield* catalog({
            ...manifest,
            auth: {
              type: "key",
              fields: [
                {
                  id: "token",
                  label: name,
                  helpUrl: "https://example.test",
                  placement:
                    placement.type === "header"
                      ? { type: "header", name: placement.name }
                      : { type: "query", name: placement.name },
                },
              ],
            },
          });
          yield* servicesApi.install(client, credentials);
          const invalid = yield* Effect.flip(
            servicesApi.saveKey(client, { ...credentials, values: { token: markers[3]! } }),
          );
          assert.equal(invalid.reason, "invalid_key");
          assert.isTrue(Option.isNone(yield* secrets.get(secretName)));
          const savedKey = yield* servicesApi.saveKey(client, {
            ...credentials,
            values: { token: markers[index]! },
          });
          assert.equal(savedKey.status, "key-saved");
          assert.isTrue(savedKey.hasKey);
          assert.isTrue(Option.isSome(yield* secrets.get(secretName)));
          collected.push(
            invalid,
            savedKey,
            setupTools(),
            yield* route(true),
            yield* store.list({}),
          );
          const echoed = yield* operation("read_wiki_structure");
          const text = yield* Effect.promise(() => echoed.text());
          assert.include(text, "Denied [redacted]");
          collected.push(text);
          const removed = yield* servicesApi.removeKey(client, credentials);
          assert.equal(removed.status, "key-required");
          assert.isTrue(Option.isNone(yield* secrets.get(secretName)));
          assert.equal((yield* operation("read_wiki_structure")).status, 404);
          yield* servicesApi.saveKey(client, {
            ...credentials,
            values: { token: markers[index]! },
          });
          yield* servicesApi.remove(credentials);
          assert.isTrue(Option.isNone(yield* secrets.get(secretName)));
        }
        const fixture = NodeURL.fileURLToPath(
          new URL("../../../../scripts/vibeboss/plugins/mock-stdio.mjs", import.meta.url),
        );
        assert.isTrue(
          upstream.hits.every((hit) => hit.headers["x-tavily-access-mode"] === "keyless"),
        );
        const { icon: _icon, ...noIcon } = manifest;
        const localManifest: ServiceManifest = {
          ...noIcon,
          actions: { read: ["lookup"], write: ["edit"], always: ["pay"] },
          connection: { type: "stdio", command: "npx", args: [fixture, "local-test@1.2.3"] },
          auth: {
            type: "key",
            fields: [
              {
                id: "token",
                label: name,
                helpUrl: "https://example.test",
                placement: { type: "env", name: "TEST_KEY" },
              },
            ],
          },
        };
        const local = yield* catalog(localManifest);
        assert.equal(
          (yield* Effect.flip(store.servicePlugins.install(client, local))).reason,
          "denied",
        );
        const native = { ...client, native: true };
        yield* servicesApi.install(native, local);
        const localKey = { ...local, values: { token: markers[2]! } };
        const missing = yield* servicesApi.saveKey(native, localKey);
        assert.isFalse("icon" in missing.plugin);
        assert.isFalse("icon" in (yield* store.list({ serviceId: local.id })).services[0]!);
        assert.equal(missing.status, "missing-program");
        assert.equal(missing.missingProgram, "npx");
        programAvailable = true;
        const invalid = yield* Effect.flip(
          servicesApi.saveKey(native, { ...local, values: { token: markers[3]! } }),
        );
        assert.equal(invalid.reason, "invalid_key");
        assert.isTrue(Option.isNone(yield* secrets.get(secretName)));
        const savedLocal = yield* servicesApi.saveKey(native, localKey);
        assert.equal(savedLocal.status, "key-saved");
        collected.push(
          invalid,
          savedLocal,
          setupTools(),
          yield* route(true),
          yield* store.list({}),
        );
        const initialized = yield* request(
          rpc("initialize", 1, {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          }),
        );
        const session = initialized.headers.get("mcp-session-id");
        assert.isNotNull(session);
        const post = (body: string) =>
          call(handler, path, {
            bearer: "session-a",
            body,
            headers: { "mcp-session-id": session! },
          });
        const catalogResponse = yield* post(rpc("tools/list", 2));
        const toolList = yield* Effect.promise(() => catalogResponse.text());
        assert.include(toolList, "lookup");
        const action = yield* post(
          rpc("tools/call", 3, { name: "lookup", arguments: { testRedaction: true } }),
        );
        const output = yield* Effect.promise(() => action.text());
        collected.push(output, toolList);
        assert.include(output, "[redacted]");
        const pid = Number(/pid=(\d+)/u.exec(output)?.[1]);
        assert.isTrue(pid > 0);
        const alive = () => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        assert.isTrue(alive());
        yield* servicesApi.setEnabled(native, { ...local, enabled: false });
        yield* Effect.promise(async () => expect.poll(alive, { timeout: 3000 }).toBe(false));
        yield* servicesApi.remove(local);
        assert.isTrue(Option.isNone(yield* secrets.get(secretName)));
        const missingUv = yield* catalog({
          ...localManifest,
          connection: { type: "stdio", command: "uvx", args: ["local-test==1.2.3"] },
        });
        yield* servicesApi.install(native, missingUv);
        const uv = (yield* servicesApi.snapshot())[0];
        assert.equal(uv?.status, "missing-program");
        assert.equal(uv?.missingProgram, "uvx");
        yield* servicesApi.remove(missingUv);
        collected.push(yield* (yield* ServerSettings.ServerSettingsService).getSettings);
        yield* Effect.logInfo("Checked local service simulations");
        assert.isAbove(logs.length, 0);
        assert.isTrue(spans.some((span) => span.name === "ServiceKeys.save"));
        const outputs = JSON.stringify(
          [collected, logs, spans.map((s) => [s.name, Array.from(s.attributes), s.events])],
          (_, value) => (typeof value === "bigint" ? String(value) : value),
        );
        for (const marker of markers) assert.notInclude(outputs, marker);
      }).pipe(
        Effect.provideService(SpawnExecutableResolution, (command) =>
          programAvailable && command === "npx" ? process.execPath : undefined,
        ),
        Effect.provideService(HostProcess.Environment, {
          VIBEBOSS_PLUGIN_MARKET_URL: upstream.base + "/index.json",
          VIBEBOSS_COMMUNITY_CATALOG_URL: upstream.base + "/",
          VIBEBOSS_COMMUNITY_TEST_PUBLIC_KEY: Buffer.from(pub).toString("base64"),
        }),
        Effect.provide([
          ServerSettings.layerTest(configured),
          ServerConfig.layerTest(".", { prefix: "vb-service-test-" }),
          Layer.succeedContext(services),
        ]),
      );
    }).pipe(Effect.scoped, Effect.provide([NodeServices.layer, FetchHttpClient.layer])),
);
