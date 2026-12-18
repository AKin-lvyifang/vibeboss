import * as NodeDns from "node:dns";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import type { ClaudeEgressTrace, EgressIpv6Check } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { HttpAnswer } from "./EgressRoute.ts";

export const CLOUDFLARE_TRACE = "https://www.cloudflare.com/cdn-cgi/trace";

// Change address order only for these sockets. Node still tries the other family on failure.
export function ipv4FirstConnect(lookup: NodeNet.LookupFunction = NodeDns.lookup) {
  const preferred: NodeNet.LookupFunction = (host, options, done) =>
    lookup(host, { ...options, order: "ipv4first" }, done);
  return { autoSelectFamily: true, lookup: preferred };
}

export const ipv6Connect = { family: 6, autoSelectFamily: false };

export function parseTrace(text: string): ClaudeEgressTrace | null {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/u)) {
    const at = line.indexOf("=");
    if (at > 0) fields.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const ip = fields.get("ip");
  const loc = fields.get("loc");
  if (!ip || !NodeNet.isIP(ip) || ip.includes("%") || !loc || !/^[a-zA-Z]{2}$/u.test(loc))
    return null;
  return { ip, loc: loc.toUpperCase(), colo: fields.get("colo") ?? "" };
}

const UNSUPPORTED_REGIONS = new Set(["CN", "HK", "MO"]);

export function parseAllowedRegions(value: string) {
  return value
    .split(/[\s,，;]+/u)
    .map((code) => code.trim().toUpperCase())
    .filter((code) => /^[A-Z]{2}$/u.test(code));
}

export function regionRisk(loc: string, allowed: ReadonlyArray<string>) {
  if (UNSUPPORTED_REGIONS.has(loc)) return "unsupported_region";
  return allowed.length > 0 && !allowed.includes(loc) ? "not_in_allowed_regions" : "none";
}

type Interfaces = Record<
  string,
  ReadonlyArray<Pick<NodeOS.NetworkInterfaceInfo, "address" | "family" | "internal">> | undefined
>;
export interface Ipv6Inputs {
  readonly interfaces: () => Interfaces;
  readonly fetch: Effect.Effect<HttpAnswer, string>;
}

// Empty means no global unicast address. A failed interface read is not proof of absence.
export function ipv6Fingerprint(read: Ipv6Inputs["interfaces"]): string | null {
  try {
    const addresses = new Set<string>();
    for (const items of Object.values(read())) {
      for (const { family, internal, address } of items ?? []) {
        if (
          family === "IPv6" &&
          !internal &&
          /^[23][a-f\d]{3}:/iu.test(address) &&
          NodeNet.isIPv6(address)
        ) {
          addresses.add(address.toLowerCase());
        }
      }
    }
    return [...addresses].sort().join(",");
  } catch {
    return null;
  }
}

export const networkInterfaces = NodeOS.networkInterfaces;

export const probeIpv6 = Effect.fnUntraced(function* (
  fingerprint: string | null,
  fetch: Ipv6Inputs["fetch"],
  allowedRegions: string,
): Effect.fn.Return<EgressIpv6Check> {
  if (fingerprint === "") return { status: "none" };
  if (fingerprint === null)
    return {
      status: "unknown",
      stage: "route",
      error: "无法读取本机网卡 / Network interfaces unavailable",
    };
  const result = yield* Effect.result(fetch.pipe(Effect.timeout("3 seconds")));
  if (result._tag === "Failure") {
    const error = result.failure;
    if (typeof error !== "string")
      return { status: "unreachable", error: "IPv6 超时 / IPv6 timeout" };
    if (
      /\b(?:EHOSTUNREACH|ENETUNREACH|ENETDOWN|EHOSTDOWN|EADDRNOTAVAIL|ETIMEDOUT|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT)\b/u.test(
        error,
      )
    ) {
      return { status: "unreachable", error };
    }
    return {
      status: "unknown",
      stage: "echo",
      error: "IPv6 回显失败 / IPv6 echo failed: " + error,
    };
  }
  const { status, text } = result.success;
  const data = status === 200 ? parseTrace(text) : null;
  if (!data)
    return {
      status: "unknown",
      stage: "echo",
      error: status === 200 ? "IPv6 回显无效 / Invalid IPv6 echo" : "IPv6 HTTP " + status,
    };
  return { status: "ok", data, risk: regionRisk(data.loc, parseAllowedRegions(allowedRegions)) };
});
