import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ServicePluginError,
  type ServiceInstalled,
} from "@t3tools/contracts/vibebossServicePlugins";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as McpClientOAuth from "../../mcp/McpClientOAuth.ts";
import type { Installation } from "./ServicePlugins.ts";
import { ResumeThread } from "./ServiceResume.ts";
import { routeKey } from "./ServiceRoutes.ts";

type Selection = { id: string; digest: string };
type Attempt = Selection & { attemptId: string };
type Result = {
  state: "pending" | "succeeded" | "cancelled" | "failed" | "expired";
  connected: boolean;
};
type Login = Result & Attempt & { server: ResolvedMcpServer };
const fail = (reason: ServicePluginError["reason"]) => new ServicePluginError({ reason });
const target = ({ plugin, serverName }: Installation): ResolvedMcpServer | undefined =>
  plugin.auth.type === "oauth" && plugin.connection.type === "http"
    ? {
        name: routeKey(serverName),
        transport: {
          type: "http",
          url: plugin.connection.url,
          headers: [],
          ...(plugin.auth.clientId ? { oauth: { clientId: plugin.auth.clientId } } : {}),
        },
      }
    : undefined;

export const makeLogin = Effect.fnUntraced(function* (store: {
  get: (id: string) => Installation | undefined;
  available: boolean;
  notify: Effect.Effect<void>;
  nonce: Effect.Effect<string>;
  change: (
    item: Installation,
    state: "signed-in" | "expired" | "login-required",
  ) => Effect.Effect<Installation, ServicePluginError>;
  installed: (id: string) => Effect.Effect<ServiceInstalled, ServicePluginError>;
}) {
  const oauth = Option.getOrUndefined(yield* Effect.serviceOption(McpClientOAuth.McpClientOAuth));
  const attempts = new Map<string, Login>();
  const paused = new Map<string, ThreadId>();
  const resume = yield* ResumeThread;
  const scope = yield* Effect.scope;
  const connecting = (id: string) => attempts.get(id)?.state === "pending";
  const route = (item: Installation) => {
    const server = target(item);
    if (!oauth || !server || item.login !== "signed-in") return undefined;
    return {
      server,
      expired: Effect.fn("ServiceLogin.expired")(function* (threadId?: ThreadId) {
        const id = item.plugin.id;
        if (store.get(id) !== item) return;
        if (threadId) paused.set(id, threadId);
        yield* store.change(item, "expired").pipe(Effect.ignore);
      }),
    };
  };
  const cancel = Effect.fnUntraced(function* (item: Installation, forget = false) {
    const server = target(item);
    if (!server || !oauth) return;
    const id = item.plugin.id;
    paused.delete(id);
    attempts.delete(id);
    if (forget) yield* oauth.signOut(server).pipe(Effect.mapError(() => fail("failed")));
    else if (oauth.cancel) yield* oauth.cancel(server);
  });
  const signInStart = Effect.fn("ServiceLogin.start")(function* (
    input: Selection & { threadId?: ThreadId },
  ) {
    const { id, digest, threadId } = input;
    const item = store.get(id);
    if (!oauth || !item || !store.available || !item.enabled || item.blockedReason)
      return yield* fail("unavailable");
    const server = target(item);
    if (!server || item.plugin.auth.type !== "oauth" || item.plugin.digest !== digest)
      return yield* fail("invalid_input");
    const attemptId = yield* store.nonce;
    const login: Login = { id, digest, attemptId, state: "pending", server, connected: false };
    const current = () => attempts.get(id) === login;
    const auth = yield* oauth
      .start(server, {
        ...item.plugin.auth,
        ...(item.plugin.connection.type === "http" && item.plugin.connection.headers
          ? { resourceHeaders: item.plugin.connection.headers }
          : {}),
        finished: Effect.fn("ServiceLogin.finished")(function* (
          state: Exclude<Result["state"], "pending">,
        ) {
          if (!current()) return;
          if (state !== "succeeded") {
            login.state = state;
            yield* store.notify;
            return;
          }
          const updated = yield* store.change(item, "signed-in").pipe(Effect.option);
          if (Option.isNone(updated)) {
            login.state = "failed";
            return;
          }
          const shouldResume = threadId !== undefined && paused.get(id) === threadId;
          paused.delete(id);
          login.state = "succeeded";
          if (!shouldResume) return;
          const tryResume = Effect.gen(function* () {
            if (!current() || store.get(id) !== updated.value) return false;
            const status = yield* resume(threadId, item.serverName, attemptId);
            login.connected = status === "resumed";
            return status === "busy";
          });
          if (yield* tryResume)
            yield* Effect.gen(function* () {
              do {
                yield* Effect.sleep("1 second");
              } while (yield* tryResume);
            }).pipe(Effect.forkIn(scope));
        }),
      })
      .pipe(Effect.mapError((error) => fail(error.portBusy ? "port_busy" : "unavailable")));
    attempts.set(id, login);
    yield* store.notify;
    return { ...auth, attemptId, expiresAt: (yield* Clock.currentTimeMillis) + 600000 };
  });
  const get = (input: Attempt): Effect.Effect<Login, ServicePluginError> => {
    const entry = attempts.get(input.id);
    return entry && entry.digest === input.digest && entry.attemptId === input.attemptId
      ? Effect.succeed(entry)
      : Effect.fail(fail("expired"));
  };
  const signInStatus = (input: Attempt) =>
    get(input).pipe(Effect.map(({ state, connected }): Result => ({ state, connected })));
  const signInComplete = Effect.fn("ServiceLogin.complete")(function* (
    input: Attempt & { callbackUrl: string },
  ) {
    const login = yield* get(input);
    if (!oauth || login.state !== "pending") return yield* fail("expired");
    yield* oauth
      .complete(login.server, input.callbackUrl)
      .pipe(Effect.mapError(() => fail(login.state === "pending" ? "invalid_input" : "failed")));
    return yield* signInStatus(input);
  });
  const signInCancel = Effect.fn("ServiceLogin.cancel")(function* (input: Attempt) {
    const login = yield* get(input);
    if (login.state === "pending" && oauth?.cancel) yield* oauth.cancel(login.server);
  });
  const signOut = Effect.fn("ServiceLogin.signOut")(function* (input: Selection) {
    const item = store.get(input.id);
    if (!item || !target(item) || item.plugin.digest !== input.digest)
      return yield* fail("invalid_input");
    yield* cancel(item, true);
    yield* store.change(item, "login-required");
    return yield* store.installed(input.id);
  });
  return {
    connecting,
    route,
    cancel,
    signInStart,
    signInStatus,
    signInComplete,
    signInCancel,
    signOut,
  };
});
