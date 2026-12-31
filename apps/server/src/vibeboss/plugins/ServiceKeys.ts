import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ServicePluginError, type ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Request from "effect/http/HttpClientRequest";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as Config from "../../config.ts";
import { makeCommandLauncher } from "../../mcp/CommandRelay.ts";
import { makeStdioRoute, type Connect, type StdioServer } from "../../mcp/StdioMcp.ts";
import type { Installation } from "./ServicePlugins.ts";
import { routeKey } from "./ServiceRoutes.ts";

type Values = Readonly<Record<string, string>>;
const codec = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decode = Schema.decodeUnknownOption(codec);
const encode = Schema.encodeSync(codec);
const stringify = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const fields = Schema.Record(Schema.String, Schema.Unknown);
const decodeReply = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([Schema.Struct({ result: fields }), Schema.Struct({ error: fields })]),
  ),
);
const failure = (reason: ServicePluginError["reason"]) => new ServicePluginError({ reason });
const unavailable = () => failure("unavailable");
const invalid = () => failure("invalid_key");
const nameOf = (plugin: ServiceListing) => "service-key-" + plugin.id;
const hello = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "VibeBoss", version: "1" },
  },
};
const list = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };

// These services allow anonymous discovery. Check the supplied key once before replacing it.
type KeyQuery = { name: string; arguments: Record<string, number> };
const keyQueries = new Map<string, KeyQuery>([
  ["vibeboss.yuque", { name: "yuque_get_user", arguments: {} }],
  ["vibeboss.minimax-hailuo", { name: "list_voices", arguments: {} }],
  ["vibeboss.gitee", { name: "get_user_info", arguments: {} }],
  ["vibeboss.volcengine-ark", { name: "list_tasks", arguments: { page_num: 1, page_size: 1 } }],
]);
const call = (params: KeyQuery) => ({ jsonrpc: "2.0", id: 3, method: "tools/call", params });
const arkAuthError = Schema.is(
  Schema.Struct({
    error: Schema.Struct({
      code: Schema.Literal("AuthenticationError"),
      http_status: Schema.Literal(401),
    }),
  }),
);
const checkQuery = Effect.fnUntraced(function* (
  query: KeyQuery,
  { result, error }: { result?: typeof fields.Type; error?: typeof fields.Type },
) {
  if (error) {
    if (
      query.name === "get_user_info" &&
      typeof error.message === "string" &&
      error.message.includes("401 Unauthorized: Access token does not exist")
    )
      return yield* invalid();
    return yield* unavailable();
  }
  if (query.name === "list_tasks" && arkAuthError(result?.structuredContent))
    return yield* invalid();
  if (!result || !Array.isArray(result.content)) return yield* unavailable();
  const text = result.content[0]?.text;
  if (typeof text === "string") {
    if (
      query.name === "yuque_get_user" &&
      text.startsWith("Tool execution failed: bad X-Auth-Token")
    )
      return yield* invalid();
    // MiniMax returns ordinary text even when the query fails.
    if (query.name === "list_voices" && text.startsWith("Failed to list voices:"))
      return yield* text.startsWith("Failed to list voices: API Error: login fail:")
        ? invalid()
        : unavailable();
  }
  if (result.isError) return yield* unavailable();
});

export const redactSecrets = (secrets: readonly string[]) => {
  const variants = new Set(
    secrets
      .filter(Boolean)
      .flatMap((secret) => [
        secret,
        encodeURIComponent(secret),
        new URLSearchParams({ v: secret }).toString().slice(2),
        stringify(secret).slice(1, -1),
      ]),
  );
  return (line: string) => {
    for (const text of variants) line = line.replaceAll(text, "[redacted]");
    return line;
  };
};
function material(plugin: ServiceListing, values: Values) {
  const url = plugin.connection.type === "http" ? new URL(plugin.connection.url) : undefined;
  const headers: Record<string, string> =
    plugin.connection.type === "http" ? { ...plugin.connection.headers } : {};
  const env: Record<string, string> = {};
  const fields =
    plugin.auth.type === "github"
      ? [
          {
            id: "token",
            placement: { type: "header" as const, name: "Authorization", prefix: "Bearer " },
          },
        ]
      : plugin.auth.type === "key"
        ? plugin.auth.fields
        : [];
  if (!fields.length || Object.keys(values).length !== fields.length) return;
  for (const { id, placement } of fields) {
    const value = values[id];
    if (!Object.hasOwn(values, id) || !value?.trim() || /[\r\n]/u.test(value)) return;
    if (placement.type === "header") headers[placement.name] = (placement.prefix ?? "") + value;
    if (placement.type === "query") url?.searchParams.set(placement.name, value);
    if (placement.type === "env") env[placement.name] = value;
  }
  return { url: url?.href, headers, env, clean: redactSecrets(Object.values(values)) };
}
type Material = NonNullable<ReturnType<typeof material>>;

const verifyHttp = Effect.fn("ServiceKeys.verifyHttp")(
  function* (key: Material, query: KeyQuery | undefined) {
    if (!key.url) return yield* invalid();
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    const post = Effect.fnUntraced(function* (body: unknown, headers?: Record<string, string>) {
      const req = Request.post(key.url!).pipe(
        Request.setHeaders({
          accept: "application/json, text/event-stream",
          ...headers,
        }),
        Request.bodyText(stringify(body), "application/json"),
        Request.setHeaders(key.headers),
      );
      const response = yield* client.execute(req).pipe(Effect.mapError(unavailable));
      if (response.status === 401 || response.status === 403) return yield* invalid();
      if (
        response.status === 400 &&
        (yield* response.text.pipe(Effect.mapError(unavailable))).trim() === "invalid key"
      )
        return yield* invalid();
      if (response.status < 200 || response.status >= 300) return yield* unavailable();
      return response;
    });
    const reply = Effect.fnUntraced(function* (response: Effect.Success<ReturnType<typeof post>>) {
      const raw = response.headers["content-type"]?.includes("text/event-stream")
        ? yield* response.stream.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.filter(
              (line) => line.startsWith("data:") && Option.isSome(decodeReply(line.slice(5))),
            ),
            Stream.runHead,
            Effect.map((s) => Option.getOrUndefined(s)?.slice(5)),
            Effect.mapError(unavailable),
          )
        : yield* response.text.pipe(Effect.mapError(unavailable));
      const parsed = raw && Option.getOrUndefined(decodeReply(raw));
      if (!parsed) return yield* query ? unavailable() : invalid();
      return parsed;
    });
    const opened = yield* post(hello);
    const session = opened.headers["mcp-session-id"];
    const handshake = yield* reply(opened);
    const version = "result" in handshake && handshake.result.protocolVersion;
    if (typeof version !== "string" || !version) return yield* invalid();
    const headers = {
      "mcp-protocol-version": version,
      ...(session ? { "mcp-session-id": session } : {}),
    };
    yield* post({ jsonrpc: "2.0", method: "notifications/initialized" }, headers);
    const tools = yield* reply(yield* post(list, headers));
    if (!("result" in tools) || !Array.isArray(tools.result.tools)) return yield* invalid();
    if (query) yield* checkQuery(query, yield* reply(yield* post(call(query), headers)));
  },
  Effect.scoped,
  Effect.provide(FetchHttpClient.layer),
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
  Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
  Effect.timeoutOrElse({ duration: "20 seconds", orElse: () => Effect.fail(unavailable()) }),
);

export const makeKeys = Effect.gen(function* () {
  const secrets = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore),
  );
  const resolve = yield* SpawnExecutableResolution;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const start = yield* makeCommandLauncher;
  const cwd = (yield* Config.ServerConfig).stateDir;
  const program = (command: string) =>
    Effect.promise(async () => resolve(command, platform, environment));
  const missing = Effect.fn("ServiceKeys.missing")(function* (plugin: ServiceListing) {
    const connection = plugin.connection;
    return connection.type === "stdio" && !(yield* program(connection.command))
      ? connection.command
      : undefined;
  });
  const read = Effect.fn("ServiceKeys.read")(function* (plugin: ServiceListing) {
    if (!secrets) return yield* unavailable();
    const stored = yield* secrets.get(nameOf(plugin)).pipe(Effect.mapError(unavailable));
    const values = Option.getOrUndefined(
      Option.flatMap(stored, (bytes) => decode(new TextDecoder().decode(bytes))),
    );
    const key = values && material(plugin, values);
    if (!key) return yield* invalid();
    return key;
  });
  const command = (item: Installation): StdioServer => {
    const connection = item.plugin.connection;
    if (connection.type !== "stdio") throw new Error("Missing command");
    return {
      name: routeKey(item.serverName),
      transport: { type: "stdio", command: connection.command, args: connection.args, env: [] },
    };
  };
  const launch = Effect.fn("ServiceKeys.launch")(function* (
    item: Installation,
    key: Material,
    push: Parameters<Connect>[0],
    threadId?: ThreadId,
  ) {
    const connection = item.plugin.connection;
    if (connection.type !== "stdio") return yield* unavailable();
    const binary = yield* program(connection.command);
    if (!binary) return yield* unavailable();
    const server = command(item);
    const env = { ...environment, ...connection.env, ...key.env };
    return yield* start(
      threadId ? { threadId } : {},
      { ...server, transport: { ...server.transport, command: binary } },
      { agent: item.serverName, cwd },
      env,
      push,
      key.clean,
    );
  });
  const verifyCommand = Effect.fn("ServiceKeys.verifyCommand")(function* (
    item: Installation,
    key: Material,
    query: KeyQuery | undefined,
  ) {
    const child = yield* launch(item, key, () => {});
    const checked = yield* Effect.tryPromise({
      try: async (signal) => {
        await child.initialize(hello);
        const response = await child.ask(list, signal);
        if (!Array.isArray(response.result?.tools)) throw new Error("Unavailable tools");
        return query ? child.ask(call(query), signal) : undefined;
      },
      catch: query ? unavailable : invalid,
    }).pipe(
      Effect.ensuring(Effect.sync(child.close)),
      Effect.timeoutOrElse({ duration: "30 seconds", orElse: () => Effect.fail(unavailable()) }),
    );
    if (query && checked) yield* checkQuery(query, checked);
  });
  const save = Effect.fn("ServiceKeys.save")(function* (item: Installation, values: Values) {
    if (!secrets) return yield* unavailable();
    const key = material(item.plugin, values);
    if (!key) return yield* invalid();
    const query = keyQueries.get(item.plugin.id);
    if (item.plugin.connection.type === "stdio") yield* verifyCommand(item, key, query);
    else yield* verifyHttp(key, query);
    yield* secrets
      .set(nameOf(item.plugin), new TextEncoder().encode(encode(values)))
      .pipe(Effect.mapError(unavailable));
  });
  const remove = Effect.fn("ServiceKeys.remove")(function* (item: Installation) {
    if (!secrets) return yield* unavailable();
    yield* secrets.remove(nameOf(item.plugin)).pipe(Effect.mapError(unavailable));
  });
  const route = (item: Installation, observe: (line: string) => void) => {
    if (!item.hasKey) return undefined;
    if (item.plugin.connection.type === "http") return { http: () => read(item.plugin) };
    return {
      stdio: Effect.fn("ServiceKeys.stdio")(function* (threadId: ThreadId) {
        const run = Effect.runPromiseWith(yield* Effect.context<never>());
        const connect: Connect = (push) =>
          run(
            Effect.gen(function* () {
              const key = yield* read(item.plugin);
              const child = yield* launch(item, key, push, threadId);
              return {
                ...child,
                get closed() {
                  return child.closed;
                },
                ask: async (message, signal) => {
                  const response = await child.ask(message, signal);
                  if (message.method === "tools/list") observe(stringify(response));
                  return response;
                },
              };
            }),
          );
        let session = 0;
        return yield* makeStdioRoute(
          command(item),
          connect,
          undefined,
          () => item.credentialVersion + "-" + ++session,
          Effect.void,
        );
      }),
    };
  };
  return { save, remove, missing, route };
});
export type KeyRoute = NonNullable<ReturnType<Effect.Success<typeof makeKeys>["route"]>>;
