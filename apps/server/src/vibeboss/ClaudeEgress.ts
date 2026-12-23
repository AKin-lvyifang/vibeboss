import {
  currentEgress,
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
  ANTHROPIC_TRACE_URL,
  checkRoutes,
  egressProxy,
  googleReachable,
  type Fetcher,
  probeTrace,
  makePacResolver,
  remotePacProxy,
  readSystemNetwork,
  type TraceProbe,
} from "./EgressRoute.ts";

export { type Fetcher, parseTrace, type TraceProbe } from "./EgressRoute.ts";

/** Claude does not serve mainland China, Hong Kong or Macau. */
const UNSUPPORTED_REGIONS: ReadonlySet<string> = new Set(["CN", "HK", "MO"]);
const GUARD_PROBE_TIMEOUT = Duration.seconds(5);
const PASS_CACHE_MS = 60_000;

function parseAllowedRegions(value: string): ReadonlyArray<string> {
  return value
    .split(/[\s,，;]+/u)
    .map((code) => code.trim().toUpperCase())
    .filter((code) => /^[A-Z]{2}$/u.test(code));
}

const SETTINGS_HINT_ZH = "去「设置 → 网络出口」检测出口后再试。";
const SETTINGS_HINT_EN = "Open Settings → Network egress to check the egress, then retry.";

export function judgeClaudeEgress(input: {
  readonly service?: EgressService;
  readonly enabled: boolean;
  readonly allowedRegions: string;
  readonly probe: TraceProbe;
}): ClaudeEgressVerdict {
  const name =
    input.service === "openai"
      ? "Codex"
      : input.service === "antigravity"
        ? "Antigravity"
        : "Claude";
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
  if (UNSUPPORTED_REGIONS.has(loc)) {
    return {
      allowed: false,
      reason: "unsupported_region",
      ip,
      region: loc,
      message: `${prefix}出口 IP ${ip}（${loc}）属于已拦截的地区。${SETTINGS_HINT_ZH}\nBlocked ${name}: egress IP ${ip} (${loc}) is in a blocked region. ${SETTINGS_HINT_EN}`,
    };
  }
  const allowed = parseAllowedRegions(input.allowedRegions);
  if (allowed.length > 0 && !allowed.includes(loc)) {
    const list = allowed.join(", ");
    return {
      allowed: false,
      reason: "not_in_allowed_regions",
      ip,
      region: loc,
      message: `${prefix}出口 IP ${ip}（${loc}）不在允许的地区（${list}）里。${SETTINGS_HINT_ZH}\nBlocked ${name}: egress IP ${ip} (${loc}) is not in the allowed regions (${list}). ${SETTINGS_HINT_EN}`,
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
      ? new undici.Agent({ allowH2: false })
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

const httpFetcher: Fetcher = Effect.fn("VibeBossClaudeEgress.fetch")(
  function* (url: string, _timeout: Duration.Duration, _via?: string) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* http.get(url, { headers: { "user-agent": "VibeBoss" } });
    return { status: response.status, text: yield* response.text };
  },
  (effect, _url, timeout, via) =>
    effect.pipe(
      Effect.timeout(timeout),
      Effect.mapError(errorText),
      // A redirect is an answer too; following one could leave the egress being judged.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.updateService(FetchHttpClient.Fetch, (fetch) =>
        via === undefined ? fetch : fetchWithDispatcher(viaAgent(via)),
      ),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
    ),
);

interface GuardConfig {
  readonly enabled: boolean;
  readonly allowedRegions: string;
  /** Changes whenever anything that moves or judges the egress changes. */
  readonly key: string;
}

const guardConfig = (settings: ServerSettings): GuardConfig => ({
  enabled: settings.claudeEgressGuardEnabled,
  allowedRegions: settings.claudeEgressAllowedRegions,
  key: JSON.stringify([
    settings.networkEgressMode,
    settings.networkEgressProxyUrl,
    settings.claudeEgressGuardEnabled,
    settings.claudeEgressAllowedRegions,
  ]),
});

export function makeClaudeEgressGuard(fetcher: Fetcher) {
  // Null until settings load; the server applies them before any Claude turn can start.
  let config: GuardConfig | null = null;
  const makeState = () => ({
    gate: Semaphore.makeUnsafe(1),
    proxy: undefined as string | undefined,
    passed: new Map<string, number>(),
  });
  const states = { anthropic: makeState(), openai: makeState(), antigravity: makeState() };
  let revision = 0;
  const invalidate = () => {
    revision++;
    for (const state of Object.values(states)) state.passed.clear();
  };

  const probeService = Effect.fnUntraced(function* (
    service: EgressService,
    target: string,
    route: EgressRoute | undefined,
    measuredProxy: string | undefined,
    unknownTarget: string | undefined,
  ): Effect.fn.Return<TraceProbe> {
    const origin = URL.parse(target);
    if (!origin || !["http:", "https:"].includes(origin.protocol))
      return {
        ok: false,
        error: ["无法确认服务地址 / Unknown service address", unknownTarget]
          .filter(Boolean)
          .join(": "),
      };
    const echo =
      service === "antigravity"
        ? "https://www.cloudflare.com/cdn-cgi/trace"
        : service === "openai"
          ? origin.origin + "/cdn-cgi/trace"
          : ANTHROPIC_TRACE_URL;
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
          ? fetcher(target, GUARD_PROBE_TIMEOUT, via).pipe(
              Effect.flatMap((answer) =>
                googleReachable(answer.status)
                  ? probeTrace(fetcher, echo, GUARD_PROBE_TIMEOUT, echoVia ?? via)
                  : Effect.fail("Google HTTP " + answer.status),
              ),
              Effect.catch((error) => Effect.succeed<TraceProbe>({ ok: false, error })),
            )
          : probeTrace(fetcher, echo, GUARD_PROBE_TIMEOUT, echoVia ?? via);
  });

  const ensureService = Effect.fn("VibeBossEgressGuard.ensureService")(function* (
    service: EgressService,
    target: string,
    route?: EgressRoute,
    /** Why `target` could not be read, when it is empty. */
    unknownTarget?: string,
  ) {
    if (!config?.enabled) return;
    const state = states[service];
    const readProxy = service === "antigravity" ? route?.readAntigravityEchoProxy : undefined;
    const key = [target, route?.version].join("\n");
    const now = yield* Clock.currentTimeMillis;
    if (!readProxy && state.proxy === undefined && (state.passed.get(key) ?? 0) > now) return;

    yield* state.gate.withPermit(
      Effect.gen(function* () {
        for (let current = config; current?.enabled; current = config) {
          const startedAtRevision = revision;
          const proxy = readProxy ? yield* Effect.promise(() => readProxy(target)) : undefined;
          if (state.proxy !== proxy) {
            state.passed.clear();
            state.proxy = proxy;
          }
          const cached = (state.passed.get(key) ?? 0) > (yield* Clock.currentTimeMillis);
          let probe: TraceProbe | undefined;
          if (readProxy && proxy === undefined) {
            probe = { ok: false, error: "无法确认同一出口 / Route unknown" };
          } else if (!cached) {
            probe = yield* probeService(service, target, route, proxy, unknownTarget);
            if (readProxy) {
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
          if (config?.key !== current.key) continue;
          if (revision !== startedAtRevision)
            probe = { ok: false, error: "探测期间出口已切换 / Egress changed during the check" };
          if (!probe) return;
          const verdict = judgeClaudeEgress({ ...current, service, probe });
          if (!verdict.allowed)
            return yield* new ClaudeEgressBlockedError({ detail: verdict.message });
          state.passed.set(key, checkedAt + PASS_CACHE_MS);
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
        if (config?.key !== next.key) invalidate();
        config = next;
      }),
    invalidate,
    enabled: () => config?.enabled === true,
    ensureService,
    ensure,
  };
}

const guard = makeClaudeEgressGuard(httpFetcher);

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
    route,
  });
  const anthropic = routes.find((route) => route.service === "anthropic");
  const probe: TraceProbe =
    anthropic?.exit.status === "ok"
      ? { ok: true, trace: anthropic.exit.data }
      : {
          ok: false,
          error: anthropic?.exit.status === "failed" ? anthropic.exit.error : "没有探测",
        };
  const result: ClaudeEgressCheckResult = {
    verdicts: routes.map((route) => ({
      service: route.service,
      verdict: judgeClaudeEgress({
        enabled: settings.claudeEgressGuardEnabled,
        allowedRegions: settings.claudeEgressAllowedRegions,
        service: route.service,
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
    })),
    checkedAt: DateTime.formatIso(yield* DateTime.now),
    routes,
    verdict: judgeClaudeEgress({
      enabled: settings.claudeEgressGuardEnabled,
      allowedRegions: settings.claudeEgressAllowedRegions,
      probe,
    }),
    guardEnabled: settings.claudeEgressGuardEnabled,
  };
  return result;
}, Effect.scoped);
