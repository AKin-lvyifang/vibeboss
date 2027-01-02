import * as Effect from "effect/Effect";
import type * as Host from "./Host.ts";

// Layers are built before the websocket host. Keep a single service for all connections,
// including turns started after a client disconnects. Tests may have several servers.
type Runtime = Effect.Success<ReturnType<typeof Host.make>>;
const hosts = new Map<string | object, Runtime>();
export function get(key: string | object) {
  return hosts.get(key);
}
export const install = Effect.fn("SuperAgent.install")(function* (host: Runtime) {
  const keys = [host.stateDir, host.projections];
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      for (const key of keys) hosts.set(key, host);
    }),
    () =>
      Effect.sync(() => {
        for (const key of keys) if (hosts.get(key) === host) hosts.delete(key);
      }),
  );
});
