import * as NodeModule from "node:module";
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import { tunnelPaths, tunnelProofType } from "../../../packages/contracts/src/vibebossTunnel.ts";
const require = NodeModule.createRequire(import.meta.url);
const { Miniflare, Response } = require("miniflare");
const { build } = require("esbuild");
const { outputFiles } = await build({
  entryPoints: [import.meta.dirname + "/../src/worker.ts"],
  bundle: true,
  format: "esm",
  write: false,
});
const directory = import.meta.dirname + "/../migrations";
const migrations = await Promise.all(
  (await NodeFSP.readdir(directory))
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => NodeFSP.readFile(directory + "/" + name, "utf8")),
);
const digest = (value) => NodeCrypto.createHash("sha256").update(value).digest("base64url");
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const audience = "https://issuer.test";
const issuers = ["current", "previous"].map((kid) => ({
  kid,
  ...NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }),
}));
const keySet = {
  keys: issuers.map(({ kid, publicKey }) => ({
    kid,
    alg: "ES256",
    publicKey: publicKey.export({ format: "jwk" }),
  })),
};
export function machine(
  environmentId = NodeCrypto.randomUUID(),
  account = NodeCrypto.randomUUID(),
  version = 1,
) {
  const keys = NodeCrypto.generateKeyPairSync("ed25519");
  const spki = keys.publicKey.export({ format: "der", type: "spki" });
  const fingerprint = digest(spki);
  const deviceId = NodeCrypto.randomUUID();
  const entitlement = (patch = {}, header = {}) => {
    const iat = Math.floor(Date.now() / 1000);
    const signer = issuers.find((entry) => entry.kid === header.kid) ?? issuers[0];
    const body = {
      v: 1,
      iss: "echoink",
      aud: "vibeboss-tunnels",
      scope: "tunnel:use",
      sub: account,
      deviceId,
      environmentId,
      fingerprint,
      bindingVersion: version,
      kind: "lifetime",
      entitlementExp: null,
      iat,
      exp: iat + 21600,
      ...patch,
    };
    const data =
      encode({ typ: "vibeboss-tunnel-access+jwt", alg: "ES256", kid: signer.kid, ...header }) +
      "." +
      encode(body);
    return (
      data +
      "." +
      NodeCrypto.sign("sha256", Buffer.from(data), {
        key: signer.privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64url")
    );
  };
  return {
    environmentId,
    fingerprint,
    account,
    deviceId,
    entitlement,
    request(
      input,
      patch = {},
      lease = input.action === "release" || input.purpose === "release" ? null : entitlement(),
    ) {
      const body = JSON.stringify(input);
      const iat = Math.floor(Date.now() / 1000);
      const path = tunnelPaths[input.action];
      const claims = {
        environmentId,
        publicKey: spki.toString("base64url"),
        fingerprint,
        path,
        method: "POST",
        aud: audience,
        v: 1,
        jti: NodeCrypto.randomUUID(),
        iat,
        exp: iat + 300,
        sha256: digest(body),
        ...(lease && { entitlementHash: digest(lease) }),
        ...patch,
      };
      const data = encode({ typ: tunnelProofType, alg: "EdDSA" }) + "." + encode(claims);
      const proof =
        data +
        "." +
        NodeCrypto.sign(null, Buffer.from(data), keys.privateKey).toString("base64url");
      return { path, body, proof, entitlement: lease };
    },
  };
}
export function provider() {
  const tunnels = new Map(),
    records = new Map(),
    writes = [];
  const state = {
    tunnels,
    records,
    writes,
    requests: 0,
    fail: 0,
    lost: false,
    collision: false,
    wrong: false,
    async handle(request) {
      state.requests++;
      const url = new URL(request.url);
      const method = request.method;
      if (url.hostname !== "api.cloudflare.com") throw new Error("unexpected outbound request");
      if (state.fail) {
        const status = state.fail;
        state.fail = 0;
        return new Response(null, { status, headers: { "retry-after": "17" } });
      }
      const ok = (result, total_count) =>
        Response.json({ success: true, result, result_info: { total_count } });
      const [, kind, id, op] =
        url.pathname.match(
          /^\/client\/v4\/(?:accounts\/local|zones\/local)\/(dns_records|cfd_tunnel)(?:\/([^/]+))?(?:\/(\w+))?$/,
        ) ?? [];
      if (!kind) throw new Error("unexpected provider path");
      const dns = kind === "dns_records";
      const store = dns ? records : tunnels;
      if (method === "GET" && !id) {
        const name = url.searchParams.get("name");
        if (name && state.collision && dns) {
          state.collision = false;
          records.set("outside", { name, type: "A", id: "outside", content: "192.0.2.1" });
        }
        const page = [...store.values()].filter((x) => !name || x.name === name);
        return ok(page, page.length + (dns ? (state.otherDns ?? 0) : (state.otherTunnels ?? 0)));
      }
      if (method !== "GET") writes.push([method, kind, op].filter(Boolean).join(" "));
      if (method === "POST") {
        const body = await request.json();
        if ([...store.values()].some((x) => x.name === body.name))
          return new Response(null, { status: 409 });
        const row = { ...body, id: NodeCrypto.randomUUID(), ...(!dns && { status: "inactive" }) };
        store.set(row.id, row);
        if (state.lost && !dns) {
          state.lost = false;
          return new Response(null, { status: 504 });
        }
        return ok(row);
      }
      const row = store.get(id);
      if (!row) return new Response(null, { status: 404 });
      if (op === "configurations") {
        if (method === "PUT") row.rules = await request.json();
        return ok(state.wrong ? { config: { ingress: [] } } : row.rules);
      }
      if (op === "token") return ok(NodeCrypto.randomUUID());
      if (method === "GET") {
        if (!dns) await state.onRead?.(row);
        return ok(row);
      }
      if (method === "PATCH") row.rotated = true;
      if (method === "DELETE") {
        if (op === "connections") row.disconnected = row.rotated;
        else if (!dns && !row.disconnected) return new Response(null, { status: 409 });
        else store.delete(id);
      }
      return ok({});
    },
  };
  return state;
}
export async function fixture(
  issuer = audience,
  version = migrations.length,
  domain = "tunnel.test",
) {
  const api = provider();
  const mf = new Miniflare({
    modules: true,
    cf: false,
    script: outputFiles[0].text,
    compatibilityDate: "2026-05-15",
    d1Databases: ["DB"],
    bindings: {
      ECHOINK_KEYS: keySet,
      ACCOUNT: "local",
      ZONE: "local",
      DOMAIN: domain,
      AUDIENCE: issuer,
      DNS_LIMIT: "200",
      TUNNEL_LIMIT: "1000",
      TUNNEL_API_TOKEN: NodeCrypto.randomUUID(),
    },
    outboundService: (req) => api.handle(req),
  });
  const db = await mf.getD1Database("DB");
  const apply = async (scripts) =>
    db.batch(
      scripts
        .join("\n")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => db.prepare(s)),
    );
  await apply(migrations.slice(0, version));
  const send = async ({ path, body, proof, entitlement, origin = issuer }) => {
    const response = await mf.dispatchFetch(origin + path, {
      method: "POST",
      headers: {
        "X-VibeBoss-Proof": proof,
        ...(entitlement && { "X-VibeBoss-Entitlement": entitlement }),
        "content-type": "application/json",
      },
      body,
    });
    const data = await response.json();
    return {
      code: response.status,
      status: data.status ?? data.error,
      generation: data.generation,
      leaseId: data.leaseId,
      hostname: data.hostname,
      retry: response.headers.get("retry-after"),
    };
  };
  const register = async (m = machine()) => {
    const result = await send(m.request({ action: "register" }));
    if (result.status !== "registered") throw new Error(result.status);
    return m;
  };
  return {
    api,
    send,
    db,
    register,
    mf,
    upgrade: (end) => apply(migrations.slice(version, end)),
    cron: async () => {
      const worker = await mf.getWorker();
      await worker.scheduled();
    },
  };
}
