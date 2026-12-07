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
  /** claude.ai's trace could not be read, or it named no region. */
  "unreachable",
]);
export type ClaudeEgressVerdictReason = typeof ClaudeEgressVerdictReason.Type;

export const ClaudeEgressVerdict = Schema.Struct({
  allowed: Schema.Boolean,
  reason: ClaudeEgressVerdictReason,
  ip: Schema.NullOr(Schema.String),
  region: Schema.NullOr(Schema.String),
  /** Ready-to-show explanation, Chinese line then English line. */
  message: Schema.String,
});
export type ClaudeEgressVerdict = typeof ClaudeEgressVerdict.Type;

/** A check item either has data or says why it failed; one failure never hides the others. */
const CheckItem = <S extends Schema.Top>(data: S) =>
  Schema.Union([
    Schema.Struct({ status: Schema.Literal("ok"), data }),
    Schema.Struct({ status: Schema.Literal("failed"), error: Schema.String }),
  ]);

export const ClaudeEgressIpInfo = Schema.Struct({
  country: Schema.String,
  countryCode: Schema.String,
  region: Schema.String,
  city: Schema.String,
  isp: Schema.String,
  /** ASN and owner as ip-api reports it, e.g. "AS45102 Alibaba (US) Technology Co., Ltd.". */
  asn: Schema.String,
  /** hosting wins over mobile; neither means a residential line. */
  kind: Schema.Literals(["hosting", "mobile", "residential"]),
  proxy: Schema.Boolean,
});
export type ClaudeEgressIpInfo = typeof ClaudeEgressIpInfo.Type;

export const ClaudeEgressIpSecurity = Schema.Struct({
  vpn: Schema.Boolean,
  proxy: Schema.Boolean,
  tor: Schema.Boolean,
  /** proxycheck.io risk score 0–100, null when it gave none. */
  risk: Schema.NullOr(Schema.Number),
  /** proxycheck.io's raw type, e.g. "VPN", "TOR", "Business". */
  type: Schema.NullOr(Schema.String),
  provider: Schema.NullOr(Schema.String),
});
export type ClaudeEgressIpSecurity = typeof ClaudeEgressIpSecurity.Type;

export const ClaudeEgressHostReach = Schema.Struct({
  host: Schema.String,
  /** Any HTTP answer counts, including claude.ai's 403 to scripts. */
  reachable: Schema.Boolean,
  status: Schema.NullOr(Schema.Number),
  elapsedMs: Schema.Number,
  error: Schema.NullOr(Schema.String),
});
export type ClaudeEgressHostReach = typeof ClaudeEgressHostReach.Type;

export const ClaudeEgressDnsLeak = Schema.Struct({
  /** The resolver that looked up the probe name. */
  ip: Schema.String,
  /** ip-api's "Country - Operator" text for that resolver. */
  geo: Schema.String,
  /** Shown as a warning only; it never blocks Claude. */
  inChina: Schema.Boolean,
});
export type ClaudeEgressDnsLeak = typeof ClaudeEgressDnsLeak.Type;

export const ClaudeEgressCheckResult = Schema.Struct({
  checkedAt: Schema.String,
  /** What www.cloudflare.com saw; it can differ from Claude's when a PAC splits by domain. */
  cloudflare: CheckItem(ClaudeEgressTrace),
  /** What claude.ai saw; the guard judges this one. */
  claude: CheckItem(ClaudeEgressTrace),
  ipInfo: CheckItem(ClaudeEgressIpInfo),
  ipSecurity: CheckItem(ClaudeEgressIpSecurity),
  /** claude.ai, anthropic.com and api.anthropic.com, in that order. */
  availability: Schema.Array(ClaudeEgressHostReach),
  dnsLeak: CheckItem(ClaudeEgressDnsLeak),
  /** The guard's own judgement of this check's claude.ai trace. */
  verdict: ClaudeEgressVerdict,
  guardEnabled: Schema.Boolean,
});
export type ClaudeEgressCheckResult = typeof ClaudeEgressCheckResult.Type;
