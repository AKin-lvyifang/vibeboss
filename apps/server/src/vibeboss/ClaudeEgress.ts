// VibeBoss: Claude only starts once claude.ai places this machine's egress in a region Claude
// serves. Requests use fetch, so they leave through the egress NetworkEgress.ts installed.
import {
  CLAUDE_EGRESS_BLOCKED_PREFIX,
  type ClaudeEgressCheckResult,
  type ClaudeEgressDnsLeak,
  type ClaudeEgressIpInfo,
  type ClaudeEgressIpSecurity,
  type ClaudeEgressTrace,
  type ClaudeEgressVerdict,
} from "@t3tools/contracts";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as ServerSettingsService from "../serverSettings.ts";

/** Claude does not serve mainland China, Hong Kong or Macau. */
const UNSUPPORTED_REGIONS: ReadonlySet<string> = new Set(["CN", "HK", "MO"]);
const CLAUDE_TRACE_URL = "https://claude.ai/cdn-cgi/trace";
const CLOUDFLARE_TRACE_URL = "https://www.cloudflare.com/cdn-cgi/trace";
const GUARD_PROBE_TIMEOUT = Duration.seconds(5);
const CHECK_TIMEOUT = Duration.seconds(8);
const PASS_CACHE_MS = 60_000;
const AVAILABILITY_HOSTS = ["claude.ai", "anthropic.com", "api.anthropic.com"] as const;

export type TraceProbe =
  | { readonly ok: true; readonly trace: ClaudeEgressTrace }
  | { readonly ok: false; readonly error: string };

export function parseTrace(text: string): ClaudeEgressTrace | null {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/u)) {
    const at = line.indexOf("=");
    if (at > 0) fields.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const ip = fields.get("ip");
  if (!ip) return null;
  return { ip, loc: (fields.get("loc") ?? "").toUpperCase(), colo: fields.get("colo") ?? "" };
}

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
    const why = probe.ok ? "claude.ai 没有返回地区" : probe.error;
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

export interface HttpAnswer {
  readonly status: number;
  readonly text: string;
}
/** Fails with a readable reason on network failure or timeout; any HTTP status succeeds. */
export type Fetcher = (
  url: string,
  timeout: Duration.Duration,
) => Effect.Effect<HttpAnswer, string>;

function errorText(cause: unknown): string {
  const parts: Array<string> = [];
  let current: unknown = cause;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth++) {
    const fields = current as Record<string, unknown>;
    if (fields._tag === "TimeoutError") return "超时 timeout";
    if (typeof fields.code === "string") parts.push(fields.code);
    else if (typeof fields.message === "string" && fields.message !== "" && parts.length === 0) {
      parts.push(fields.message);
    }
    current = fields.cause;
  }
  return parts.join(" / ") || String(cause);
}

const httpFetcher: Fetcher = Effect.fn("VibeBossClaudeEgress.fetch")(
  function* (url: string, _timeout: Duration.Duration) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* http.get(url, { headers: { "user-agent": "VibeBoss" } });
    return { status: response.status, text: yield* response.text };
  },
  (effect, _url, timeout) =>
    effect.pipe(
      Effect.timeout(timeout),
      Effect.mapError(errorText),
      // A redirect is an answer too; following one could leave the egress being judged.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
    ),
);

const probeTrace = (
  fetcher: Fetcher,
  url: string,
  timeout: Duration.Duration,
): Effect.Effect<TraceProbe> =>
  fetcher(url, timeout).pipe(
    Effect.map((answer): TraceProbe => {
      if (answer.status !== 200) return { ok: false, error: `HTTP ${answer.status}` };
      const trace = parseTrace(answer.text);
      return trace === null ? { ok: false, error: "trace 里没有 ip" } : { ok: true, trace };
    }),
    Effect.catch((error) => Effect.succeed<TraceProbe>({ ok: false, error })),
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
    const probe = yield* probeTrace(fetcher, CLAUDE_TRACE_URL, GUARD_PROBE_TIMEOUT);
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

// Check: every item runs in parallel and fails on its own.

type Item<A> =
  | { readonly status: "ok"; readonly data: A }
  | { readonly status: "failed"; readonly error: string };

const item = <A>(effect: Effect.Effect<A, string>): Effect.Effect<Item<A>> =>
  effect.pipe(
    Effect.match({
      onSuccess: (data): Item<A> => ({ status: "ok", data }),
      onFailure: (error): Item<A> => ({ status: "failed", error }),
    }),
  );

const fromProbe = (probe: TraceProbe): Item<ClaudeEgressTrace> =>
  probe.ok ? { status: "ok", data: probe.trace } : { status: "failed", error: probe.error };

const parseWith = <A>(parse: () => A): Effect.Effect<A, string> =>
  Effect.try({ try: parse, catch: errorText });

const getJson = (fetcher: Fetcher, url: string) =>
  fetcher(url, CHECK_TIMEOUT).pipe(
    Effect.flatMap((answer) =>
      answer.status === 200
        ? parseWith((): Record<string, unknown> => {
            const parsed: unknown = JSON.parse(answer.text);
            if (typeof parsed !== "object" || parsed === null) {
              throw new Error("返回的不是 JSON 对象");
            }
            return parsed as Record<string, unknown>;
          })
        : Effect.fail(`HTTP ${answer.status}`),
    ),
  );

const str = (value: unknown): string => (typeof value === "string" ? value : "");

function parseIpApi(body: Record<string, unknown>): ClaudeEgressIpInfo {
  if (body.status !== "success") throw new Error(str(body.message) || "ip-api 查询失败");
  return {
    country: str(body.country),
    countryCode: str(body.countryCode),
    region: str(body.regionName),
    city: str(body.city),
    isp: str(body.isp),
    asn: str(body.as),
    kind: body.hosting === true ? "hosting" : body.mobile === true ? "mobile" : "residential",
    proxy: body.proxy === true,
  };
}

export function parseProxyCheck(body: Record<string, unknown>, ip: string): ClaudeEgressIpSecurity {
  const entry = body[ip];
  if (typeof entry !== "object" || entry === null) {
    throw new Error(str(body.message) || "proxycheck 没有返回这个 IP");
  }
  const fields = entry as Record<string, unknown>;
  const type = str(fields.type) || null;
  const risk = fields.risk === undefined ? Number.NaN : Number(fields.risk);
  return {
    // `vpn` comes with ?vpn=3; older answers only name it in `type`.
    vpn: fields.vpn === "yes" || type?.toUpperCase() === "VPN",
    proxy: fields.proxy === "yes",
    tor: type?.toUpperCase() === "TOR",
    risk: Number.isFinite(risk) ? risk : null,
    type,
    provider: str(fields.provider) || null,
  };
}

function parseDnsLeak(body: Record<string, unknown>): ClaudeEgressDnsLeak {
  const dns = body.dns;
  if (typeof dns !== "object" || dns === null) throw new Error("没有返回 DNS 信息");
  const { ip, geo } = dns as Record<string, unknown>;
  if (typeof ip !== "string" || ip === "") throw new Error("没有返回 DNS 出口 IP");
  const geoText = str(geo);
  return { ip, geo: geoText, inChina: /^(China|中国)\b/iu.test(geoText) };
}

const reach = Effect.fn("VibeBossClaudeEgress.reach")(function* (fetcher: Fetcher, host: string) {
  const startedAt = yield* Clock.currentTimeMillis;
  const answer = yield* Effect.result(fetcher(`https://${host}/`, CHECK_TIMEOUT));
  const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
  return answer._tag === "Success"
    ? { host, reachable: true, status: answer.success.status, elapsedMs, error: null }
    : { host, reachable: false, status: null, elapsedMs, error: answer.failure };
});

const randomHex = Effect.forEach(Array.from({ length: 32 }), () =>
  Random.nextIntBetween(0, 16, { halfOpen: true }),
).pipe(Effect.map((digits) => digits.map((digit) => digit.toString(16)).join("")));

export const runClaudeEgressCheck = Effect.fn("VibeBossClaudeEgress.runCheck")(function* (
  settings: ServerSettings,
  fetcher: Fetcher = httpFetcher,
) {
  const claudeProbe = yield* Effect.cached(probeTrace(fetcher, CLAUDE_TRACE_URL, CHECK_TIMEOUT));
  const claudeIp = claudeProbe.pipe(
    Effect.flatMap((probe) =>
      probe.ok
        ? Effect.succeed(probe.trace.ip)
        : Effect.fail(`没有拿到 Claude 出口 IP：${probe.error}`),
    ),
  );
  const dnsHost = yield* randomHex;
  const results = yield* Effect.all(
    {
      cloudflare: probeTrace(fetcher, CLOUDFLARE_TRACE_URL, CHECK_TIMEOUT).pipe(
        Effect.map(fromProbe),
      ),
      claude: claudeProbe,
      ipInfo: item(
        claudeIp.pipe(
          Effect.flatMap((ip) =>
            getJson(
              fetcher,
              `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,message,country,countryCode,regionName,city,isp,as,mobile,proxy,hosting`,
            ),
          ),
          Effect.flatMap((body) => parseWith(() => parseIpApi(body))),
        ),
      ),
      ipSecurity: item(
        claudeIp.pipe(
          Effect.flatMap((ip) =>
            getJson(
              fetcher,
              `https://proxycheck.io/v2/${encodeURIComponent(ip)}?vpn=3&risk=2&asn=1`,
            ).pipe(Effect.flatMap((body) => parseWith(() => parseProxyCheck(body, ip)))),
          ),
        ),
      ),
      availability: Effect.forEach(AVAILABILITY_HOSTS, (host) => reach(fetcher, host), {
        concurrency: "unbounded",
      }),
      dnsLeak: item(
        getJson(fetcher, `http://${dnsHost}.edns.ip-api.com/json`).pipe(
          Effect.flatMap((body) => parseWith(() => parseDnsLeak(body))),
        ),
      ),
    },
    { concurrency: "unbounded" },
  );
  const result: ClaudeEgressCheckResult = {
    ...results,
    checkedAt: DateTime.formatIso(yield* DateTime.now),
    claude: fromProbe(results.claude),
    verdict: judgeClaudeEgress({
      enabled: settings.claudeEgressGuardEnabled,
      allowedRegions: settings.claudeEgressAllowedRegions,
      probe: results.claude,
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
