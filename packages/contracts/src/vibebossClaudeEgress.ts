import * as Schema from "effect/Schema";

/** Starts every message that stops Claude, so the chat can offer a way to the check. */
export const CLAUDE_EGRESS_BLOCKED_PREFIX = "已拦截 Claude：";

/** One Cloudflare `/cdn-cgi/trace` answer: the IP a site saw and where it placed it. */
export const ClaudeEgressTrace = Schema.Struct({
  ip: Schema.String,
  /** ISO 3166-1 alpha-2 country code, upper case. */
  loc: Schema.String,
  /** Cloudflare data center that answered, e.g. FRA. */
  colo: Schema.String,
});
export type ClaudeEgressTrace = typeof ClaudeEgressTrace.Type;

export const ClaudeEgressVerdictReason = Schema.Literals([
  /** The egress region is allowed. */
  "allowed",
  /** The guard is off, so Claude starts without a probe. */
  "disabled",
  /** The egress is in a region Claude does not serve (CN, HK, MO). */
  "unsupported_region",
  /** The user listed allowed regions and the egress is not one of them. */
  "not_in_allowed_regions",
  /** api.anthropic.com's trace could not be read, or it named no region. */
  "unreachable",
]);
export type ClaudeEgressVerdictReason = typeof ClaudeEgressVerdictReason.Type;

export const ClaudeEgressVerdict = Schema.Struct({
  allowed: Schema.Boolean,
  reason: ClaudeEgressVerdictReason,
  detail: Schema.optionalKey(Schema.Literal("ipv6_leak")),
  ip: Schema.NullOr(Schema.String),
  region: Schema.NullOr(Schema.String),
  /** Ready-to-show explanation, Chinese line then English line. */
  message: Schema.String,
});
export type ClaudeEgressVerdict = typeof ClaudeEgressVerdict.Type;

/** A check item has data, says why it failed, or says why it was not run. */
const CheckItem = <S extends Schema.Top>(data: S) =>
  Schema.Union([
    Schema.Struct({ status: Schema.Literal("ok"), data }),
    Schema.Struct({ status: Schema.Literal("failed"), error: Schema.String }),
    Schema.Struct({
      status: Schema.Literal("skipped"),
      /** The echo request would leave by another route than the service, so it proves nothing. */
      reason: Schema.Literal("route_differs"),
    }),
  ]);

export const EgressService = Schema.Literals(["anthropic", "openai", "antigravity"]);
export type EgressService = typeof EgressService.Type;

/** One proxy the service's requests pass through, in order. */
export const EgressProxyHop = Schema.Struct({
  /** host:port, without credentials. */
  address: Schema.String,
  /** Listens on this machine (127.0.0.1, localhost, ::1). */
  local: Schema.Boolean,
  /** Picked by the system PAC for this host, behind the local proxy. */
  viaPac: Schema.Boolean,
});
export type EgressProxyHop = typeof EgressProxyHop.Type;

export const EgressDnsEcho = Schema.Struct({
  /** The resolver that looked up the echo name. */
  ip: Schema.String,
  /** ip-api's "Country - Operator" text for that resolver. */
  geo: Schema.String,
});
export type EgressDnsEcho = typeof EgressDnsEcho.Type;

export const EgressIpv6Check = Schema.Union([
  Schema.Struct({ status: Schema.Literal("proxied") }),
  Schema.Struct({ status: Schema.Literal("none") }),
  Schema.Struct({ status: Schema.Literal("unreachable"), error: Schema.String }),
  Schema.Struct({
    status: Schema.Literal("unknown"),
    // An uncertain route skips the extra probe. An invalid reply blocks when the guard is on.
    stage: Schema.Literals(["route", "echo"]),
    error: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal("ok"),
    data: ClaudeEgressTrace,
    risk: Schema.Literals(["none", "unsupported_region", "not_in_allowed_regions"]),
  }),
]);
export type EgressIpv6Check = typeof EgressIpv6Check.Type;

export const EgressRouteCheck = Schema.Struct({
  service: EgressService,
  /** The host the service's agent actually connects to. */
  host: Schema.String,
  proxies: Schema.Array(EgressProxyHop),
  /** The local proxy forwards this host directly (system PAC said DIRECT). */
  pacDirect: Schema.Boolean,
  reach: Schema.Struct({
    ok: Schema.Boolean,
    status: Schema.NullOr(Schema.Number),
    elapsedMs: Schema.Number,
    /** Index into proxies where the request broke, or "service" past them. */
    failedAt: Schema.NullOr(Schema.Union([Schema.Number, Schema.Literal("service")])),
    error: Schema.NullOr(Schema.String),
  }),
  exit: CheckItem(ClaudeEgressTrace),
  dns: CheckItem(EgressDnsEcho),
  ipv6: Schema.optionalKey(EgressIpv6Check),
  /** This machine's resolvers; shown when the lookup happens here. */
  localDns: Schema.Array(Schema.String),
});
export type EgressRouteCheck = typeof EgressRouteCheck.Type;

export const ClaudeEgressCheckResult = Schema.Struct({
  checkedAt: Schema.String,
  routes: Schema.Array(EgressRouteCheck),
  /** The guard's own judgement of the Anthropic route's exit. */
  verdict: ClaudeEgressVerdict,
  verdicts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ service: EgressService, verdict: ClaudeEgressVerdict })),
  ),
  guardEnabled: Schema.Boolean,
});
export type ClaudeEgressCheckResult = typeof ClaudeEgressCheckResult.Type;
