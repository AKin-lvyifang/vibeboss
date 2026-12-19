import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const proxyKeys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"] as const;
export const loopbackBypass = "localhost,127.0.0.1,::1";

export interface EgressRoute {
  readonly version: string;
  readonly source: "direct" | "custom" | "environment" | "manual" | "pac" | "blocked";
  readonly http: string | null;
  readonly https: string | null;
  readonly error?: string;
  readonly pacScript?: string;
  /** Measurement only: the local proxy without PAC, or Google's single remote PAC upstream. */
  readonly readAntigravityEchoProxy?: (target: string) => Promise<string | undefined>;
  /** True when different target hosts are known to share a public route. */
  readonly sameRoute: (first: string, second: string) => boolean;
  readonly retain?: () => () => void;
}

let active: EgressRoute | undefined;
// A lease keeps the old process alive, but cannot authorize a new probe on a retired route.
// Independent pinned routes (e.g. a separate PAC forwarder) were never the global route.
const retired = new WeakSet<EgressRoute>();
export const isRetiredEgress = (route: EgressRoute | undefined) => !!route && retired.has(route);
export const currentEgress = () => active;
export const publishEgress = (route: EgressRoute | undefined) => {
  if (active) retired.add(active);
  if (route) retired.delete(route);
  active = route;
};

export function agentEnvironment(base: NodeJS.ProcessEnv, route = active): NodeJS.ProcessEnv {
  if (!route) return base;
  if (route.error) throw new Error(route.error);
  const env = { ...base };
  for (const key of Object.keys(env)) {
    if (proxyKeys.some((name) => name === key.toUpperCase())) delete env[key];
  }
  if (route.http && route.https) {
    for (const [name, value] of Object.entries({
      HTTP_PROXY: route.http,
      HTTPS_PROXY: route.https,
      ALL_PROXY: route.https,
      NO_PROXY: loopbackBypass,
    })) {
      env[name] = value;
      env[name.toLowerCase()] = value;
    }
  }
  return env;
}

/** Keep a retired PAC listener available until its last child process closes. */
export const PinnedEgress = Context.Reference<EgressRoute | undefined>("@vibeboss/PinnedEgress", {
  defaultValue: () => undefined,
});
export const leaseEgress = Effect.acquireRelease(
  Effect.gen(function* () {
    const route = (yield* PinnedEgress) ?? active;
    return { route, release: route?.retain?.() };
  }),
  (lease) => Effect.sync(() => lease.release?.()),
).pipe(Effect.map((lease) => lease.route));
