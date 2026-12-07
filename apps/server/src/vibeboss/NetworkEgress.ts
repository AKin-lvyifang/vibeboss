// VibeBoss: one setting decides where this server's own requests (text generators, memory tidy)
// and the agents it starts go out. "system" keeps whatever the machine already uses.
import * as NodeModule from "node:module";

import type { NetworkEgressMode, ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Undici from "undici";

import * as ServerSettingsService from "../serverSettings.ts";
import * as ClaudeEgress from "./ClaudeEgress.ts";

const requireUndici = NodeModule.createRequire(import.meta.url);

const PROXY_VARS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] as const;
const NO_PROXY_VARS = ["NO_PROXY", "no_proxy"] as const;
// SOCKS (Clash exports all_proxy) is not a fetch proxy; agents keep it only under "system".
const ALL_PROXY_VARS = ["ALL_PROXY", "all_proxy"] as const;
const LOCAL_NO_PROXY = "localhost,127.0.0.1,::1";

type ProxyVar =
  | (typeof PROXY_VARS)[number]
  | (typeof NO_PROXY_VARS)[number]
  | (typeof ALL_PROXY_VARS)[number];
type ProxyEnv = Partial<Record<ProxyVar, string>>;

const snapshotProxyEnv = (env: NodeJS.ProcessEnv): ProxyEnv =>
  Object.fromEntries(
    [...PROXY_VARS, ...NO_PROXY_VARS, ...ALL_PROXY_VARS].flatMap((name) => {
      const value = env[name]?.trim();
      return value ? [[name, value]] : [];
    }),
  );

// Taken before the first apply rewrites process.env, so "system" can always go back to it.
const startupProxyEnv = snapshotProxyEnv(process.env);

/** Manual HTTPS (else HTTP) proxy from macOS network settings. PAC is not evaluated here. */
export function parseScutilProxy(output: string): string | null {
  const field = (name: string) => output.match(new RegExp(`\\b${name}\\s*:\\s*(\\S+)`))?.[1];
  for (const scheme of ["HTTPS", "HTTP"]) {
    const host = field(`${scheme}Proxy`);
    const port = field(`${scheme}Port`);
    if (field(`${scheme}Enable`) === "1" && host) return `http://${host}${port ? `:${port}` : ""}`;
  }
  return null;
}

const readMacSystemProxy = Effect.fn("VibeBossNetworkEgress.readMacSystemProxy")(function* (
  platform: NodeJS.Platform,
) {
  if (platform !== "darwin") return null;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.string(ChildProcess.make("scutil", ["--proxy"])).pipe(
    Effect.timeout("2 seconds"),
    Effect.map(parseScutilProxy),
    Effect.orElseSucceed(() => null),
  );
});

export function resolveEgressProxy(
  mode: NetworkEgressMode,
  proxyUrl: string,
  systemEnv: ProxyEnv,
): string | null {
  if (mode === "direct") return null;
  if (mode === "proxy") return proxyUrl.trim() || null;
  return PROXY_VARS.map((name) => systemEnv[name]).find(Boolean) ?? null;
}

// Logs only host:port; a proxy URL may carry credentials.
function proxyHost(proxy: string): string {
  try {
    return new URL(proxy).host;
  } catch {
    return "invalid";
  }
}

function applyProxy(mode: NetworkEgressMode, proxy: string | null): void {
  for (const name of [...PROXY_VARS, ...ALL_PROXY_VARS]) delete process.env[name];
  if (mode === "system") {
    for (const name of ALL_PROXY_VARS) {
      const value = startupProxyEnv[name];
      if (value) process.env[name] = value;
    }
  }
  if (proxy !== null) {
    for (const name of PROXY_VARS) process.env[name] = proxy;
    const noProxy = startupProxyEnv.NO_PROXY ?? startupProxyEnv.no_proxy ?? LOCAL_NO_PROXY;
    process.env.NO_PROXY = noProxy;
    process.env.no_proxy = noProxy;
  }
  const undici = requireUndici("undici") as typeof Undici;
  undici.setGlobalDispatcher(
    proxy === null
      ? new undici.Agent({ allowH2: false })
      : new undici.EnvHttpProxyAgent({
          httpProxy: proxy,
          httpsProxy: proxy,
          noProxy: process.env.NO_PROXY ?? LOCAL_NO_PROXY,
          allowH2: false,
          // ProxyAgent's connector forces h2 and ignores allowH2; replace it for HTTPS proxies.
          clientFactory: (origin) => new undici.Pool(origin, { allowH2: false }),
        }),
  );
}

export const start = Effect.fn("VibeBossNetworkEgress.start")(function* () {
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const changes = yield* settingsService.subscribeChanges;
  const platform = yield* HostProcess.Platform;
  let applied: string | undefined;
  const apply = Effect.fn("VibeBossNetworkEgress.apply")(function* (settings: ServerSettings) {
    const configuredProxy = resolveEgressProxy(
      settings.networkEgressMode,
      settings.networkEgressProxyUrl,
      startupProxyEnv,
    );
    const proxy =
      configuredProxy ??
      (settings.networkEgressMode === "system" ? yield* readMacSystemProxy(platform) : null);
    const key = `${settings.networkEgressMode}:${proxy ?? ""}`;
    if (key === applied) return;
    applyProxy(settings.networkEgressMode, proxy);
    applied = key;
    ClaudeEgress.invalidateClaudeEgress();
    yield* Effect.logInfo("network egress applied", {
      mode: settings.networkEgressMode,
      proxyHost: proxy === null ? null : proxyHost(proxy),
    });
  });
  yield* apply(yield* settingsService.getSettings).pipe(
    Effect.catchCause((cause) => Effect.logWarning("network egress setup failed", { cause })),
  );
  yield* Effect.forkScoped(
    changes.pipe(
      Stream.runForEach(apply),
      Effect.catchCause((cause) => Effect.logWarning("network egress update failed", { cause })),
    ),
  );
});
