import { tunnelPaths, type TunnelAction } from "@t3tools/contracts";
import {
  localTunnelMac,
  tunnelProofPath,
  mobileIngressMac,
  mobileIngressPath,
} from "@t3tools/shared/VibeBossTunnelProof";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Digest from "effect/crypto/Digest";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const Signed = Schema.Struct({ body: Schema.String, proof: Schema.String });
const Ready = Schema.Struct({
  status: Schema.Literal("ready"),
  hostname: Schema.String,
  connectorToken: Schema.NonEmptyString,
  generation: Schema.Int,
});
const Receipt = Schema.Struct({
  status: Schema.Literals(["registered", "released", "renewed"]),
  leaseId: Schema.optionalKey(Schema.NonEmptyString),
  generation: Schema.Int,
});
const Failure = Schema.Struct({ error: Schema.String });

export const retryAfterSeconds = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const raw = response.headers["retry-after"]?.trim() ?? "";
  const seconds = /^\d+$/.test(raw)
    ? Number(raw)
    : Math.ceil((Date.parse(raw) - (yield* Clock.currentTimeMillis)) / 1000);
  return Number.isFinite(seconds) ? Math.max(2, seconds) : 5;
});

export const makeClient = Effect.fnUntraced(function* () {
  const client = yield* HttpClient.HttpClient;
  const mac = yield* Mac.Mac;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const post = (url: string, body: string, header: string, value: string, entitlement?: string) =>
    client.execute(
      HttpClientRequest.post(url).pipe(
        HttpClientRequest.bodyText(body, "application/json"),
        HttpClientRequest.setHeader(header, value),
        HttpClientRequest.setHeaders(entitlement ? { "x-vibeboss-entitlement": entitlement } : {}),
      ),
    );
  return Effect.fnUntraced(
    function* (
      local: string,
      secret: string,
      aud: string,
      action: TunnelAction,
      generation: number,
      entitlement?: string,
    ) {
      const data = yield* encode({
        aud,
        action,
        generation,
        ...(entitlement
          ? {
              entitlementHash: Base64Url.encode(
                yield* digest.digest(Digest.sha256, new TextEncoder().encode(entitlement)),
              ),
            }
          : action === "register"
            ? { purpose: "release" }
            : {}),
        jti: yield* random.uuidV4(),
        iat: Math.floor((yield* Clock.currentTimeMillis) / 1000),
      });
      const signature = yield* localTunnelMac(secret, data).pipe(
        Effect.provideService(Mac.Mac, mac),
      );
      const signed = yield* post(local + tunnelProofPath, data, "x-vibeboss-local", signature).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Signed)),
      );
      const response = yield* post(
        aud + tunnelPaths[action],
        signed.body,
        "x-vibeboss-proof",
        signed.proof,
        entitlement,
      );
      if (response.status !== 200) {
        // Proxies may return plain text or HTML with a valid Retry-After header.
        const { error } = yield* HttpClientResponse.schemaBodyJson(Failure)(response).pipe(
          Effect.orElseSucceed(() => ({ error: "unavailable" })),
        );
        return {
          status: "failed" as const,
          error,
          delay: yield* retryAfterSeconds(response),
        };
      }
      if (action === "claim") {
        const value = yield* HttpClientResponse.schemaBodyJson(Ready)(response);
        const suffix = aud.startsWith("http://127.0.0.1:") ? ".tunnel.test" : ".vibeboss.io";
        if (
          !/^vb-[a-f0-9]{32}$/.test(value.hostname.slice(0, -suffix.length)) ||
          !value.hostname.endsWith(suffix)
        )
          return { status: "failed" as const, error: "invalid", delay: 5 };
        return value;
      }
      return yield* HttpClientResponse.schemaBodyJson(Receipt)(response);
    },
    Effect.scoped,
    Effect.timeout("30 seconds"),
    Effect.withTracerEnabled(false),
    Effect.orElseSucceed(() => ({ status: "failed" as const, error: "offline", delay: 5 })),
  );
});

export const makeIngressClient = Effect.fnUntraced(function* () {
  const client = yield* HttpClient.HttpClient;
  const mac = yield* Mac.Mac;
  let revision = 0;
  return Effect.fnUntraced(
    function* (local: string, secret: string, hostname: string | null, managed: boolean) {
      const body = yield* encode({ revision: ++revision, hostname, managed });
      const signature = yield* mobileIngressMac(secret, body).pipe(
        Effect.provideService(Mac.Mac, mac),
      );
      const response = yield* client.execute(
        HttpClientRequest.post(local + mobileIngressPath).pipe(
          HttpClientRequest.bodyText(body, "application/json"),
          HttpClientRequest.setHeader("x-vibeboss-local", signature),
        ),
      );
      return response.status === 204
        ? (true as const)
        : { retryAfter: yield* retryAfterSeconds(response) };
    },
    Effect.scoped,
    Effect.timeout("3 seconds"),
    Effect.withTracerEnabled(false),
    Effect.orElseSucceed(() => ({ retryAfter: 0 })),
  );
});
