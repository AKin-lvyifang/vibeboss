import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as SQLite from "@t3tools/shared/nodeSqliteClient";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as Config from "../../config.ts";
import { readGuide } from "../SkillMarketGuides.ts";
import { ensurePluginSchema, makeStore } from "./PluginStore.ts";
import { readTrial } from "./PluginTrial.ts";
import { makeRunner } from "./PluginRunner.ts";
import { makeKeys } from "./ServiceKeys.ts";
import type { Installation } from "./ServicePlugins.ts";

const projectId = ProjectId.make("local");
const client = { key: "one", native: false, readFiles: true };
const sample = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const example = readGuide("vibeboss-create-plugin")!;
  const code = (kind: string) =>
    [...example.matchAll(new RegExp("```" + kind + "\\n([\\s\\S]*?)\\n```", "gu"))].map(
      (match) => match[1]!,
    );
  const json = code("json");
  const manifest = { ...JSON.parse(json[0]!), ...JSON.parse(json[1]!) };
  const dir = path.join(root, "note");
  yield* fs.makeDirectory(dir);
  const put = (name: string, body: string) => fs.writeFileString(path.join(dir, name), body);
  yield* put("plugin.json", JSON.stringify(manifest));
  yield* put("SKILL.md", code("md")[0]!);
  yield* put("tools.js", code("js")[1]!);
  yield* put("panel.html", code("html")[1]!);
  yield* ensurePluginSchema;
  const store = yield* makeStore;
  const install = Effect.gen(function* () {
    const { plugin, files } = yield* readTrial(projectId, root, "note");
    yield* store.tryLocal(plugin, files, false);
    return plugin;
  });
  return { store, install, put, root };
});
const layer = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  SQLite.layer({ filename: ":memory:" }),
  Config.layerTest(".", { prefix: "vb-plugin-test-" }).pipe(Layer.provide(NodeServices.layer)),
);

const keyLayer = ServerSecretStore.layer.pipe(
  Layer.provideMerge(Config.layerTest(".", { prefix: "vb-service-key-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const keyCheck = Effect.fnUntraced(function* (
  id: string,
  connection: Installation["plugin"]["connection"] = {
    type: "http",
    url: "https://example.test/mcp",
  },
) {
  const name = { zh: id, en: id };
  const placement =
    connection.type === "stdio"
      ? { type: "env" as const, name: "TEST_KEY" }
      : { type: "header" as const, name: "X-Api-Key" };
  const item: Installation = {
    serverName: "example",
    enabled: true,
    credentialVersion: "1",
    plugin: {
      id,
      connection,
      name,
      summary: name,
      about: name,
      example: name,
      category: "dev",
      author: "Example",
      version: "1.0.0",
      digest: "a".repeat(64),
      actions: { read: [], write: [], always: [] },
      auth: {
        type: "key",
        fields: [{ id: "key", label: name, helpUrl: "https://example.test", placement }],
      },
    },
  };
  const keys = yield* makeKeys;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const stored = secrets.get("service-key-" + id);
  const save = keys
    .save(item, { key: "dummy-key" })
    .pipe(Effect.match({ onFailure: (e) => e.reason, onSuccess: () => "saved" }));
  return { save, stored };
});

it.effect.each([
  { body: "invalid key\n", expected: "invalid_key" },
  { body: "invalid format", expected: "unavailable" },
])("Tencent Maps HTTP 400 resolves to $expected", ({ body, expected }) =>
  Effect.gen(function* () {
    const { save, stored } = yield* keyCheck("vibeboss.tencent-maps");
    const result = yield* save.pipe(
      Effect.provideService(FetchHttpClient.Fetch, async () => new Response(body, { status: 400 })),
    );
    assert.equal(result, expected);
    assert.isTrue(Option.isNone(yield* stored));
  }).pipe(Effect.provide(keyLayer)),
);

it.effect.each([
  {
    id: "gitee",
    reply: {
      error: {
        code: -32603,
        message:
          "[api_error] API returned error status: 401 (code: 401, details: 401 Unauthorized: Access token does not exist)",
      },
    },
    expected: "invalid_key",
  },
  {
    id: "gitee",
    reply: { error: { code: -32603, message: "API returned error status: 429" } },
    expected: "saved",
  },
  {
    id: "gitee",
    reply: { error: { code: -32603, message: "Insufficient permission to read user information" } },
    expected: "saved",
  },
  {
    id: "gitee",
    reply: new Response("Too many requests", { status: 429 }),
    expected: "unavailable",
  },
  { id: "gitee", reply: new Response("Not a JSON-RPC response"), expected: "unavailable" },
  {
    id: "volcengine-ark",
    reply: {
      result: {
        isError: true,
        structuredContent: { ok: false, error: { code: "AuthenticationError", http_status: 401 } },
      },
    },
    expected: "invalid_key",
  },
  {
    id: "volcengine-ark",
    reply: {
      result: {
        isError: true,
        structuredContent: { ok: false, error: { code: "RateLimitExceeded", http_status: 429 } },
      },
    },
    expected: "saved",
  },
  {
    id: "volcengine-ark",
    reply: { result: { content: [{ type: "text", text: "No tasks" }] } },
    expected: "saved",
  },
])("checks $id over HTTP before saving a key ($expected, %#)", ({ id, reply, expected }) =>
  Effect.gen(function* () {
    const pluginId = "vibeboss." + id;
    const { save, stored } = yield* keyCheck(pluginId);
    const versions: Array<string | null> = [];
    const calls: unknown[] = [];
    const ark = id === "volcengine-ark";
    const name = ark ? "list_tasks" : "get_user_info";
    // Changing a key must leave the old one usable if verification fails.
    const previous = new TextEncoder().encode('{"key":"previous"}');
    if (!ark)
      yield* (yield* ServerSecretStore.ServerSecretStore).set("service-key-" + pluginId, previous);
    const result = yield* save.pipe(
      Effect.provideService(FetchHttpClient.Fetch, async (_, init) => {
        const { method, params } = (await new Response(init?.body).json()) as {
          method: string;
          params: unknown;
        };
        versions.push(new Headers(init?.headers).get("mcp-protocol-version"));
        if (method === "initialize")
          return Response.json({ result: { protocolVersion: "2025-03-26" } });
        if (method === "notifications/initialized") return new Response(null, { status: 202 });
        if (method === "tools/list") return Response.json({ result: { tools: [{ name }] } });
        calls.push(params);
        if (reply instanceof Response) return reply;
        return ark
          ? new Response("event: message\ndata: " + JSON.stringify(reply) + "\n\n", {
              headers: { "content-type": "text/event-stream" },
            })
          : Response.json(reply);
      }),
    );
    assert.equal(result, expected);
    if (expected === "saved")
      assert.deepEqual(
        Option.getOrThrow(yield* stored),
        new TextEncoder().encode('{"key":"dummy-key"}'),
      );
    else if (ark) assert.isTrue(Option.isNone(yield* stored));
    else assert.deepEqual(Option.getOrThrow(yield* stored), previous);
    assert.deepEqual(versions, [null, "2025-03-26", "2025-03-26", "2025-03-26"]);
    assert.deepEqual(calls, [{ name, arguments: ark ? { page_num: 1, page_size: 1 } : {} }]);
  }).pipe(Effect.provide(keyLayer)),
);

it.effect.each([
  {
    id: "yuque",
    tool: "yuque_get_user",
    text: "Tool execution failed: bad X-Auth-Token (Unauthorized)",
    expected: "invalid_key",
  },
  {
    id: "yuque",
    tool: "yuque_get_user",
    text: "Tool execution failed: insufficient permissions",
    expected: "saved",
  },
  {
    id: "minimax-hailuo",
    tool: "list_voices",
    text: "Failed to list voices: API Error: login fail: Please carry the API secret key",
    expected: "invalid_key",
  },
  {
    id: "minimax-hailuo",
    tool: "list_voices",
    text: "Failed to list voices: API Error: rate limit",
    expected: "saved",
  },
])("checks $id over stdio before saving a key ($expected)", ({ id, tool, text, expected }) =>
  Effect.gen(function* () {
    const script = `
      const [name, text] = process.argv.slice(1);
      require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        const result = method === "initialize" ? { protocolVersion: "2025-06-18" }
          : method === "tools/list" ? { tools: [{ name }] }
          : method === "tools/call" && params.name === name
            ? { isError: name === "yuque_get_user", content: [{ type: "text", text }] }
            : { content: [{ type: "text", text: "unrelated" }] };
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });
    `;
    const { save, stored } = yield* keyCheck("vibeboss." + id, {
      type: "stdio",
      command: "npx",
      args: ["-e", script, tool, text],
    });
    assert.equal(yield* save, expected);
    assert.equal(Option.isSome(yield* stored), expected === "saved");
  }).pipe(
    Effect.provideService(SpawnExecutableResolution, () => process.execPath),
    Effect.provide(keyLayer),
  ),
);

it.effect("retains trial data across edits and rejects pending writes to an obsolete version", () =>
  Effect.gen(function* () {
    const { store, install, put, root } = yield* sample;
    assert.equal((yield* Effect.flip(readTrial(projectId, root, "../note"))).field, "dir");
    const plugin = yield* install;
    const first = yield* store.installed(plugin.id);
    const saved = [{ projectId, key: "note", value: "saved" }];
    yield* store.commit(first, saved);
    const edit = yield* store.installed(plugin.id);
    yield* put("panel.html", "<main>Updated</main>");
    const next = yield* install;
    assert.equal(next.id, plugin.id);
    assert.notEqual(next.id, "sample.note");
    assert.notEqual(next.digest, plugin.digest);
    assert.equal(
      (yield* Effect.flip(store.commit(edit, [{ projectId, key: "note", value: "late" }]))).reason,
      "changed",
    );
    const { at } = yield* store.remove(next);
    assert.equal((yield* Effect.flip(store.installed(next.id))).reason, "not_found");
    yield* store.undoRemove(client, { id: next.id, at });
    assert.deepEqual(yield* store.readStorage(next.id, projectId), saved);
    assert.deepEqual(yield* store.readStorage("sample.note", projectId), []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live(
  "stops a runaway script, separates load and tool failures, and leaves the next call usable",
  () =>
    Effect.gen(function* () {
      const runner = yield* makeRunner;
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const stop = yield* Effect.abortSignal;
      const run = (code: string) =>
        runner(
          {
            runtime: "quickjs",
            code,
            tool: "load",
            input: {},
            surface: "panel",
            projects: [],
            storage: [],
            uses: [],
            callId: "invocation",
          },
          stop,
          root,
        );
      for (const [code, reason] of [
        ["function run(){", "load_failed"],
        ["function run(){throw new Error('bad input')}", "plugin_error"],
        ["function run(){for(;;){}}", "timeout"],
        ["function run(){new ArrayBuffer(40*1024*1024)}", "resource_limit"],
        ["function run(name,input,api){api.fetch('https://example.org')}", "denied"],
      ] as const)
        assert.equal((yield* Effect.flip(run(code))).reason, reason);
      assert.equal((yield* run("function run(){return {text:'ok'}}")).output.text, "ok");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps trials and delisted plugins manageable with only a cached catalog", () =>
  Effect.gen(function* () {
    const { store, install } = yield* sample;
    const trial = yield* install;
    const sql = yield* SqlClient.SqlClient;
    const plugin = { ...trial, id: "sample.note", label: "community" as const };
    const metadata = JSON.stringify({ plugin, enabled: true, revision: 1 });
    yield* sql`INSERT INTO vibeboss_plugins(id, metadata) VALUES(${plugin.id}, ${metadata})`;
    const installed = Effect.gen(function* () {
      return Option.getOrThrow(yield* Stream.runHead(store.subscribe)).installed;
    });
    assert.isUndefined((yield* installed).find((x) => x.plugin.id === plugin.id)?.delisted);
    yield* sql`INSERT INTO vibeboss_plugin_catalog(id,body) VALUES(1,'{"plugins":[]}')`;
    const entries = yield* installed;
    assert.equal(entries.length, 2);
    assert.isUndefined(entries.find((x) => x.plugin.id === trial.id)?.delisted);
    assert.isTrue(entries.find((x) => x.plugin.id === plugin.id)?.delisted);
    yield* store.setEnabled(client, { id: plugin.id, digest: plugin.digest, enabled: false });
    const { at } = yield* store.remove(plugin);
    assert.deepEqual(
      (yield* installed).map((x) => x.plugin.id),
      [trial.id],
    );
    yield* store.undoRemove(client, { id: plugin.id, at });
    const restored = (yield* installed).find((x) => x.plugin.id === plugin.id);
    assert.isTrue(restored?.delisted);
    assert.isFalse(restored?.enabled);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("enabling a broken plugin fails without turning it on or invoking a tool", () =>
  Effect.gen(function* () {
    const { store, install, put } = yield* sample;
    yield* put("tools.js", "throw new Error('private detail'); function run() {}");
    const broken = yield* install;
    const toggle = (plugin: typeof broken, enabled: boolean) =>
      store.setEnabled(client, { id: plugin.id, digest: plugin.digest, enabled });
    yield* toggle(broken, false);
    assert.equal((yield* Effect.flip(toggle(broken, true))).reason, "load_failed");
    assert.isFalse((yield* store.installed(broken.id)).enabled);
    yield* put("tools.js", "function run(){throw new Error('only on a tool call')}");
    const fixed = yield* install;
    yield* toggle(fixed, false);
    yield* toggle(fixed, true);
    assert.isTrue((yield* store.installed(fixed.id)).enabled);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
