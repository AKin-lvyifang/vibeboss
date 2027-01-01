import {
  bindWindowsEgress,
  selectWindowsEgress,
  windowsProxyCommand,
} from "./VibeBossWindowsProxy.ts";
import { checkedProxy } from "@t3tools/shared/VibeBossProxyAddress";
// VibeBoss: one setting decides where this server's own requests (text generators, memory tidy)
// and the agents it starts go out. "system" keeps whatever the machine already uses.
import * as NodeModule from "node:module";

import type { ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";

import {
  agentEnvironment,
  currentEgress,
  loopbackBypass,
  proxyKeys,
  publishEgress,
  type EgressRoute,
} from "@t3tools/shared/VibeBossEgress";
import { DesktopTelemetryReceiver } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import { isLoopbackProxy, makePacResolver, parseScutilPac, remotePacProxy } from "./EgressRoute.ts";
import { installEgressListener } from "./EgressSettingsListener.ts";
import { startPacForwarder } from "./PacForwarder.ts";
import { readProxiedPac, readSystemPac } from "./SystemPac.ts";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Undici from "undici";

import * as ServerSettingsService from "../serverSettings.ts";
import * as ClaudeEgress from "./ClaudeEgress.ts";

const requireUndici = NodeModule.createRequire(import.meta.url);

// Only inherited proxy variables are kept; returning to system mode must never pick up our own listener.
const startupProxyEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    proxyKeys.some((key) => key === name.toUpperCase()),
  ),
);
/** Manual HTTPS (else HTTP) proxy from macOS network settings. PAC is not evaluated here. */
export function parseScutilProxy(output: string): string | null {
  const field = (name: string) => output.match(new RegExp(`\\b${name}\\s*:\\s*(\\S+)`))?.[1];
  for (const scheme of ["HTTPS", "HTTP"]) {
    const host = field(`${scheme}Proxy`);
    const port = field(`${scheme}Port`);
    if (field(`${scheme}Enable`) === "1" && host) return `http://${host}${port ? `:${port}` : ""}`;
  }
  const socks = field("SOCKSProxy");
  if (socks && field("SOCKSEnable") === "1")
    return "socks5://" + socks + ":" + (field("SOCKSPort") ?? "1080");
  return null;
}

function systemProxy(env: NodeJS.ProcessEnv, scheme: "http" | "https") {
  const other = scheme === "http" ? "https" : "http";
  return (
    [
      scheme + "_proxy",
      scheme.toUpperCase() + "_PROXY",
      "all_proxy",
      "ALL_PROXY",
      other + "_proxy",
      other.toUpperCase() + "_PROXY",
    ]
      .map((key) => env[key]?.trim())
      .find(Boolean) ?? null
  );
}
function localEchoProxy(proxy: string, readSystem: () => Promise<string>, systemPac: boolean) {
  return async (target: string) => {
    // Only macOS can point the local proxy at a system PAC; elsewhere it carries every request.
    if (!systemPac) return proxy;
    try {
      const pac = parseScutilPac(await readSystem());
      if (!pac.url) return pac.confirmedDisabled ? proxy : undefined;
      const script = await readProxiedPac(pac.url, proxy);
      return remotePacProxy(makePacResolver(script)(target));
    } catch {
      return undefined;
    }
  };
}

export async function selectEgress(
  settings: Pick<ServerSettings, "networkEgressMode" | "networkEgressProxyUrl">,
  env: NodeJS.ProcessEnv,
  readSystem: () => Promise<string>,
  readPac = readSystemPac,
  systemPac = true,
) {
  const mode = settings.networkEgressMode;
  let source: EgressRoute["source"] = "direct";
  let http: string | null = null;
  let https: string | null = null;
  let pac: string | null = null;
  if (mode === "proxy") {
    source = "custom";
    http = https = checkedProxy(settings.networkEgressProxyUrl.trim());
  } else if (mode === "system") {
    const inherited = systemProxy(env, "https");
    if (inherited) {
      source = "environment";
      http = checkedProxy(systemProxy(env, "http"));
      https = checkedProxy(inherited);
    } else {
      const system = await readSystem();
      const manual = parseScutilProxy(system);
      if (manual) {
        source = "manual";
        http = checkedProxy(
          parseScutilProxy(system.replace(/\bHTTPSEnable\s*:\s*1\b/u, "HTTPSEnable : 0")) ?? manual,
        );
        https = checkedProxy(manual);
      } else {
        // Preserve the installed system route's discovery order. The measurement requires
        // stronger evidence that a specific PAC applies to the local proxy.
        const field = (name: string) => system.match(new RegExp(`\\b${name}\\s*:\\s*(\\S+)`))?.[1];
        const pacUrl =
          field("ProxyAutoConfigEnable") === "1" ? field("ProxyAutoConfigURLString") : undefined;
        if (pacUrl) {
          source = "pac";
          pac = await readPac(pacUrl);
        } else if (/\bProxyAuto(?:Config|Discovery)Enable\s*:\s*1\b/u.test(system))
          throw new Error("System PAC URL unavailable");
      }
    }
  }
  return {
    source,
    http,
    https,
    pac,
    ...(https && isLoopbackProxy(new URL(https).hostname)
      ? { readAntigravityEchoProxy: localEchoProxy(https, readSystem, systemPac) }
      : {}),
  };
}

export async function prepareRoute(
  selected: Omit<Awaited<ReturnType<typeof selectEgress>>, "source"> & {
    source: EgressRoute["source"];
  },
  version: string,
  startForwarder = startPacForwarder,
) {
  const pac = selected.pac === null ? undefined : await startForwarder(selected.pac);
  const http = pac?.url ?? selected.http;
  const https = pac?.url ?? selected.https;
  const route: EgressRoute = {
    source: selected.source,
    http,
    https,
    version,
    ...(selected.readAntigravityEchoProxy
      ? { readAntigravityEchoProxy: selected.readAntigravityEchoProxy }
      : {}),
    ...(pac ? { retain: pac.retain, pacScript: selected.pac! } : {}),
    sameRoute: (first, second) => {
      const target = new URL(first);
      const sameOrigin = target.origin === new URL(second).origin;
      if (sameOrigin && (!pac || target.protocol === "https:")) return true;
      if (pac) {
        try {
          const a = pac.decide(first),
            b = pac.decide(second);
          const hop = a[0];
          return (
            a.length === 1 &&
            b.length === 1 &&
            hop !== undefined &&
            (sameOrigin || hop.kind === "direct" || !isLoopbackProxy(hop.host)) &&
            JSON.stringify(a) === JSON.stringify(b)
          );
        } catch {
          return false;
        }
      }
      // A fixed proxy can apply its own per-host routing, including a local PAC.
      return http === null && https === null;
    },
  };
  return { route, release: pac?.release };
}

function writeProxyEnv(env: NodeJS.ProcessEnv) {
  for (const name of proxyKeys) {
    for (const key of [name, name.toLowerCase()]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  }
}

const blockedProxy = "http://127.0.0.1:1";
function install(route: EgressRoute) {
  const undici = requireUndici("undici") as typeof Undici;
  const { error: _error, ...effective } = route;
  const env = agentEnvironment({}, effective);
  writeProxyEnv(env);
  const dispatcher =
    route.http && route.https
      ? new undici.EnvHttpProxyAgent({
          httpProxy: route.http,
          httpsProxy: route.https,
          noProxy: loopbackBypass,
          allowH2: false,
          clientFactory: (origin) => new undici.Pool(origin, { allowH2: false }),
        })
      : new undici.Agent({ allowH2: false });
  undici.setGlobalDispatcher(dispatcher);
  publishEgress(route);
  ClaudeEgress.invalidateClaudeEgress();
  return dispatcher;
}

export const start = Effect.fn("VibeBossNetworkEgress.start")(function* () {
  const undici = requireUndici("undici") as typeof Undici;
  const originalDispatcher = undici.getGlobalDispatcher();
  const originalRoute = currentEgress();
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const desktop = yield* DesktopTelemetryReceiver;
  const lock = yield* Semaphore.make(1);
  const random = yield* SecureRandom.SecureRandom;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const readSystem = () =>
    platform !== "darwin"
      ? Promise.resolve("")
      : runPromise(
          spawner
            .string(ChildProcess.make("scutil", ["--proxy"]))
            .pipe(Effect.timeout("2 seconds")),
        );
  let key: string | undefined;
  let releasePac: (() => void) | undefined;
  let dispatcher: Undici.Dispatcher | undefined;
  let previousSettings: string | undefined;
  const apply = (settings: ServerSettings, refresh = false) =>
    lock.withPermit(
      Effect.gen(function* () {
        const settingsKey = settings.networkEgressMode + ":" + settings.networkEgressProxyUrl;
        if (previousSettings === settingsKey && !refresh && !currentEgress()?.error) return;
        const version = yield* random.uuidV4();
        const build = async () => {
          const selected = await selectEgress(
            settings,
            startupProxyEnv,
            readSystem,
            readSystemPac,
            platform === "darwin",
          );
          const windows =
            platform === "win32"
              ? await selectWindowsEgress(selected, settings.networkEgressMode, async () => {
                  const output = await runPromise(
                    spawner
                      .string(windowsProxyCommand(process.env))
                      .pipe(Effect.timeout("5 seconds")),
                  );
                  const [server = "", pac = ""] = output.split(/\r?\n/u);
                  return { server: server.trim(), pac: pac.trim() };
                }).catch(() => ({
                  source: "blocked" as const,
                  http: blockedProxy,
                  https: blockedProxy,
                  pac: null,
                }))
              : undefined;
          const nextKey = JSON.stringify([selected, windows]);
          if (key === nextKey) return;
          const base = await prepareRoute(selected, key === undefined ? "" : version);
          if (!windows) return { nextKey, ...base };
          const custom = await prepareRoute(windows, version).catch(() =>
            prepareRoute(
              { source: "blocked", http: blockedProxy, https: blockedProxy, pac: null },
              version,
            ),
          );
          const route =
            custom.route.source === "blocked"
              ? { ...custom.route, error: "Windows system proxy unavailable" }
              : custom.route;
          return { nextKey, route: bindWindowsEgress(base.route, route), release: custom.release };
        };
        const next = yield* Effect.tryPromise({
          try: build,
          catch: (cause) =>
            cause instanceof Error ? cause.message : "Network egress setup failed",
        }).pipe(
          Effect.catch((cause) =>
            Effect.succeed({
              nextKey: "blocked",
              release: undefined,
              route: {
                source: "blocked",
                http: blockedProxy,
                https: blockedProxy,
                version: version,
                error: "网络出口不可用 / Network egress unavailable: " + cause,
                sameRoute: () => false,
              } satisfies EgressRoute,
            }),
          ),
        );
        previousSettings = settingsKey;
        if (!next) return;
        const previous = dispatcher;
        dispatcher = install(next.route);
        // Let in-flight HTTP requests finish before dropping their old PAC listener.
        const release = releasePac;
        if (previous)
          void previous
            .close()
            .catch(() => undefined)
            .finally(() => release?.());
        else release?.();
        releasePac = next.release;
        key = next.nextKey;
        yield* (
          desktop
            .setNetworkEgress?.(next.route.http, next.route.https)
            .pipe(Effect.ignore({ log: true })) ?? Effect.void
        );
      }),
    );
  installEgressListener((settings) =>
    ClaudeEgress.configureEgressGuard(settings).pipe(Effect.andThen(apply(settings))),
  );
  yield* settingsService.withSettingsSnapshot((initial) =>
    ClaudeEgress.configureEgressGuard(initial).pipe(Effect.andThen(apply(initial))),
  );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      installEgressListener(undefined);
      publishEgress(originalRoute);
      undici.setGlobalDispatcher(originalDispatcher);
      writeProxyEnv(startupProxyEnv);
      void dispatcher?.destroy().catch(() => undefined);
      releasePac?.();
    }),
  );
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.sleep("60 seconds").pipe(
        Effect.andThen(settingsService.withSettingsSnapshot((settings) => apply(settings, true))),
        Effect.ignore({ log: true }),
      ),
    ),
  );
});
