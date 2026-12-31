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
type Login = Result &
  Attempt & { threadId?: ThreadId } & (
    | { server: ResolvedMcpServer }
    | { server: undefined; expiresAt: number }
  );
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
  const paused = new Map<string, Set<ThreadId>>();
  const pause = (id: string, threadId: ThreadId) => {
    const threads = paused.get(id) ?? new Set<ThreadId>();
    threads.add(threadId);
    paused.set(id, threads);
  };
  const resume = yield* ResumeThread;
  const scope = yield* Effect.scope;
  const connecting = (id: string) => attempts.get(id)?.state === "pending";
  const route = (item: Installation) => {
    const server = target(item);
    if (!oauth || !server || item.login !== "signed-in") return undefined;
    return {
      server,
      expired: Effect.fn("ServiceLogin.expired")(function* () {
        const id = item.plugin.id;
        if (store.get(id) !== item) return;
        yield* store.change(item, "expired").pipe(Effect.ignore);
      }),
    };
  };
  const cancel = Effect.fnUntraced(function* (item: Installation, forget = false) {
    const id = item.plugin.id;
    paused.delete(id);
    attempts.delete(id);
    const server = target(item);
    if (!server || !oauth) return;
    if (forget) yield* oauth.signOut(server).pipe(Effect.mapError(() => fail("failed")));
    else if (oauth.cancel) yield* oauth.cancel(server);
  });
  const finish = Effect.fnUntraced(function* (login: Login, updated: Installation) {
    const { id, threadId, attemptId } = login;
    const waiting = paused.get(id);
    paused.delete(id);
    login.state = "succeeded";
    if (!threadId || !waiting?.has(threadId)) return;
    const tryResume = Effect.gen(function* () {
      if (attempts.get(id) !== login || store.get(id) !== updated) return false;
      const status = yield* resume(threadId, updated.serverName, attemptId);
      login.connected = status === "resumed";
      return status === "busy";
    });
    if (yield* tryResume)
      yield* Effect.gen(function* () {
        do {
          yield* Effect.sleep("1 second");
        } while (yield* tryResume);
      }).pipe(Effect.forkIn(scope));
  });
  const githubSignedIn = Effect.fnUntraced(function* (updated: Installation) {
    const login = attempts.get(updated.plugin.id);
    if (!login || login.server || login.state !== "pending") {
      paused.delete(updated.plugin.id);
      return;
    }
    if ((yield* Clock.currentTimeMillis) >= login.expiresAt) {
      login.state = "expired";
      paused.delete(updated.plugin.id);
      return;
    }
    yield* finish(login, updated);
  });
  const signInStart = Effect.fn("ServiceLogin.start")(function* (
    input: Selection & { threadId?: ThreadId },
  ) {
    const { id, digest, threadId } = input;
    const item = store.get(id);
    if (!item || !store.available || !item.enabled || item.blockedReason)
      return yield* fail("unavailable");
    if (item.plugin.digest !== digest) return yield* fail("invalid_input");
    const attemptId = yield* store.nonce;
    const attempt = { ...input, attemptId, state: "pending" as const, connected: false };
    if (item.plugin.auth.type === "github" && threadId) {
      // The forge owns the device flow. Only a login from a chat card may resume that chat.
      const expiresAt = (yield* Clock.currentTimeMillis) + 600000;
      attempts.set(id, { ...attempt, server: undefined, expiresAt });
      return { attemptId, authorizationUrl: "https://github.com/login/device", expiresAt };
    }
    const server = target(item);
    if (!oauth || !server || item.plugin.auth.type !== "oauth") return yield* fail("invalid_input");
    const login: Login = { ...attempt, server };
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
          yield* finish(login, updated.value);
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
    if (!oauth || !login.server || login.state !== "pending") return yield* fail("expired");
    yield* oauth
      .complete(login.server, input.callbackUrl)
      .pipe(Effect.mapError(() => fail(login.state === "pending" ? "invalid_input" : "failed")));
    return yield* signInStatus(input);
  });
  const signInCancel = Effect.fn("ServiceLogin.cancel")(function* (input: Attempt) {
    const login = yield* get(input);
    if (login.state !== "pending") return;
    if (!login.server) login.state = "cancelled";
    else if (oauth?.cancel) yield* oauth.cancel(login.server);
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
    pause,
    githubSignedIn,
    route,
    cancel,
    signInStart,
    signInStatus,
    signInComplete,
    signInCancel,
    signOut,
  };
});
