import {
  type DesktopCommunityCommand,
  CommunityInputError,
  CommunityReply,
} from "@t3tools/contracts/vibebossCommunity";
import { VibeBossProfile } from "@t3tools/contracts/vibebossMobileAccess";
import { Hostname } from "@t3tools/shared/HostProcess";
import { localTunnelMac, tunnelProofPath } from "@t3tools/shared/VibeBossTunnelProof";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import { retryAfterSeconds } from "./FreeTunnelClient.ts";

const origin = "https://vibeboss.io";
const communityOrigin = "https://api.echoink.cn/api/vb/community/";
const decodeCommunity = HttpClientResponse.schemaBodyJson(CommunityReply);
const offline: CommunityReply = { type: "error", reason: "offline" };
const clientId = "vibeboss-desktop";
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const identity = Schema.Struct({
  environmentId: Schema.NonEmptyString,
  publicKey: Schema.NonEmptyString,
});
const proof = Schema.Struct({ proof: Schema.NonEmptyString });
const begin = Schema.Struct({
  requestId: Schema.NonEmptyString,
  userCode: Schema.String.check(Schema.isPattern(/^\d{6}$/)),
  expiresAt: Schema.Int,
  intervalSeconds: Schema.Int,
});
const exchange = Schema.Struct({
  session: Schema.NonEmptyString,
  deviceId: Schema.NonEmptyString,
  expiresAt: Schema.Int,
});
const pending = Schema.Struct({ intervalSeconds: Schema.Int });
const failure = Schema.Struct({ error: Schema.String, retryAfter: Schema.optionalKey(Schema.Int) });
const account = Schema.Struct({
  email: Schema.NonEmptyString,
  profile: Schema.optionalKey(VibeBossProfile),
  serverTimeAt: Schema.Int,
  state: Schema.Literals(["none", "active", "expired"]),
  kind: Schema.NullOr(Schema.Literals(["subscription", "lifetime", "trial"])),
  endsAt: Schema.NullOr(Schema.Int),
  nextStartsAt: Schema.NullOr(Schema.Int),
  binding: Schema.Struct({
    deviceId: Schema.NullOr(Schema.String),
    name: Schema.NullOr(Schema.String),
    version: Schema.Int,
    isCurrentDevice: Schema.Boolean,
  }),
  trial: Schema.Struct({ accountRemaining: Schema.Int, canStart: Schema.Boolean }),
});
export type AccountStatus = typeof account.Type;
const grant = Schema.Struct({
  lease: Schema.NonEmptyString,
  expiresAt: Schema.Int,
  serverTimeAt: Schema.Int,
  bindingVersion: Schema.Int,
});
class AccountError extends Schema.TaggedError<AccountError>()("AccountError", {
  code: Schema.String,
  delay: Schema.Int,
}) {}

const isAccountError = Schema.is(AccountError);
const isInputError = Schema.is(CommunityInputError);

export const makeClient = Effect.fnUntraced(function* (platform: string) {
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const mac = yield* Mac.Mac;
  const hostname = yield* Hostname;
  let local = "";
  let secret = "";
  const hash = (value: string) =>
    digest
      .digest(Digest.sha256, new TextEncoder().encode(value))
      .pipe(Effect.map(Base64Url.encode));
  const sign = Effect.fnUntraced(function* (action: string, body?: string) {
    const text = yield* encode({
      action,
      aud: origin,
      jti: yield* random.uuidV4(),
      iat: Math.floor((yield* Clock.currentTimeMillis) / 1000),
      sha256: body ? yield* hash(body) : undefined,
    });
    const signature = yield* localTunnelMac(secret, text).pipe(Effect.provideService(Mac.Mac, mac));
    return yield* http
      .execute(
        HttpClientRequest.post(local + tunnelProofPath).pipe(
          HttpClientRequest.bodyText(text, "application/json"),
          HttpClientRequest.setHeader("x-vibeboss-local", signature),
        ),
      )
      .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
  });
  const send = Effect.fnUntraced(function* (
    action: "desktop/start" | "desktop/exchange" | "desktop/logout" | "status" | "trials" | "lease",
    session?: string,
    data?: unknown,
  ) {
    const url = origin + "/api/vb/" + action;
    let req = action === "status" ? HttpClientRequest.get(url) : HttpClientRequest.post(url);
    if (session) req = HttpClientRequest.setHeader(req, "authorization", "Bearer " + session);
    if (data) {
      const body = yield* encode(data);
      req = HttpClientRequest.bodyText(req, body, "application/json");
      if (action !== "desktop/start") {
        const signed = yield* HttpClientResponse.schemaBodyJson(proof)(yield* sign(action, body));
        req = HttpClientRequest.setHeader(req, "x-vibeboss-proof", signed.proof);
      }
    }
    const response = yield* http.execute(req);
    if (response.status === 200 || response.status === 202) return response;
    const result = yield* HttpClientResponse.schemaBodyJson(failure)(response).pipe(Effect.option);
    const code =
      result._tag === "Some"
        ? result.value.error
        : response.status === 429
          ? "RATE_LIMITED"
          : "UNAVAILABLE";
    const delay = Math.max(
      yield* retryAfterSeconds(response),
      result._tag === "Some" ? (result.value.retryAfter ?? 0) : 0,
    );
    return yield* new AccountError({ code, delay });
  });
  // Nothing containing a session, proof, verifier or account response goes into tracing or IPC errors.
  const bounded = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
    operation.pipe(
      Effect.timeout("15 seconds"),
      Effect.scoped,
      Effect.withTracerEnabled(false),
      Effect.mapError((error) =>
        isAccountError(error) ? error : new AccountError({ code: "UNAVAILABLE", delay: 5 }),
      ),
    );
  return {
    community: Effect.fn("Account.community")(
      function* (session: string, command: DesktopCommunityCommand) {
        let request;
        if (command.type === "mine") {
          const query = new URLSearchParams({
            item: command.item,
            reviewIds: command.reviewIds.join(","),
          });
          request = HttpClientRequest.get(communityOrigin + "mine?" + query.toString());
        } else if (command.type === "profile") {
          if (command.action === "nickname") {
            request = HttpClientRequest.bodyText(
              HttpClientRequest.post(communityOrigin + "profile"),
              yield* encode({ nickname: command.nickname }),
              "application/json",
            );
          } else {
            const form = new FormData();
            if (command.action === "avatar") {
              if (command.png.byteLength > 5 * 1024 * 1024)
                return {
                  type: "error",
                  reason: "invalid",
                  code: "BODY_TOO_LARGE",
                } satisfies CommunityReply;
              form.set(
                "avatar",
                new File([new Uint8Array(command.png)], "avatar.png", { type: "image/png" }),
              );
            } else form.set("reset", "1");
            request = HttpClientRequest.bodyFormData(
              HttpClientRequest.post(communityOrigin + "profile/avatar"),
              form,
            );
          }
        } else {
          const { type: _, ...data } = command;
          const path =
            command.type === "remove"
              ? "review/remove"
              : command.type === "review"
                ? "review"
                : "reports";
          request = HttpClientRequest.bodyText(
            HttpClientRequest.post(communityOrigin + path),
            yield* encode(data),
            "application/json",
          );
        }
        const response = yield* http.execute(
          HttpClientRequest.setHeader(request, "authorization", "Bearer " + session),
        );
        if (response.status === 200) {
          const reply = yield* decodeCommunity(response);
          return reply.type === command.type ? reply : offline;
        }
        if (response.status === 413)
          return {
            type: "error",
            reason: "invalid",
            code: "BODY_TOO_LARGE",
          } satisfies CommunityReply;
        if (response.status === 400) {
          const error = yield* HttpClientResponse.schemaBodyJson(failure)(response).pipe(
            Effect.option,
          );
          const code = error._tag === "Some" ? error.value.error : undefined;
          return {
            type: "error",
            reason: "invalid",
            ...(isInputError(code) ? { code } : {}),
          } satisfies CommunityReply;
        }
        const reason =
          response.status === 401
            ? "login"
            : response.status === 403
              ? "forbidden"
              : response.status === 404
                ? "not_found"
                : response.status === 409
                  ? "conflict"
                  : response.status === 429
                    ? "rate_limit"
                    : "offline";
        return {
          type: "error",
          reason,
          ...(response.status === 429 ? { retryAfter: yield* retryAfterSeconds(response) } : {}),
        } satisfies CommunityReply;
      },
      bounded,
      Effect.orElseSucceed(() => offline),
    ),
    attach: (url: string, key?: string) => {
      local = url;
      secret = key ?? "";
    },
    login: Effect.gen(function* () {
      const device = yield* HttpClientResponse.schemaBodyJson(identity)(yield* sign("identity"));
      const codeVerifier = Base64Url.encode(yield* random.randomBytes(32));
      const result = yield* HttpClientResponse.schemaBodyJson(begin)(
        yield* send("desktop/start", undefined, {
          ...device,
          clientId,
          name: hostname.trim().slice(0, 128) || platform,
          platform,
          codeChallenge: yield* hash(codeVerifier),
          codeChallengeMethod: "S256",
        }),
      );
      return {
        ...result,
        codeVerifier,
        authorizationUrl: origin + "/authorize?request=" + encodeURIComponent(result.requestId),
      };
    }).pipe(bounded),
    exchange: Effect.fnUntraced(function* (requestId: string, codeVerifier: string) {
      const res = yield* send("desktop/exchange", undefined, { clientId, requestId, codeVerifier });
      return res.status === 202
        ? yield* HttpClientResponse.schemaBodyJson(pending)(res)
        : yield* HttpClientResponse.schemaBodyJson(exchange)(res);
    }, bounded),
    status: (session: string) =>
      send("status", session).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(account)),
        bounded,
      ),
    trial: (session: string, expectedVersion: number, requestId: string) =>
      send("trials", session, { expectedVersion, requestId }).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(account)),
        bounded,
      ),
    issue: (session: string, expectedVersion: number, bindIfFree: boolean, requestId: string) =>
      send("lease", session, { expectedVersion, bindIfFree, requestId }).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(grant)),
        bounded,
      ),
    logout: (session: string) => send("desktop/logout", session).pipe(bounded, Effect.ignore),
  };
});
