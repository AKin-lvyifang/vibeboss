// VibeBoss: Claude only starts once api.anthropic.com places this machine's egress in a region Claude
// serves. Requests use fetch, so they leave through the egress NetworkEgress.ts installed.
import * as NodeModule from "node:module";

import {
  CLAUDE_EGRESS_BLOCKED_PREFIX,
  type ClaudeEgressCheckResult,
  type ClaudeEgressVerdict,
} from "@t3tools/contracts";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient } from "effect/http";
import type * as Undici from "undici";

import * as ServerSettingsService from "../serverSettings.ts";
import {
  ANTHROPIC_TRACE_URL,
  checkRoutes,
  egressProxy,
  type Fetcher,
  probeTrace,
  readSystemNetwork,
  type TraceProbe,
} from "./EgressRoute.ts";

export { type Fetcher, parseTrace, type TraceProbe } from "./EgressRoute.ts";

const requireUndici = NodeModule.createRequire(import.meta.url);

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
  readonly enabled: boolean;
  readonly allowedRegions: string;
  readonly probe: TraceProbe;
}): ClaudeEgressVerdict {
  if (!input.enabled) {
    return {
      allowed: true,
      reason: "disabled",
      ip: null,
      region: null,
      message:
        "Claude 出口门禁已关闭，不检测出口直接放行。\nThe Claude egress guard is off; Claude starts without an egress check.",
    };
  }
  const probe = input.probe;
  if (!probe.ok || probe.trace.loc === "") {
    const why = probe.ok ? "api.anthropic.com 没有返回地区" : probe.error;
    return {
      allowed: false,
      reason: "unreachable",
      ip: probe.ok ? probe.trace.ip : null,
      region: null,
      message: `${CLAUDE_EGRESS_BLOCKED_PREFIX}探测不到 Claude 出口（${why}），无法确认出口地区。${SETTINGS_HINT_ZH}\nBlocked Claude: could not read the Claude egress (${why}), so its region is unknown. ${SETTINGS_HINT_EN}`,
    };
  }
  const { ip, loc } = probe.trace;
  if (UNSUPPORTED_REGIONS.has(loc)) {
    return {
      allowed: false,
      reason: "unsupported_region",
      ip,
      region: loc,
      message: `${CLAUDE_EGRESS_BLOCKED_PREFIX}出口 IP ${ip}（${loc}）在 Claude 不支持的地区，继续使用有封号风险。${SETTINGS_HINT_ZH}\nBlocked Claude: egress IP ${ip} (${loc}) is in a region Claude does not serve, which puts the account at risk. ${SETTINGS_HINT_EN}`,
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
      message: `${CLAUDE_EGRESS_BLOCKED_PREFIX}出口 IP ${ip}（${loc}）不在允许的地区（${list}）里。${SETTINGS_HINT_ZH}\nBlocked Claude: egress IP ${ip} (${loc}) is not in the allowed regions (${list}). ${SETTINGS_HINT_EN}`,
    };
  }
  return {
    allowed: true,
    reason: "allowed",
    ip,
    region: loc,
    message: `Claude 出口 IP ${ip}（${loc}），放行。\nClaude egress IP ${ip} (${loc}) is allowed.`,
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
  const undici = requireUndici("undici") as typeof Undici;
  const agent = new undici.ProxyAgent({
    uri: via,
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
      Effect.provideService(
        FetchHttpClient.RequestInit,
        via === undefined
          ? { redirect: "manual" }
          : ({ redirect: "manual", dispatcher: viaAgent(via) } as unknown as RequestInit),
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
  let passUntil = 0;
  const invalidate = () => {
    passUntil = 0;
  };
  const ensure: Effect.Effect<void, ClaudeEgressBlockedError> = Effect.gen(function* () {
    const current = config;
    if (current === null || !current.enabled) return;
    if ((yield* Clock.currentTimeMillis) < passUntil) return;
    const probe = yield* probeTrace(fetcher, ANTHROPIC_TRACE_URL, GUARD_PROBE_TIMEOUT);
    const verdict = judgeClaudeEgress({ ...current, probe });
    if (!verdict.allowed) {
      invalidate();
      yield* Effect.logWarning("claude egress blocked", {
        reason: verdict.reason,
        ip: verdict.ip,
        region: verdict.region,
      });
      return yield* new ClaudeEgressBlockedError({ detail: verdict.message });
    }
    // Settings may have changed while the probe ran; only cache a pass for the same ones.
    if (config === current) passUntil = (yield* Clock.currentTimeMillis) + PASS_CACHE_MS;
  });
  return {
    configure: (settings: ServerSettings) =>
      Effect.sync(() => {
        const next = guardConfig(settings);
        if (config?.key !== next.key) invalidate();
        config = next;
      }),
    invalidate,
    /** Takes a verdict the check judged; only a pass from an enabled guard is cached. */
    remember: Effect.fn("VibeBossClaudeEgress.remember")(function* (verdict: ClaudeEgressVerdict) {
      if (verdict.reason === "allowed") {
        passUntil = (yield* Clock.currentTimeMillis) + PASS_CACHE_MS;
      } else invalidate();
    }),
    /** Fails with the reason when Claude must not start. */
    ensure,
  };
}

const guard = makeClaudeEgressGuard(httpFetcher);

/** Run before anything starts Claude; fails with ClaudeEgressBlockedError when it must not. */
export const ensureClaudeEgress: Effect.Effect<void, ClaudeEgressBlockedError> = guard.ensure;

/** The egress itself changed, so a cached pass no longer says anything. */
export const invalidateClaudeEgress = (): void => guard.invalidate();

export const start = Effect.fn("VibeBossClaudeEgress.start")(function* () {
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const changes = yield* settingsService.subscribeChanges;
  yield* guard.configure(yield* settingsService.getSettings);
  yield* Effect.forkScoped(
    changes.pipe(
      Stream.runForEach(guard.configure),
      Effect.catchCause((cause) =>
        Effect.logWarning("claude egress settings update failed", { cause }),
      ),
    ),
  );
});

export const runClaudeEgressCheck = Effect.fn("VibeBossClaudeEgress.runCheck")(function* (
  settings: ServerSettings,
  fetcher: Fetcher = httpFetcher,
) {
  const routes = yield* checkRoutes({
    fetcher,
    proxy: egressProxy(process.env),
    system: yield* readSystemNetwork(),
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
});

/** Runs the check and lets its verdict refresh the guard, so a pass is not probed again. */
export const check = Effect.fn("VibeBossClaudeEgress.check")(function* (settings: ServerSettings) {
  const result = yield* runClaudeEgressCheck(settings);
  yield* guard.remember(result.verdict);
  return result;
});
