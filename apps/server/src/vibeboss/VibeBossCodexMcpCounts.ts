import type * as CodexClient from "effect-codex-app-server/client";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function makeCodexMcpCounts<E>(
  client: CodexClient.CodexAppServerClient["Service"],
  scope: Scope.Scope,
  record: (name: string, count: number) => Effect.Effect<void, E>,
) {
  type Eligibility = Effect.Effect<ReadonlySet<string>>;
  const threads = new Map<
    string,
    {
      loaded: Deferred.Deferred<Eligibility>;
      attempts: Map<string, symbol>;
      injected: Set<string>;
    }
  >();
  const forThread = (id: string) => {
    const existing = threads.get(id);
    if (existing) return existing;
    const state = {
      loaded: Deferred.makeUnsafe<Eligibility>(),
      attempts: new Map<string, symbol>(),
      injected: new Set<string>(),
    };
    threads.set(id, state);
    return state;
  };
  return {
    forget: (id: string) => threads.delete(id),
    resuming: (id: string) => {
      const prior = threads.get(id);
      if (!prior) return;
      // An in-place resume can keep MCP overrides from the earlier load.
      threads.set(id, {
        loaded: Deferred.makeUnsafe<Eligibility>(),
        attempts: new Map(),
        injected: prior.injected,
      });
    },
    loaded: Effect.fnUntraced(function* (id: string, thread: unknown, overrides: unknown) {
      // A ready notification can precede the thread/start or thread/resume response.
      const state = forThread(id);
      if (isRecord(overrides)) {
        for (const key of Object.keys(overrides)) {
          if (key.startsWith("mcp_servers.")) state.injected.add(key.slice("mcp_servers.".length));
        }
      }
      const cwd = isRecord(thread) ? thread.cwd : undefined;
      if (typeof cwd !== "string" || !cwd) return;
      const eligible = yield* Effect.cached(
        Effect.gen(function* () {
          const { layers } = yield* client.request("config/read", { cwd, includeLayers: true });
          const user = new Set<string>();
          const overridden = new Set<string>();
          for (const layer of layers ?? []) {
            if (
              layer.disabledReason != null ||
              !isRecord(layer.config) ||
              !isRecord(layer.config.mcp_servers)
            )
              continue;
            for (const name of Object.keys(layer.config.mcp_servers)) {
              (layer.name.type === "user" && layer.name.profile == null ? user : overridden).add(
                name,
              );
            }
          }
          for (const name of user) {
            if (overridden.has(name) || state.injected.has(name)) user.delete(name);
          }
          return user;
        }).pipe(Effect.orElseSucceed(() => new Set<string>())),
      );
      yield* Deferred.succeed(state.loaded, eligible);
    }),
    updated: Effect.fnUntraced(function* (id: string, name: string, status: string) {
      const state = forThread(id);
      if (status !== "ready") {
        state.attempts.delete(name);
        return;
      }
      if (state.attempts.has(name)) return;
      const attempt = Symbol();
      state.attempts.set(name, attempt);
      const current = () => threads.get(id) === state && state.attempts.get(name) === attempt;
      yield* Effect.gen(function* () {
        const readEligibility = yield* Deferred.await(state.loaded);
        const eligible = yield* readEligibility;
        if (!eligible.has(name) || !current()) return;
        const { data } = yield* client.request("mcpServerStatus/list", {
          threadId: id,
          serverName: name,
          detail: "toolsAndAuthOnly",
        });
        const server = data.find((item) => item.name === name);
        if (server?.runtimeStatus === "connected" && server.toolsError == null && current()) {
          yield* record(name, Object.keys(server.tools).length);
        }
      }).pipe(Effect.timeout("5 seconds"), Effect.ignore, Effect.forkIn(scope));
    }),
  };
}
