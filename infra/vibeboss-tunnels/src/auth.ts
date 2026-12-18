import type { D1Database } from "@cloudflare/workers-types";
import {
  tunnelEntitlementType,
  tunnelPaths,
  type TunnelEntitlement,
  type TunnelErrorCode,
  tunnelProofType,
  type TunnelProof,
  type TunnelRequest,
} from "../../../packages/contracts/src/vibebossTunnel.ts";

export interface Settings {
  DB: D1Database;
  ECHOINK_KEYS: { keys: { kid: string; alg: string; publicKey: JsonWebKey }[] };
  ACCOUNT: string;
  ZONE: string;
  DOMAIN: string;
  AUDIENCE: string;
  DNS_LIMIT: string;
  TUNNEL_LIMIT: string;
  TUNNEL_API_TOKEN: string;
}

export class Failure {
  readonly message: TunnelErrorCode;
  readonly status: number;
  readonly retry: number;
  constructor(status: number, code: TunnelErrorCode, retry = 0) {
    this.message = code;
    this.status = status;
    this.retry = retry;
  }
}
// oxlint-disable-next-line effecttsgo/global-date -- workerd supplies the clock, including for scheduled events.
export const now = () => Math.floor(Date.now() / 1000);
const encoder = new TextEncoder();
function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
function decode(text: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(text)) throw new Failure(401, "invalid-proof");
  const bytes = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
  if (encode(bytes) !== text) throw new Failure(401, "invalid-proof");
  return bytes;
}
const parse = (value: string) =>
  JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decode(value)));
async function hash(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return encode(new Uint8Array(digest));
}
function parseBody(body: string, path: string): TunnelRequest {
  const request = JSON.parse(body) as TunnelRequest;
  const action = request?.action;
  if (
    typeof action !== "string" ||
    !Object.hasOwn(tunnelPaths, action) ||
    tunnelPaths[action] !== path
  )
    throw new Failure(400, "invalid-request");
  const allowed =
    action === "register"
      ? ["action", "purpose"]
      : action === "claim"
        ? ["action", "generation", "port"]
        : ["action", "generation"];
  if (
    Object.keys(request).some((k) => !allowed.includes(k)) ||
    (action === "register"
      ? request.purpose !== undefined && request.purpose !== "release"
      : !Number.isSafeInteger(request.generation) || request.generation < 0) ||
    (action === "claim" &&
      (!Number.isInteger(request.port) || request.port < 1 || request.port > 65535))
  )
    throw new Failure(400, "invalid-request");
  return request;
}
async function verify(req: Request, env: Settings, body: string) {
  const { origin, pathname: path } = new URL(req.url);
  const proof = req.headers.get("X-VibeBoss-Proof") ?? "";
  const [header, data, sig, ...more] = proof.split(".");
  const bad = new Failure(401, "invalid-proof");
  if (!header || !data || !sig || more.length || proof.length > 4096) throw bad;
  const meta = parse(header);
  const p = parse(data) as TunnelProof;
  const time = now();
  if (
    meta.typ !== tunnelProofType ||
    meta.alg !== "EdDSA" ||
    p.v !== 1 ||
    p.aud !== env.AUDIENCE ||
    origin !== env.AUDIENCE ||
    p.path !== path ||
    p.method !== "POST" ||
    typeof p.environmentId !== "string" ||
    !/^[\w.-]{1,128}$/.test(p.environmentId) ||
    typeof p.jti !== "string" ||
    !/^[\w-]{22,80}$/.test(p.jti) ||
    !Number.isSafeInteger(p.iat) ||
    !Number.isSafeInteger(p.exp) ||
    p.exp <= time ||
    p.iat > time + 30 ||
    p.exp <= p.iat ||
    p.exp - p.iat > 300 ||
    p.sha256 !== (await hash(encoder.encode(body)))
  )
    throw bad;
  const keyBytes = decode(p.publicKey);
  if (keyBytes.length !== 44 || p.fingerprint !== (await hash(keyBytes))) throw bad;
  const key = await crypto.subtle.importKey("spki", keyBytes, "Ed25519", false, ["verify"]);
  if (
    !(await crypto.subtle.verify("Ed25519", key, decode(sig), encoder.encode(header + "." + data)))
  )
    throw bad;
  return p;
}

const nonempty = (value: unknown) => typeof value === "string" && value.trim().length > 0;
const seconds = (value: number) =>
  Number.isSafeInteger(value) && value > 0 && value <= 253402300799;

async function verifyAccess(raw: string | null, env: Settings) {
  const bad = new Failure(401, "invalid-entitlement");
  if (!raw) throw bad;
  const [header, data, sig, ...more] = raw.split(".");
  if (!header || !data || !sig || more.length) throw bad;
  const meta = parse(header);
  if (meta.typ !== tunnelEntitlementType || meta.alg !== "ES256" || !nonempty(meta.kid)) throw bad;
  const trusted = env.ECHOINK_KEYS.keys.find((entry) => entry.kid === meta.kid);
  if (
    trusted?.alg !== "ES256" ||
    trusted.publicKey.kty !== "EC" ||
    trusted.publicKey.crv !== "P-256" ||
    trusted.publicKey.d !== undefined
  )
    throw bad;
  const key = await crypto.subtle.importKey(
    "jwk",
    trusted.publicKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const signature = decode(sig);
  if (
    signature.length !== 64 ||
    !(await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature,
      encoder.encode(header + "." + data),
    ))
  )
    throw bad;
  const a = parse(data) as TunnelEntitlement;
  if (
    a.v !== 1 ||
    a.iss !== "echoink" ||
    a.aud !== "vibeboss-tunnels" ||
    a.scope !== "tunnel:use" ||
    ![a.sub, a.deviceId, a.environmentId, a.fingerprint].every(nonempty) ||
    !Number.isSafeInteger(a.bindingVersion) ||
    a.bindingVersion < 1 ||
    !seconds(a.iat) ||
    !seconds(a.exp) ||
    a.iat > now() + 30 ||
    a.exp <= a.iat ||
    a.exp - a.iat > 21600 ||
    (a.kind === "lifetime"
      ? a.entitlementExp !== null
      : (a.kind !== "subscription" && a.kind !== "trial") ||
        a.entitlementExp === null ||
        !seconds(a.entitlementExp) ||
        a.entitlementExp < a.exp)
  )
    throw bad;
  return a;
}

export async function authenticate(req: Request, env: Settings) {
  const reader = req.body?.getReader();
  if (!reader) throw new Failure(400, "invalid-length");
  const bytes = new Uint8Array(1024);
  let offset = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    if (offset + next.value.length > bytes.length) {
      await reader.cancel();
      throw new Failure(413, "invalid-length");
    }
    bytes.set(next.value, offset);
    offset += next.value.length;
  }
  const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset));
  const p = await verify(req, env, body).catch(() => {
    throw new Failure(401, "invalid-proof");
  });
  const input = parseBody(body, p.path);
  const raw = req.headers.get("X-VibeBoss-Entitlement");
  const release =
    input.action === "release" || (input.action === "register" && input.purpose === "release");
  if (raw !== null || p.entitlementHash !== undefined) {
    if (!raw || raw.length > 4096 || p.entitlementHash !== (await hash(encoder.encode(raw))))
      throw new Failure(401, "invalid-proof");
  }
  const access = release
    ? undefined
    : await verifyAccess(raw, env).catch(() => {
        throw new Failure(401, "invalid-entitlement");
      });
  if (access) {
    if (access.exp <= now()) throw new Failure(401, "access-expired");
    if (access.environmentId !== p.environmentId || access.fingerprint !== p.fingerprint)
      throw new Failure(403, "device-mismatch");
  }
  const db = env.DB;
  const enroll = input.action === "register" && access;
  const known = await db
    .prepare("SELECT fingerprint FROM machines WHERE environment=?")
    .bind(p.environmentId)
    .first<string>("fingerprint");
  if (known !== p.fingerprint && (known || !enroll)) throw new Failure(403, "device-mismatch");
  const spent = await db
    .prepare("INSERT OR IGNORE INTO proofs SELECT ?,?,? WHERE unixepoch()<?")
    .bind(p.fingerprint, p.jti, p.exp + 30, p.exp)
    .run();
  if (!spent.meta.changes) throw new Failure(401, "replayed");
  if (!known && enroll) {
    await db
      .prepare("INSERT OR IGNORE INTO machines SELECT ?,? WHERE unixepoch()<?")
      .bind(p.environmentId, p.fingerprint, enroll.exp)
      .run();
    if (
      (await db
        .prepare("SELECT fingerprint FROM machines WHERE environment=?")
        .bind(p.environmentId)
        .first<string>("fingerprint")) !== p.fingerprint
    )
      throw new Failure(403, "device-mismatch");
  }
  return { environment: p.environmentId, input, access };
}
