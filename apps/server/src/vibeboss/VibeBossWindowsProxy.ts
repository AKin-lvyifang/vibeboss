import type { NetworkEgressMode } from "@t3tools/contracts/settings";
import { checkedProxy } from "@t3tools/shared/VibeBossProxyAddress";
import {
  currentEgress,
  leaseEgress,
  loopbackBypass,
  PinnedEgress,
  type EgressRoute,
} from "@t3tools/shared/VibeBossEgress";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import { loadUndici } from "../outboundHttp.ts";
import { readSystemPac } from "./SystemPac.ts";
import { fetchWithDispatcher } from "./UndiciFetch.ts";
import type { selectEgress } from "./NetworkEgress.ts";

type Selection = Awaited<ReturnType<typeof selectEgress>>;
const scoped = new WeakMap<EgressRoute, EgressRoute>();

// The interactive user's Internet Settings, not the machine-wide WinHTTP defaults.
export const windowsProxyCommand = (env: NodeJS.ProcessEnv) =>
  ChildProcess.make(
    windowsPowerShellPath(env),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$p = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
if ($p.ProxyEnable -eq 1) { [Console]::Write([string]$p.ProxyServer) }
[Console]::WriteLine()
[Console]::Write([string]$p.AutoConfigURL)`,
    ],
    { stdin: "ignore" },
  );

export async function selectWindowsEgress(
  base: Selection,
  mode: NetworkEgressMode,
  read: () => Promise<{ server: string; pac: string }>,
  readPac = readSystemPac,
): Promise<Selection | undefined> {
  if (mode !== "system" || base.source !== "direct") return undefined;
  const { server, pac } = await read();
  if (server) {
    const rules = new Map(
      server.split(";").map((part) => {
        const [name, value] = part.trim().split("=", 2);
        return value ? [name!.trim().toLowerCase(), value.trim()] : ["all", part.trim()];
      }),
    );
    const address = (value: string) =>
      checkedProxy(value.includes("://") ? value : "http://" + value);
    const plain = rules.get("http") || rules.get("all");
    const secure = rules.get("https") || plain;
    if (secure) {
      const https = address(secure);
      return {
        source: "manual",
        http: address(plain || secure),
        https,
        pac: null,
        readAntigravityEchoProxy: async () => https,
      };
    }
  }
  if (pac) return { source: "pac", http: null, https: null, pac: await readPac(pac) };
  return undefined;
}

export function routeForAgent(
  operation: string,
  base: EgressRoute | undefined,
  windows = base && scoped.get(base),
) {
  return (operation === "deepseek-install" || operation === "antigravity") && windows
    ? windows
    : base;
}

export function bindWindowsEgress(base: EgressRoute, route: EgressRoute) {
  scoped.set(base, route);
  return base;
}

export const leaseAgentEgress = Effect.fn("WindowsProxy.lease")(function* (
  operation: "deepseek-install" | "antigravity",
) {
  const route = (yield* PinnedEgress) ?? routeForAgent(operation, currentEgress());
  return yield* leaseEgress.pipe(Effect.provideService(PinnedEgress, route));
});

/** Only override the fetch used by this operation. The app and other providers keep their dispatcher. */
export const withDownloadRoute =
  (operation: "deepseek-install" | "antigravity") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const route = yield* leaseAgentEgress(operation);
        const pinned = effect.pipe(Effect.provideService(PinnedEgress, route));
        if (!route?.https || !route.http || route === currentEgress()) return yield* pinned;
        const undici = loadUndici();
        const dispatcher = new undici.EnvHttpProxyAgent({
          httpProxy: route.http,
          httpsProxy: route.https,
          noProxy: loopbackBypass,
          allowH2: false,
          clientFactory: (origin) => new undici.Pool(origin, { allowH2: false }),
        });
        yield* Effect.addFinalizer(() => Effect.promise(() => dispatcher.destroy()));
        return yield* pinned.pipe(
          Effect.provideService(FetchHttpClient.Fetch, fetchWithDispatcher(dispatcher)),
        );
      }),
    );
