import {
  currentEgress,
  isRetiredEgress,
  leaseEgress,
  loopbackBypass,
  type EgressRoute,
} from "@t3tools/shared/VibeBossEgress";
// Check each provider through the route used by its process before sending a model request.
import { loadUndici } from "../outboundHttp.ts";
import { fetchWithDispatcher } from "./UndiciFetch.ts";

import {
  CLAUDE_EGRESS_BLOCKED_PREFIX,
  type EgressService,
  type EgressIpv6Check,
  type ClaudeEgressCheckResult,
  type ClaudeEgressVerdict,
} from "@t3tools/contracts";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { FetchHttpClient, HttpClient } from "effect/http";
import type * as Undici from "undici";

import {
  serviceTraceUrl,
  checkRoutes,
  egressProxy,
  googleReachable,
  ipv6Route,
  type Fetcher,
  probeTrace,
  makePacResolver,
  remotePacProxy,
  readSystemNetwork,
  type TraceProbe,
} from "./EgressRoute.ts";

import {
  ipv4FirstConnect,
  ipv6Connect,
  ipv6Fingerprint,
  networkInterfaces,
  parseAllowedRegions,
  probeIpv6,
  regionRisk,
  type Ipv6Inputs,
} from "./Ipv6Egress.ts";
export { type Fetcher, type TraceProbe } from "./EgressRoute.ts";
export { parseTrace } from "./Ipv6Egress.ts";

const GUARD_PROBE_TIMEOUT = Duration.seconds(5);
const PASS_CACHE_MS = 60_000;

const IPV6_HINT_ZH =
  "可以让代理软件接管 IPv6（例如在 Clash Verge 中打开 IPv6 并使用 TUN 模式，或打开系统代理并在 VibeBoss 的「网络出口」选择「跟随系统」），或在「系统设置 → 网络 → Wi-Fi → 详细信息 → TCP/IP」把「配置 IPv6」改成「仅本地链接」。";
const IPV6_HINT_EN =
  "Route IPv6 through your proxy. In Clash Verge, enable IPv6 and TUN mode, or enable the system proxy and select “Follow system” under “Network egress” in VibeBoss. Alternatively, set “Configure IPv6” to “Link-local only” in System Settings → Network → Wi-Fi → Details → TCP/IP.";

const SETTINGS_HINT_ZH = "去「设置 → 网络出口」检测出口后再试。";
const SETTINGS_HINT_EN = "Open Settings → Network egress to check the egress, then retry.";

const serviceNames = { anthropic: "Claude", openai: "Codex", antigravity: "Antigravity" };

function routeChangeMessage(service: EgressService) {
  const name = serviceNames[service];
  return `已拦截 ${name}：探测期间出口已切换，请重发。\nBlocked ${name}: Egress changed during the check, please retry.`;
}

export function judgeClaudeEgress(input: {
  readonly service?: EgressService;
  readonly enabled: boolean;
  readonly allowedRegions: string;
  readonly probe: TraceProbe;
  readonly ipv6?: EgressIpv6Check | undefined;
}): ClaudeEgressVerdict {
  const name = serviceNames[input.service ?? "anthropic"];
  const prefix = name === "Claude" ? CLAUDE_EGRESS_BLOCKED_PREFIX : `已拦截 ${name}：`;
  if (!input.enabled) {
    return {
      allowed: true,
      reason: "disabled",
      ip: null,
      region: null,
      message: `${name} 出口门禁已关闭，不检测出口直接放行。\nThe ${name} egress guard is off; ${name} starts without an egress check.`,
    };
  }
  const probe = input.probe;
  if (!probe.ok || !/^[A-Z]{2}$/u.test(probe.trace.loc)) {
    const why = probe.ok ? `${name} 没有返回地区` : probe.error;
    return {
      allowed: false,
      reason: "unreachable",
      ip: probe.ok ? probe.trace.ip : null,
      region: null,
      message: `${prefix}探测不到 ${name} 出口（${why}），无法确认出口地区。${SETTINGS_HINT_ZH}\nBlocked ${name}: could not read the ${name} egress (${why}), so its region is unknown. ${SETTINGS_HINT_EN}`,
    };
  }
  const { ip, loc } = probe.trace;
  const allowed = parseAllowedRegions(input.allowedRegions);
  const risk = regionRisk(loc, allowed);
  if (risk === "unsupported_region") {
    return {
      allowed: false,
      reason: "unsupported_region",
      ip,
      region: loc,
      message: `${prefix}出口 IP ${ip}（${loc}）属于已拦截的地区。${SETTINGS_HINT_ZH}\nBlocked ${name}: egress IP ${ip} (${loc}) is in a blocked region. ${SETTINGS_HINT_EN}`,
    };
  }
  if (risk === "not_in_allowed_regions") {
    const list = allowed.join(", ");
    return {
      allowed: false,
      reason: "not_in_allowed_regions",
      ip,
      region: loc,
      message: `${prefix}出口 IP ${ip}（${loc}）不在允许的地区（${list}）里。${SETTINGS_HINT_ZH}\nBlocked ${name}: egress IP ${ip} (${loc}) is not in the allowed regions (${list}). ${SETTINGS_HINT_EN}`,
    };
  }
  const ipv6 = input.ipv6;
  if (ipv6?.status === "unknown" && ipv6.stage === "echo") {
    return {
      allowed: false,
      reason: "unreachable",
      detail: "ipv6_leak",
      ip: null,
      region: null,
      message: `${prefix}无法确认 IPv6 出口地区（${ipv6.error}）。请重新检测。${IPV6_HINT_ZH}\nBlocked ${name}: could not verify the IPv6 egress region (${ipv6.error}). Check again. ${IPV6_HINT_EN}`,
    };
  }
  if (ipv6?.status === "ok" && ipv6.risk !== "none") {
    const { ip: address, loc: region } = ipv6.data;
    const blocked = ipv6.risk === "unsupported_region";
    const list = allowed.join(", ");
    const why = blocked ? "属于已拦截的地区" : `不在允许的地区（${list}）里`;
    const reason = blocked ? "is in a blocked region" : `is not in the allowed regions (${list})`;
    return {
      allowed: false,
      reason: ipv6.risk,
      detail: "ipv6_leak",
      ip: address,
      region,
      message: `${prefix}检测到 IPv6 出口风险，IPv6 出口 ${address}（${region}）${why}。${IPV6_HINT_ZH}\nBlocked ${name}: IPv6 egress risk detected. The IPv6 egress ${address} (${region}) ${reason}. ${IPV6_HINT_EN}`,
    };
  }
  return {
    allowed: true,
    reason: "allowed",
    ip,
    region: loc,
    message: `${name} 出口 IP ${ip}（${loc}），放行。\n${name} egress IP ${ip} (${loc}) is allowed.`,
  };
}

export class ClaudeEgressBlockedError extends Schema.TaggedError<ClaudeEgressBlockedError>()(
  "ClaudeEgressBlockedError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

/** Keeps codes and messages down the cause chain; a proxy address in them locates the break. */
function errorText(cause: unknown): string {
  const parts: Array<string> = [];
  let current: unknown = cause;
  for (let depth = 0; depth < 5 && typeof current === "object" && current !== null; depth++) {
    const fields = current as Record<string, unknown>;
    if (fields._tag === "TimeoutError") return "超时 timeout";
    for (const value of [fields.code, fields.message]) {
      if (typeof value === "string" && value !== "" && value !== "fetch failed") parts.push(value);
    }
    current = fields.cause;
  }
  return [...new Set(parts)].join(" / ") || String(cause);
}

const viaAgents = new Map<string, Undici.Dispatcher>();
const viaAgent = (via: string): Undici.Dispatcher => {
  const existing = viaAgents.get(via);
  if (existing) return existing;
  const undici = loadUndici();
  const agent =
    via === "direct"
      ? new undici.Agent({ allowH2: false, connect: ipv4FirstConnect() })
      : new undici.EnvHttpProxyAgent({
          httpProxy: via,
          httpsProxy: via,
          noProxy: loopbackBypass,
          allowH2: false,
          clientFactory: (origin) => new undici.Pool(origin, { allowH2: false }),
        });
  viaAgents.set(via, agent);
  return agent;
};

const fetchAnswer = Effect.fn("VibeBossClaudeEgress.fetch")(
  function* (url: string, _dispatcher?: Undici.Dispatcher) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* http.get(url, { headers: { "user-agent": "VibeBoss" } });
    return { status: response.status, text: yield* response.text };
  },
  (effect, _url, dispatcher) =>
    effect.pipe(
      Effect.mapError(errorText),
      // A redirect is an answer too; following one could leave the egress being judged.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.updateService(FetchHttpClient.Fetch, (fetch) =>
        dispatcher === undefined ? fetch : fetchWithDispatcher(dispatcher),
      ),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
    ),
);

const httpFetcher: Fetcher = (url, timeout, via) =>
  Effect.suspend(() => fetchAnswer(url, via === undefined ? undefined : viaAgent(via))).pipe(
    Effect.timeout(timeout),
    Effect.mapError((error) => (typeof error === "string" ? error : errorText(error))),
  );

const liveIpv6: Ipv6Inputs = {
  interfaces: networkInterfaces,
  fetch: (url) =>
    Effect.acquireUseRelease(
      Effect.sync(() => new (loadUndici().Agent)({ allowH2: false, connect: ipv6Connect() })),
      (agent) => fetchAnswer(url, agent),
      (agent) => Effect.promise(() => agent.destroy().catch(() => undefined)),
    ),
};

interface GuardConfig {
  readonly enabled: boolean;
  readonly allowedRegions: string;
  readonly routeKey: string;
}

const guardConfig = (settings: ServerSettings): GuardConfig => ({
  enabled: settings.claudeEgressGuardEnabled,
  allowedRegions: settings.claudeEgressAllowedRegions,
  routeKey: JSON.stringify([settings.networkEgressMode, settings.networkEgressProxyUrl]),
});

export function makeClaudeEgressGuard(fetcher: Fetcher, ipv6?: Ipv6Inputs) {
  // Null until settings load; the server applies them before any Claude turn can start.
  let config: GuardConfig | null = null;
  const makeState = () => ({
    gate: Semaphore.makeUnsafe(1),
    proxy: undefined as string | undefined,
    fingerprint: undefined as string | null | undefined,
    passed: new Map<string, number>(),
  });
  const states = { anthropic: makeState(), openai: makeState(), antigravity: makeState() };
  let revision = 0;
  let awaitingInstall = false;
  // A process may have leased its route before an async config or history read.
  const stale = (route: EgressRoute | undefined) => awaitingInstall || isRetiredEgress(route);
  const clearPasses = () => {
    for (const state of Object.values(states)) state.passed.clear();
  };
  const invalidate = () => {
    revision++;
    awaitingInstall = false;
    clearPasses();
  };

  const probeService = Effect.fnUntraced(function* (
    service: EgressService,
    target: string,
    route: EgressRoute | undefined,
    measuredProxy: string | undefined,
    origin: URL | null,
    echo: string,
    request: Fetcher,
  ): Effect.fn.Return<TraceProbe> {
    if (!origin || !["http:", "https:"].includes(origin.protocol))
      return { ok: false, error: "无法确认服务地址 / Unknown service address" };
    const httpPac = service === "openai" && origin.protocol === "http:" && !!route?.pacScript;
    const same = httpPac
      ? origin.pathname !== "/" && route.sameRoute(target, echo)
      : new URL(echo).origin === origin.origin || route?.sameRoute(target, echo);
    const via = route
      ? ((origin.protocol === "http:" ? route.http : route.https) ?? "direct")
      : undefined;
    const pac =
      !httpPac && !same && route?.pacScript ? makePacResolver(route.pacScript)(target) : null;
    const echoVia = remotePacProxy(pac) ?? measuredProxy;
    return (!same && !echoVia) || route?.error
      ? { ok: false as const, error: route?.error ?? "无法确认同一出口 / Route unknown" }
      : yield* service === "antigravity"
          ? request(target, GUARD_PROBE_TIMEOUT, via).pipe(
              Effect.flatMap((answer) =>
                googleReachable(answer.status)
                  ? probeTrace(request, echo, GUARD_PROBE_TIMEOUT, echoVia ?? via)
                  : Effect.fail("Google HTTP " + answer.status),
              ),
              Effect.catch((error) => Effect.succeed<TraceProbe>({ ok: false, error })),
            )
          : probeTrace(request, echo, GUARD_PROBE_TIMEOUT, echoVia ?? via);
  });

  const ensureService = Effect.fn("VibeBossEgressGuard.ensureService")(function* (
    service: EgressService,
    target: string,
    route?: EgressRoute,
  ) {
    if (!config?.enabled) return;
    // Pin the check before waiting for a permit. Only policy changes may reuse this route.
    const startedAtRevision = revision;
    const startedVersion = currentEgress()?.version;
    const changed = () =>
      stale(route) || revision !== startedAtRevision || currentEgress()?.version !== startedVersion;
    const retry = routeChangeMessage(service);
    const assertCurrent = Effect.suspend(() =>
      changed() ? Effect.fail(new ClaudeEgressBlockedError({ detail: retry })) : Effect.void,
    );
    yield* assertCurrent;
    // Recheck at dispatch, including Google's follow-up echo after the reachability request.
    const request: Fetcher = (...args) =>
      Effect.suspend(() => (changed() ? Effect.fail(retry) : fetcher(...args)));
    const state = states[service];
    const readProxy = service === "antigravity" ? route?.readAntigravityEchoProxy : undefined;
    const origin = URL.parse(target);
    const echo = origin ? serviceTraceUrl(service, origin) : "";
    const path = ipv6Route(route, target, echo);
    const direct = path === "direct" ? ipv6 : undefined;
    const key = [target, route?.version, typeof path === "string" ? path : path.status].join("\n");
    const now = yield* Clock.currentTimeMillis;
    yield* assertCurrent;
    if (!direct && !readProxy && state.proxy === undefined && (state.passed.get(key) ?? 0) > now)
      return;

    yield* state.gate.withPermit(
      Effect.gen(function* () {
        for (;;) {
          yield* assertCurrent;
          const current = config;
          if (!current?.enabled) return;
          const proxy = readProxy ? yield* Effect.promise(() => readProxy(target)) : undefined;
          yield* assertCurrent;
          if (state.proxy !== proxy) {
            state.passed.clear();
            state.proxy = proxy;
          }
          const fingerprint = direct ? ipv6Fingerprint(direct.interfaces) : undefined;
          if (direct && fingerprint !== state.fingerprint) {
            state.passed.clear();
            state.fingerprint = fingerprint;
          }
          const cached = (state.passed.get(key) ?? 0) > (yield* Clock.currentTimeMillis);
          let probe: TraceProbe | undefined;
          let extra: EgressIpv6Check | undefined;
          if (readProxy && proxy === undefined) {
            probe = { ok: false, error: "无法确认同一出口 / Route unknown" };
          } else if (!cached) {
            const ordinary = probeService(service, target, route, proxy, origin, echo, request);
            if (direct && fingerprint !== undefined) {
              const fetchIpv6: Ipv6Inputs["fetch"] = (url) =>
                Effect.suspend(() => (changed() ? Effect.fail(retry) : direct.fetch(url)));
              [probe, extra] = yield* Effect.all(
                [ordinary, probeIpv6(fingerprint, fetchIpv6, echo, current.allowedRegions)],
                { concurrency: "unbounded" },
              );
            } else {
              probe = yield* ordinary;
            }
            if (readProxy) {
              yield* assertCurrent;
              const confirmed = yield* Effect.promise(() => readProxy(target));
              if (confirmed !== proxy) {
                state.passed.clear();
                state.proxy = confirmed;
                probe = {
                  ok: false,
                  error: "探测期间无法确认出口 / Egress unconfirmed during check",
                };
              }
            }
          }
          const checkedAt = yield* Clock.currentTimeMillis;
          yield* assertCurrent;
          if (config !== current) continue;
          if (direct && !cached && ipv6Fingerprint(direct.interfaces) !== fingerprint) {
            state.passed.clear();
            state.fingerprint = undefined;
            probe = {
              ok: false,
              error: "探测期间 IPv6 地址已切换 / IPv6 address changed during the check",
            };
          }
          if (!probe) return;
          const verdict = judgeClaudeEgress({ ...current, service, probe, ipv6: extra });
          if (!verdict.allowed)
            return yield* new ClaudeEgressBlockedError({ detail: verdict.message });
          if (fingerprint !== null) state.passed.set(key, checkedAt + PASS_CACHE_MS);
          return;
        }
      }),
    );
  });
  const ensure = Effect.suspend(() =>
    ensureService("anthropic", "https://api.anthropic.com", currentEgress()),
  );
  return {
    configure: (settings: ServerSettings) =>
      Effect.sync(() => {
        const next = guardConfig(settings);
        if (config && config.routeKey !== next.routeKey) {
          // Settings arrive before NetworkEgress finishes selecting and installing the new route.
          revision++;
          awaitingInstall = currentEgress() !== undefined;
        } else if (
          config?.enabled === next.enabled &&
          config.allowedRegions === next.allowedRegions
        ) {
          return;
        }
        clearPasses();
        config = next;
      }),
    invalidate,
    stale,
    enabled: () => config?.enabled === true,
    ensureService,
    ensure,
  };
}

const guard = makeClaudeEgressGuard(httpFetcher, liveIpv6);

// Loaded Codex threads can skip resume, and CLI setup can outlive a completed probe.
// Keep the final check synchronous with turn/start or spawn.
export const codexRouteChangeError = (route: EgressRoute | undefined) =>
  guard.stale(route)
    ? new ClaudeEgressBlockedError({ detail: routeChangeMessage("openai") })
    : undefined;

/** Run before anything starts Claude; fails with ClaudeEgressBlockedError when it must not. */
export const guardEnabled = guard.enabled;
export const ensureServiceEgress = guard.ensureService;
export const configureEgressGuard = guard.configure;
export const ensureClaudeEgress: Effect.Effect<void, ClaudeEgressBlockedError> = guard.ensure;

/** The egress itself changed, so a cached pass no longer says anything. */
export const invalidateClaudeEgress = (): void => {
  guard.invalidate();
  for (const agent of viaAgents.values()) void agent.close().catch(() => undefined);
  viaAgents.clear();
};

export const check = Effect.fn("VibeBossClaudeEgress.runCheck")(function* (
  settings: ServerSettings,
  fetcher: Fetcher = httpFetcher,
  ipv6: Ipv6Inputs = liveIpv6,
) {
  const route = yield* leaseEgress;
  const routes = yield* checkRoutes({
    fetcher: (url, timeout, via) =>
      route?.error
        ? Effect.fail(route.error)
        : fetcher(
            url,
            timeout,
            via ??
              (route
                ? ((new URL(url).protocol === "http:" ? route.http : route.https) ?? "direct")
                : undefined),
          ),
    proxy: egressProxy(route ? { HTTPS_PROXY: route.https ?? undefined } : process.env),
    system: yield* readSystemNetwork(),
    ipv6,
    allowedRegions: settings.claudeEgressAllowedRegions,
    route,
  });
  const verdicts = routes.map((route) => ({
    service: route.service,
    verdict: judgeClaudeEgress({
      enabled: settings.claudeEgressGuardEnabled,
      allowedRegions: settings.claudeEgressAllowedRegions,
      service: route.service,
      ipv6: route.ipv6,
      probe:
        route.exit.status === "ok"
          ? { ok: true, trace: route.exit.data }
          : {
              ok: false,
              error:
                route.exit.status === "failed"
                  ? route.exit.error
                  : "无法确认同一出口 / Route unknown",
            },
    }),
  }));
  const result: ClaudeEgressCheckResult = {
    verdicts,
    checkedAt: DateTime.formatIso(yield* DateTime.now),
    routes,
    verdict: verdicts.find((item) => item.service === "anthropic")!.verdict,
    guardEnabled: settings.claudeEgressGuardEnabled,
  };
  return result;
}, Effect.scoped);
