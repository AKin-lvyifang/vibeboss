import {
  tunnelPaths,
  tunnelProofType,
  type TunnelProof,
  type TunnelRequest,
} from "@t3tools/contracts";
import { hostKeyThumbprint } from "@t3tools/shared/hostRequest";
import {
  localTunnelMac,
  tunnelProofPath,
  mobileIngressMac,
  mobileIngressPath,
} from "@t3tools/shared/VibeBossTunnelProof";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Base64 from "effect/encoding/Base64";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse, HttpServer } from "effect/http";
import { SessionStore } from "../auth/SessionStore.ts";
import { EnvironmentSigningKey } from "../cloud/environmentKeys.ts";
import { ServerConfig } from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";

const encodeBody = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      action: Schema.Literals(["register", "claim", "renew", "release"]),
      invite: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
      generation: Schema.optionalKey(Schema.Int),
      iat: Schema.Int,
      jti: Schema.String.check(Schema.isPattern(/^[\w-]{22,80}$/)),
      aud: Schema.String.check(
        Schema.isPattern(
          /^https:\/\/vibeboss-tunnels\.[a-z0-9-]+\.workers\.dev$|^http:\/\/127\.0\.0\.1:\d{1,5}$/,
        ),
      ),
    }),
  ),
);

const sign = Effect.fn("VibeBossTunnel.sign")(function* (text: string, authorization: string) {
  const { desktopBootstrapSecret, mode } = yield* ServerConfig;
  if (mode !== "desktop" || !desktopBootstrapSecret) return;
  const expected = yield* localTunnelMac(desktopBootstrapSecret, text);
  const encoder = new TextEncoder();
  if (!Mac.timingSafeEqual(encoder.encode(expected), encoder.encode(authorization))) return;
  const { iat, aud, jti, action, generation, invite } = yield* decode(text);
  if (Math.abs(Math.floor((yield* Clock.currentTimeMillis) / 1000) - iat) > 30) return;
  const address = (yield* HttpServer.HttpServer).address;
  if (typeof address === "string" || !("port" in address) || !address.port) return;
  let input: TunnelRequest;
  if (action === "register") input = { action, ...(invite ? { invite } : {}) };
  else {
    if (generation === undefined || generation < 0) return;
    input =
      action === "claim" ? { action, generation, port: address.port } : { action, generation };
  }
  const body = yield* encodeBody(input);
  const key = yield* EnvironmentSigningKey;
  const fingerprint = hostKeyThumbprint(key.publicKey);
  if (!fingerprint) return;
  const der = yield* Effect.fromResult(
    Base64.decode(key.publicKey.replace(/-----(BEGIN|END) PUBLIC KEY-----|\s/gu, "")),
  );
  const payload = {
    v: 1,
    method: "POST",
    path: tunnelPaths[action],
    aud,
    jti,
    iat,
    exp: iat + 300,
    environmentId: yield* (yield* ServerEnvironmentIdentity).getEnvironmentId,
    fingerprint,
    publicKey: Base64Url.encode(der),
    sha256: Base64Url.encode(
      yield* (yield* Digest.Digest).digest(Digest.sha256, encoder.encode(body)),
    ),
  } satisfies TunnelProof;
  return { body, proof: yield* key.sign({ typ: tunnelProofType, payload }) };
});

export const layer = HttpRouter.add(
  "POST",
  tunnelProofPath,
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const mac = req.headers["x-vibeboss-local"];
    const refused = HttpServerResponse.empty({ status: 403 });
    if (
      !mac ||
      mac.length !== 43 ||
      req.headers.origin ||
      req.headers["x-forwarded-for"] ||
      req.headers["cf-ray"]
    )
      return refused;
    const text = yield* req.text;
    if (text.length > 1024) return refused;
    const result = yield* sign(text, mac);
    return result
      ? HttpServerResponse.jsonUnsafe(result, { headers: { "cache-control": "no-store" } })
      : refused;
  }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 403 })),
    Effect.withTracerEnabled(false),
  ),
);

const decodeIngress = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      revision: Schema.Int,
      managed: Schema.optionalKey(Schema.Boolean),
      hostname: Schema.NullOr(Schema.String),
    }),
  ),
);

export const ingressControl = HttpRouter.add(
  "POST",
  mobileIngressPath,
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const mac = req.headers["x-vibeboss-local"];
    const refused = HttpServerResponse.empty({ status: 403 });
    const { desktopBootstrapSecret, mode } = yield* ServerConfig;
    if (
      mode !== "desktop" ||
      !desktopBootstrapSecret ||
      !mac ||
      mac.length !== 43 ||
      req.headers.origin ||
      req.headers["x-forwarded-for"] ||
      req.headers["cf-ray"]
    )
      return refused;
    const text = yield* req.text;
    if (text.length > 1024) return refused;
    const expected = yield* mobileIngressMac(desktopBootstrapSecret, text);
    const encoder = new TextEncoder();
    if (!Mac.timingSafeEqual(encoder.encode(expected), encoder.encode(mac))) return refused;
    const { revision, hostname, managed } = yield* decodeIngress(text);
    const updated = (yield* SessionStore).mobileAccess?.update(revision, hostname, managed);
    return updated ? HttpServerResponse.empty({ status: 204 }) : refused;
  }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 403 })),
    Effect.withTracerEnabled(false),
  ),
);

// Gate the whole HTTP router, including public descriptors, assets and WebSocket upgrades.
export const ingressGuard = HttpRouter.middleware(
  (app) =>
    Effect.gen(function* () {
      const route = (yield* SessionStore).mobileAccess;
      if (route?.blocked(yield* HttpServerRequest.HttpServerRequest))
        return HttpServerResponse.empty({ status: 503, headers: { "cache-control": "no-store" } });
      return yield* app;
    }),
  { global: true },
);
