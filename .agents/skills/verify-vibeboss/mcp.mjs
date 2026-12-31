// Run from apps/server with node --input-type=module < ../../.claude/skills/verify-vibeboss/mcp.mjs
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Transport from "./src/mcp/McpHttpServer.ts";
import * as Access from "./src/mcp/McpToolAccess.ts";
import * as Registry from "./src/mcp/McpSessionRegistry.ts";
import * as Settings from "./src/serverSettings.ts";

const token = NodeCrypto.randomBytes(24).toString("hex");
const scope = {
  environmentId: EnvironmentId.make("qa"),
  requestNamespace: "qa",
  thread: {
    threadId: ThreadId.make("qa"),
    providerSessionId: "qa",
    providerInstanceId: ProviderInstanceId.make("qa"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};
const toolkit = Toolkit.make(
  Tool.make("probe", {
    description: "Test only",
    success: Schema.Struct({ ok: Schema.Boolean }),
  }),
);
let hits = 0;
const service = Transport.layerMcpTransport(
  Transport.toolkitRegistration(
    toolkit,
    Access.toLayer(toolkit, {
      probe: Access.reads(() =>
        Effect.sync(() => {
          hits++;
          return { ok: true };
        }),
      ),
    }),
  ),
).pipe(
  Layer.provide(Settings.layerTest()),
  Layer.provide(
    Layer.mock(Registry.McpSessionRegistry)({
      resolve: (value) => Effect.succeed(value === token ? scope : undefined),
    }),
  ),
);
const childCode = `
import { registerHooks } from "node:module";
import * as NodeChildProcess from "node:child_process";
if (process.env.QA_BASE) {
  const source = NodeChildProcess.execFileSync("git", ["show", process.env.QA_BASE + ":apps/server/src/mcp/AcpMcpStdioBridge.ts"], {encoding:"utf8"});
  registerHooks({load(url, context, next) {
    return url.endsWith("/AcpMcpStdioBridge.ts") ? {format:"module-typescript", source, shortCircuit:true} : next(url,context);
  }});
}
const send = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const res = await send(url,init);
  const h = new Headers(init.headers);
  const body = JSON.parse(init.body);
  console.error(JSON.stringify({method: body.method, status:res.status, version:h.get("mcp-protocol-version"),
    route:h.get("mcp-method"), name:h.get("mcp-name"), session:h.has("mcp-session-id"),
    reason:res.ok ? undefined : (await res.clone().text()).slice(0,200)}));
  return res;
};
const {runAcpMcpCliFastPath} = await import("./src/mcp/AcpMcpStdioBridge.ts");
await runAcpMcpCliFastPath("acp-mcp-bridge",[]);
`;
const _meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "qa", version: "1" },
};
const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
const discover = request(1, "server/discover", { _meta });
async function bridge(endpoint, base, modern) {
  console.log("bridge", base || "current", modern ? "discover" : "legacy");
  const child = NodeChildProcess.spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", childCode],
    {
      env: {
        ...process.env,
        QA_BASE: base,
        T3_ACP_MCP_ENDPOINT: endpoint,
        T3_ACP_MCP_AUTHORIZATION: "Bearer " + token,
      },
      timeout: 30000,
    },
  );
  const done = NodeEvents.once(child, "close");
  const lines = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const traces = [];
  NodeReadline.createInterface({ input: child.stderr }).on("line", (line) => {
    console.log(line);
    if (line.startsWith("{")) traces.push(JSON.parse(line));
  });
  async function send(msg) {
    child.stdin.write(JSON.stringify(msg) + "\n");
    if (msg.id === undefined) return;
    const { value } = await lines.next();
    NodeAssert.ok(value, "bridge closed before reply");
    const reply = JSON.parse(value);
    NodeAssert.equal(reply.id, msg.id);
    return reply;
  }
  try {
    NodeAssert.ok(!child.spawnargs.join(" ").includes(token));
    if (modern) {
      const first = await send(discover);
      if (base) {
        console.log(first.error);
        NodeAssert.equal(first.error?.code, -32603);
      } else {
        NodeAssert.ok(first.result.supportedVersions.includes("2026-07-28"));
        const list = await send(request(2, "tools/list", { _meta }));
        NodeAssert.ok(list.result.tools.some((t) => t.name === "probe"));
        const called = await send(
          request(3, "tools/call", { _meta, name: "probe", arguments: {} }),
        );
        console.log("probe", called.result.structuredContent);
        NodeAssert.deepEqual(called.result.structuredContent, { ok: true });
      }
    } else {
      const init = await send(
        request(1, "initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "qa", version: "1" },
        }),
      );
      NodeAssert.equal(init.result.protocolVersion, "2025-06-18");
      await send(request(undefined, "notifications/initialized", {}));
      const list = await send(request(2, "tools/list", { _meta: { progressToken: 42 } }));
      NodeAssert.ok(list.result.tools.some((t) => t.name === "probe"));
    }
  } finally {
    child.stdin.end();
    NodeAssert.equal((await done)[0], 0);
  }
  NodeAssert.deepEqual(
    traces.map((t) => t.status),
    modern ? (base ? [400] : [200, 200, 200]) : [200, 202, 200],
  );
  if (!modern) {
    NodeAssert.equal(traces[0].route, null);
    NodeAssert.ok(traces.every((t) => !t.name));
    NodeAssert.ok(traces.slice(1).every((t) => (base ? !t.route : t.route === t.method)));
    NodeAssert.equal(traces[0].version, null);
    NodeAssert.ok(traces.slice(1).every((t) => t.session && t.version === "2025-06-18"));
  } else if (!base) {
    NodeAssert.ok(
      traces.every((t) => t.route === t.method && t.version === "2026-07-28" && !t.session),
    );
    NodeAssert.equal(traces[2].name, "probe");
  }
}
let endpoint;
const git = (...args) => NodeChildProcess.execFileSync("git", args, { encoding: "utf8" }).trim();
await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      yield* HttpRouter.serve(service, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      endpoint = "http://127.0.0.1:" + (yield* HttpServer.HttpServer).address.port + "/mcp";
      yield* Effect.promise(async () => {
        const ping = await fetch(endpoint, {
          method: "POST",
          headers: {
            authorization: "Bearer " + token,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "mcp-method": "server/discover",
            "mcp-protocol-version": "2026-07-28",
          },
          body: JSON.stringify(discover),
        });
        console.log(
          "pid",
          process.pid,
          "HEAD",
          git("rev-parse", "HEAD"),
          endpoint,
          "direct",
          ping.status,
        );
        NodeAssert.equal(ping.status, 200);
        NodeAssert.ok((await ping.json()).result.supportedVersions.includes("2026-07-28"));
        if (process.env.QA_BASE) {
          const base = git(
            "rev-parse",
            "--verify",
            "--end-of-options",
            process.env.QA_BASE + "^{commit}",
          );
          await bridge(endpoint, base, true);
          await bridge(endpoint, base, false);
        }
        await bridge(endpoint, "", true);
        await bridge(endpoint, "", false);
        NodeAssert.equal(hits, 1);
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
console.log("closed", endpoint, "probe executions", hits);
