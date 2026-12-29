import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";

const CodexRoutingConfig = Schema.Struct({
  model_provider: Schema.optionalKey(Schema.NullOr(Schema.String)),
  openai_base_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  model_providers: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        base_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
        query_params: Schema.optionalKey(Schema.Unknown),
      }),
    ),
  ),
});
const decodeCodexRoutingConfig = Schema.decodeUnknownOption(CodexRoutingConfig);

const decodeQueryParams = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.String));

/**
 * The OPENAI_BASE_URL that can redirect this Codex. Codex 0.119.0 stopped reading the variable for
 * model requests; an unknown version is treated as one that still reads it.
 */
export function codexEnvironmentBaseUrl(
  environment: NodeJS.ProcessEnv | undefined,
  userAgent: string | null | undefined,
): string | undefined {
  const version = userAgent && /\/(\S+)/u.exec(userAgent)?.[1];
  return version && parseSemver(version) && compareSemverVersions(version, "0.119.0") >= 0
    ? undefined
    : environment?.OPENAI_BASE_URL;
}

// Null is Codex's auth-dependent OpenAI default; undefined is a route that cannot be read.
export function codexRouteBaseUrl(
  config: unknown,
  environmentBaseUrl?: string,
): string | null | undefined {
  const decoded = decodeCodexRoutingConfig(config);
  if (Option.isNone(decoded)) return undefined;
  return baseUrl(decoded.value, environmentBaseUrl);
}

function baseUrl(routing: typeof CodexRoutingConfig.Type, environmentBaseUrl?: string) {
  const providerId = routing.model_provider ?? "openai";
  if (providerId === "openai") {
    const configured = routing.openai_base_url || null;
    // config/read alone cannot establish which origin wins a conflicting CLI environment override.
    if (
      environmentBaseUrl?.trim() &&
      (!configured || URL.parse(configured)?.origin !== URL.parse(environmentBaseUrl)?.origin)
    )
      return undefined;
    return configured;
  }
  const provider = routing.model_providers?.[providerId];
  return provider?.base_url || undefined;
}

/** HTTP PAC sees the full URL that Codex builds for the Responses endpoint. */
export function codexEgressTarget(
  config: unknown,
  environmentBaseUrl: string | undefined,
  httpPac: boolean,
) {
  const decoded = decodeCodexRoutingConfig(config);
  if (Option.isNone(decoded)) return undefined;
  const routing = decoded.value;
  const base = baseUrl(routing, environmentBaseUrl);
  if (!base) return base;
  const url = URL.parse(base);
  if (url?.protocol !== "http:" && url?.protocol !== "https:") return undefined;
  if (!httpPac || url.protocol === "https:") return url.origin;

  const prefix = base.replace(/\/+$/u, "");
  const providerId = routing.model_provider ?? "openai";
  if (
    providerId === "openai" &&
    environmentBaseUrl?.trim() &&
    prefix !== environmentBaseUrl.trim().replace(/\/+$/u, "")
  )
    return undefined;
  const params = routing.model_providers?.[providerId]?.query_params;
  let suffix = "";
  if (params != null) {
    const entries = decodeQueryParams(params);
    if (Option.isNone(entries)) return undefined;
    const pairs = Object.entries(entries.value);
    // Codex iterates a Rust HashMap. With multiple keys its on-wire order cannot be inferred.
    if (pairs.length > 1) return undefined;
    const pair = pairs[0];
    if (pair) suffix = "?" + pair[0] + "=" + pair[1];
  }
  const endpoint = new URL(prefix + "/responses" + suffix);
  endpoint.hash = "";
  return endpoint.href;
}
