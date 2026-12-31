// Run from the repository root with Node 24. Nothing is signed with a release key.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { bytesToSign } from "@t3tools/shared/VibeBossCommunityCatalog";
import { serviceDigest } from "@t3tools/shared/VibeBossServicePluginCatalog";
import * as Effect from "effect/Effect";

const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ed25519");
function sign(kind, scope, data) {
  const payload = JSON.stringify(data);
  const bytes = bytesToSign(kind, scope, payload);
  return { payload, signature: NodeCrypto.sign(null, bytes, privateKey).toString("base64") };
}
const tools = ["lookup", "edit", "pay"].map((name) => ({
  name,
  description: "Simulate " + name + " without any real changes",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" }, amount: { type: "number" } },
  },
}));
const catalogs = new Map();
const calls = [];
let access = "";
let expired = false;
const server = NodeHttp.createServer(async (req, res) => {
  const url = new URL(req.url, base);
  const path = url.pathname;
  const json = (data, status = 200) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(data));
  };
  if (catalogs.has(path)) return json(catalogs.get(path));
  if (path === "/api/vb/community/policy") return json({ revision: 1, entries: [] });
  if (path === "/api/vb/community/stats") return json({ asOf: Date.now(), items: {} });
  if (path === "/api/vb/community/reviews")
    return json({ score: null, count: 0, stars: [0, 0, 0, 0, 0], rows: [], nextCursor: null });
  if (path === "/api/vb/community/downloads") return json({});
  if (path === "/calls") return json(calls);
  if (path === "/expire" && req.method === "POST") {
    expired = true;
    return json({ expired });
  }
  if (path === "/.well-known/oauth-protected-resource/oauth")
    return json({ resource: base + "/oauth", authorization_servers: [base] });
  if (path === "/.well-known/oauth-authorization-server")
    return json({
      issuer: base,
      authorization_endpoint: base + "/authorize",
      token_endpoint: base + "/token",
      registration_endpoint: base + "/register",
      token_endpoint_auth_methods_supported: ["none"],
    });
  if (path === "/register") return json({ client_id: "simulation" }, 201);
  if (path === "/authorize") {
    const redirect = URL.parse(url.searchParams.get("redirect_uri"));
    if (
      redirect?.hostname !== "127.0.0.1" ||
      redirect.pathname !== "/callback" ||
      redirect.protocol !== "http:"
    )
      return json({}, 400);
    redirect.searchParams.set("state", url.searchParams.get("state"));
    redirect.searchParams.set("code", "simulation");
    res.writeHead(302, { location: redirect.href });
    return res.end();
  }
  if (path === "/token") {
    access = NodeCrypto.randomUUID();
    expired = false;
    return json({ access_token: access, token_type: "Bearer", expires_in: 3600 });
  }
  if (!["/public", "/oauth", "/header", "/query"].includes(path)) return json({}, 404);
  if (req.method !== "POST") return json({}, 405);
  const accepted =
    path === "/public" ||
    (path === "/header" && req.headers["x-credential"] === "local-header") ||
    (path === "/query" && url.searchParams.get("key") === "local-query") ||
    (path === "/oauth" && access && !expired && req.headers.authorization === "Bearer " + access);
  if (!accepted) return json({ error: "invalid_token" }, 401);
  let body = "";
  for await (const chunk of req) body += chunk;
  let message;
  try {
    message = JSON.parse(body);
  } catch {
    return json({}, 400);
  }
  const { id, method, params } = message;
  if (id === undefined) {
    res.writeHead(202);
    return res.end();
  }
  if (method === "tools/call") calls.push({ path, tool: params.name });
  const result =
    method === "initialize" || method === "server/discover"
      ? {
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "mock", version: "1" },
        }
      : method === "tools/list"
        ? { tools }
        : method === "tools/call"
          ? { content: [{ type: "text", text: "Simulated " + params.name }] }
          : {};
  return json({ jsonrpc: "2.0", id, result });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + server.address().port;
const services = [];
for (const [kind, title] of [
  ["public", "免登录"],
  ["oauth", "网页登录"],
  ["header", "请求头"],
  ["query", "网址参数"],
  ["env", "本机程序"],
]) {
  const name = { zh: "本地模拟 · " + title, en: "Local " + kind };
  const item = {
    id: "vibeboss.demo-" + kind,
    version: "1.0.0",
    name,
    author: "Local",
    summary: name,
    about: name,
    example: {
      zh: "依次调用 lookup、edit、pay，模拟金额 10。",
      en: "Simulate lookup, edit and pay with amount 10.",
    },
    category: "dev",
    connection:
      kind === "env"
        ? {
            type: "stdio",
            command: "npx",
            args: ["--offline", "--no-install", "local-simulation@1.2.3"],
          }
        : { type: "http", url: base + "/" + kind },
    auth:
      kind === "public"
        ? { type: "none" }
        : kind === "oauth"
          ? { type: "oauth" }
          : {
              type: "key",
              fields: [
                {
                  id: "token",
                  label: { zh: "测试值 local-" + kind, en: "Test value local-" + kind },
                  helpUrl: base + "/calls",
                  placement: {
                    type: kind,
                    name: kind === "env" ? "TEST_KEY" : kind === "header" ? "X-Credential" : "key",
                  },
                },
              ],
            },
    actions: { read: ["lookup"], write: ["edit"], always: ["pay"] },
  };
  const digest = await Effect.runPromise(serviceDigest(item));
  if (!digest) throw new Error("Invalid simulation: " + kind);
  services.push({ ...item, digest });
}
catalogs.set("/plugins/index.json", sign("plugin", "official", { plugins: [], services }));
catalogs.set(
  "/skills/index.json",
  sign("skill", "official", {
    format: 1,
    updatedAt: new Date().toISOString(),
    packageBase: "packages/",
    groups: [],
    featured: [],
    skills: [],
  }),
);
for (const kind of ["plugin", "skill"])
  catalogs.set(
    "/" + kind + "s/community/index.json",
    sign(kind, "community", {
      format: 1,
      kind,
      run: "test",
      checkedAt: new Date().toISOString(),
      items: [],
      results: [],
      bindings: [],
      garbage: [],
    }),
  );

const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vb-local-services-"));
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const shim = NodePath.join(tmp, "npx");
await NodeFSP.writeFile(
  shim,
  [
    "#!/bin/sh",
    '[ "$*" = "--offline --no-install local-simulation@1.2.3" ] || exit 127',
    "exec " +
      quote(process.execPath) +
      " " +
      quote(NodePath.join(import.meta.dirname, "mock-stdio.mjs")),
  ].join("\n") + "\n",
  { mode: 0o700 },
);
const home = NodePath.join(tmp, "app");
const env = {
  VIBEBOSS_PLUGIN_MARKET_URL: base + "/plugins/index.json",
  VIBEBOSS_SKILL_MARKET_URL: base + "/skills/index.json",
  VIBEBOSS_COMMUNITY_URL: base,
  VIBEBOSS_COMMUNITY_CATALOG_URL: base + "/",
  VIBEBOSS_COMMUNITY_TEST_PUBLIC_KEY: publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64"),
  VIBEBOSS_HOME: home,
  T3CODE_HOME: home,
  T3CODE_DEV_INSTANCE: "service-simulation",
};
const args = Object.entries(env)
  .map(([k, v]) => k + "=" + quote(v))
  .join(" ");
console.log("Run in a second terminal at the repository root");
console.log(
  "env PATH=" +
    quote(tmp) +
    ':"$PATH" ' +
    args +
    " node scripts/dev-runner.ts dev --home-dir " +
    quote(home),
);
console.log("Test values   local-header   local-query   local-env");
console.log("Expire login  curl -X POST " + base + "/expire");
console.log("See calls     curl " + base + "/calls");
