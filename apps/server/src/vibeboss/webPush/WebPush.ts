import {
  AuthOrchestrationReadScope,
  type AuthSessionId,
  WebPushEndpoint,
  WebPushPayload,
  type WebPushSubscription,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as FiberMap from "effect/FiberMap";
import { loadUndici } from "../../outboundHttp.ts";
import webPush from "web-push";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";

const secretName = "vibeboss-web-push-vapid";
const keyPair = Schema.fromJsonString(
  Schema.Struct({
    publicKey: Schema.String,
    privateKey: Schema.String,
  }),
);
const decodeKeys = Schema.decodeUnknownEffect(keyPair);
const encodeKeys = Schema.encodeEffect(keyPair);
const encodePayload = Schema.encodeEffect(Schema.fromJsonString(WebPushPayload));
class WebPushDeliveryError extends Schema.TaggedError<WebPushDeliveryError>()(
  "WebPushDeliveryError",
  { cause: Schema.Defect() },
) {}
// A brief outage of the network or the push service should not lose an alert.
const RETRY_DELAYS = ["5 seconds", "30 seconds", "2 minutes"] as const;
const validEndpoint = Schema.is(WebPushEndpoint);
const titles = {
  zh: {
    completed: "做完了",
    failed: "出错了",
    approval: "等你确认",
    input: "等你输入",
    test: "测试通知",
  },
  en: {
    completed: "Completed",
    failed: "Failed",
    approval: "Approval needed",
    input: "Input needed",
    test: "Test notification",
  },
};
export type Alert = Omit<Exclude<WebPushPayload, { kind: "test" }>, "version" | "title" | "tag"> & {
  readonly at: number;
};
interface Subscription {
  readonly sessionId: AuthSessionId;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly createdAt: string;
  readonly locale: "zh" | "en";
}

function payloadFor(locale: Subscription["locale"], alert: Alert | undefined): WebPushPayload {
  if (!alert)
    return {
      version: 1,
      kind: "test",
      title: titles[locale].test,
      body: "VibeBoss",
      tag: "vibeboss:test",
    };
  const { kind, environmentId, threadId } = alert;
  const chars = Array.from(alert.body.trim());
  return {
    version: 1,
    kind,
    environmentId,
    threadId,
    title: titles[locale][kind],
    body: chars.length > 80 ? chars.slice(0, 79).join("") + "…" : chars.join(""),
    tag: `vibeboss:${environmentId}:${threadId}`,
  };
}

export class WebPush extends Context.Service<
  WebPush,
  {
    readonly config: Effect.Effect<
      { publicKey: string },
      ServerSecretStore.SecretStoreError | Schema.SchemaError
    >;
    readonly hasSubscriptions: () => boolean;
    readonly registered: (sessionId: AuthSessionId, endpoint: string) => boolean;
    readonly subscribe: (
      sessionId: AuthSessionId,
      subscription: WebPushSubscription,
    ) => Effect.Effect<void, SqlError.SqlError>;
    readonly unsubscribe: (
      sessionId: AuthSessionId,
      endpoint: string,
    ) => Effect.Effect<void, SqlError.SqlError>;
    readonly test: (sessionId: AuthSessionId, endpoint: string) => Effect.Effect<boolean>;
    /** Retries temporary failures while `stillNeeded` holds, so a handled request is not announced late. */
    readonly notify: (alert: Alert, stillNeeded?: Effect.Effect<boolean>) => Effect.Effect<void>;
  }
>()("t3/vibeboss/webPush/WebPush") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const sessionStore = yield* SessionStore.SessionStore;
  const sql = yield* SqlClient.SqlClient;
  const lock = yield* Semaphore.make(1);
  const keys = yield* Effect.cached(
    Effect.gen(function* () {
      const existing = yield* secrets.get(secretName);
      if (Option.isSome(existing))
        return yield* decodeKeys(new TextDecoder().decode(existing.value));
      const generated = webPush.generateVAPIDKeys();
      yield* secrets
        .create(secretName, new TextEncoder().encode(yield* encodeKeys(generated)))
        .pipe(Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () => Effect.void));
      const stored = yield* secrets.get(secretName);
      return yield* decodeKeys(
        Option.isSome(stored) ? new TextDecoder().decode(stored.value) : null,
      );
    }),
  );

  const rows = yield* sql<Subscription>`SELECT endpoint, session_id AS "sessionId", p256dh, auth,
    created_at AS "createdAt", locale FROM vibeboss_web_push_subscriptions`;
  const subscriptions = new Map(rows.map((row) => [row.endpoint, row]));

  const watchers = yield* FiberMap.make<string>();
  const unsubscribe = Effect.fn("WebPush.unsubscribe")(
    function* (
      sessionId: AuthSessionId,
      endpoint: string,
      previous?: Subscription,
      fromWatcher = false,
    ) {
      const current = subscriptions.get(endpoint);
      // A late 410 for the previous pairing must not remove its replacement.
      if (current?.sessionId !== sessionId || (previous && previous !== current)) return;
      yield* sql`DELETE FROM vibeboss_web_push_subscriptions WHERE endpoint=${endpoint} AND session_id=${sessionId}`;
      subscriptions.delete(endpoint);
      if (!fromWatcher) yield* FiberMap.remove(watchers, endpoint);
    },
    Effect.uninterruptible,
    lock.withPermit,
  );

  const active = Effect.fn("WebPush.active")(function* (row: Subscription) {
    const session = yield* sessions.getById({ sessionId: row.sessionId });
    const now = yield* DateTime.now;
    if (
      Option.isSome(session) &&
      session.value.revokedAt === null &&
      DateTime.isGreaterThan(session.value.expiresAt, now) &&
      session.value.scopes.includes(AuthOrchestrationReadScope)
    )
      return true;
    yield* unsubscribe(row.sessionId, row.endpoint, row);
    return false;
  });
  // SessionStore also follows browser renewals, so expiry does not need a polling loop.
  const watch = (row: Subscription) =>
    FiberMap.run(
      watchers,
      row.endpoint,
      sessionStore.awaitInvalidation(row.sessionId).pipe(
        Effect.andThen(unsubscribe(row.sessionId, row.endpoint, row, true)),
        Effect.catch(() => Effect.logWarning("Web push subscription cleanup failed")),
      ),
    );
  yield* Effect.forEach(rows, watch, { discard: true });

  const subscribe = Effect.fn("WebPush.subscribe")(
    function* (sessionId: AuthSessionId, input: WebPushSubscription) {
      const {
        endpoint,
        keys: { p256dh, auth },
        locale = "zh",
      } = input;
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`INSERT INTO vibeboss_web_push_subscriptions(endpoint, session_id, p256dh, auth, created_at, locale)
      VALUES (${endpoint}, ${sessionId}, ${p256dh}, ${auth}, ${createdAt}, ${locale})
      ON CONFLICT(endpoint) DO UPDATE SET session_id=excluded.session_id, p256dh=excluded.p256dh,
        auth=excluded.auth, created_at=excluded.created_at, locale=excluded.locale`;
      const row = { sessionId, endpoint, p256dh, auth, createdAt, locale };
      subscriptions.set(endpoint, row);
      yield* watch(row);
    },
    Effect.uninterruptible,
    lock.withPermit,
  );

  const deliver = Effect.fn("WebPush.deliver")(
    function* (row: Subscription, alert?: Alert) {
      const { sessionId, endpoint, p256dh, auth } = row;
      if (!validEndpoint(endpoint)) return "rejected" as const;
      const vapid = yield* keys;
      if (!(yield* active(row)) || subscriptions.get(endpoint) !== row) return "rejected" as const;
      const payload = yield* encodePayload(payloadFor(row.locale, alert));
      const status = yield* Effect.tryPromise({
        try: async (signal) => {
          const details = webPush.generateRequestDetails(
            { endpoint, keys: { p256dh, auth } },
            payload,
            {
              TTL: 4 * 60 * 60,
              contentEncoding: "aes128gcm",
              vapidDetails: { subject: "https://vibeboss.io", ...vapid },
            },
          );
          // Undici's global dispatcher is managed by NetworkEgress. request does not follow redirects.
          const response = await loadUndici().request(endpoint, {
            method: "POST",
            headers: details.headers,
            body: details.body,
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          });
          await response.body.dump();
          return response.statusCode;
        },
        catch: (cause) => new WebPushDeliveryError({ cause }),
      });
      if (status === 404 || status === 410) yield* unsubscribe(sessionId, endpoint, row);
      if (status >= 200 && status < 300) return "sent" as const;
      return status === 429 || status >= 500 ? ("retry" as const) : ("rejected" as const);
    },
    Effect.catch(() =>
      Effect.logWarning("Web push delivery failed").pipe(Effect.as("retry" as const)),
    ),
  );

  return WebPush.of({
    config: keys.pipe(Effect.map(({ publicKey }) => ({ publicKey }))),
    hasSubscriptions: () => subscriptions.size > 0,
    registered: (sessionId, endpoint) => subscriptions.get(endpoint)?.sessionId === sessionId,
    subscribe,
    unsubscribe,
    test: Effect.fn("WebPush.test")(function* (sessionId, endpoint) {
      const row = subscriptions.get(endpoint);
      return row?.sessionId === sessionId ? (yield* deliver(row)) === "sent" : false;
    }),
    notify: Effect.fn("WebPush.notify")(function* (alert, stillNeeded = Effect.succeed(true)) {
      const targets = [...subscriptions.values()].filter(
        (row) => Date.parse(row.createdAt) <= alert.at,
      );
      yield* Effect.forEach(
        targets,
        Effect.fnUntraced(function* (row) {
          let result = yield* deliver(row, alert);
          for (const delay of RETRY_DELAYS) {
            if (result !== "retry") return;
            yield* Effect.sleep(delay);
            if (!(yield* stillNeeded)) return;
            result = yield* deliver(row, alert);
          }
        }),
        { concurrency: "unbounded", discard: true },
      );
    }),
  });
});
export const layer = Layer.effect(WebPush, make);
