import type { D1Database } from "@cloudflare/workers-types";
import {
  tunnelPaths,
  tunnelProofType,
  type TunnelProof,
  type TunnelRequest,
} from "../../../packages/contracts/src/vibebossTunnel.ts";

export interface Settings {
  DB: D1Database;
  ACCOUNT: string;
  ZONE: string;
  DOMAIN: string;
  AUDIENCE: string;
  DNS_LIMIT: string;
  TUNNEL_LIMIT: string;
  TUNNEL_API_TOKEN: string;
}

export class Failure {
  readonly message: string;
  readonly status: number;
  readonly retry: number;
  constructor(status: number, code: string, retry = 0) {
    this.message = code;
    this.status = status;
    this.retry = retry;
  }
}
// oxlint-disable-next-line effecttsgo/global-date -- workerd supplies the clock, including for scheduled events.
export const now = () => Math.floor(Date.now() / 1000);
const encoder = new TextEncoder();
function decode(text: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(text)) throw new Failure(401, "invalid-proof");
  return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
}
async function hash(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
function parseBody(body: string, path: string): TunnelRequest {
  const request = JSON.parse(body) as TunnelRequest;
  const action = request?.action;
  if (!Object.hasOwn(tunnelPaths, action) || tunnelPaths[action] !== path)
    throw new Failure(400, "invalid-request");
  const allowed =
    action === "register"
      ? ["action", "invite"]
      : action === "claim"
        ? ["action", "generation", "port"]
        : ["action", "generation"];
  if (
    Object.keys(request).some((k) => !allowed.includes(k)) ||
    (action === "register"
      ? request.invite !== undefined &&
        (typeof request.invite !== "string" || !/^[\w-]{24,128}$/.test(request.invite))
      : !Number.isSafeInteger(request.generation) || request.generation < 0) ||
    (action === "claim" &&
      (!Number.isInteger(request.port) || request.port < 1 || request.port > 65535))
  )
    throw new Failure(400, "invalid-request");
  return request;
}
async function verify(req: Request, env: Settings, body: string) {
  const path = new URL(req.url).pathname;
  const proof = req.headers.get("X-VibeBoss-Proof") ?? "";
  const [header, data, sig, ...more] = proof.split(".");
  const bad = new Failure(401, "invalid-proof");
  if (!header || !data || !sig || more.length || proof.length > 4096) throw bad;
  const parse = (value: string) => JSON.parse(new TextDecoder().decode(decode(value)));
  const meta = parse(header);
  const p = parse(data) as TunnelProof;
  const time = now();
  if (
    meta.typ !== tunnelProofType ||
    meta.alg !== "EdDSA" ||
    p.v !== 1 ||
    p.aud !== env.AUDIENCE ||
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
  const db = env.DB;
  const known = await db
    .prepare("SELECT fingerprint FROM invites WHERE environment=?")
    .bind(p.environmentId)
    .first<string>("fingerprint");
  if (!known && input.action === "register" && input.invite) {
    const digest = await hash(encoder.encode(input.invite));
    const bucket = await hash(
      encoder.encode(
        Math.floor(now() / 86400) + "|" + (req.headers.get("CF-Connecting-IP") ?? "local"),
      ),
    );
    await db
      .prepare(
        "UPDATE OR IGNORE invites SET environment=?,fingerprint=?,registration_bucket=? WHERE digest=? AND environment IS NULL AND (SELECT count(*) FROM invites WHERE registration_bucket=?)<3",
      )
      .bind(p.environmentId, p.fingerprint, bucket, digest, bucket)
      .run();
  }
  if (
    (known ??
      (await db
        .prepare("SELECT fingerprint FROM invites WHERE environment=?")
        .bind(p.environmentId)
        .first<string>("fingerprint"))) !== p.fingerprint
  )
    throw new Failure(403, "invite-required");
  const spent = await db
    .prepare("INSERT OR IGNORE INTO proofs VALUES(?,?,?)")
    .bind(p.fingerprint, p.jti, p.exp + 30)
    .run();
  if (!spent.meta.changes) throw new Failure(401, "replayed");
  return { environment: p.environmentId, input };
}
