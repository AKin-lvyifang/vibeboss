// VibeBoss: works out the route each agent's requests take (proxy, the system PAC's upstream,
// exit, resolver) from this machine's own settings, and only echoes the exit and resolver over
// that same route. Nothing here leaves outside the egress NetworkEgress.ts installed.
import * as NodeVM from "node:vm";

import type {
  ClaudeEgressTrace,
  EgressDnsEcho,
  EgressProxyHop,
  EgressRouteCheck,
  EgressService,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export interface HttpAnswer {
  readonly status: number;
  readonly text: string;
}
/**
 * Fails with a readable reason on network failure or timeout; any HTTP status succeeds.
 * `via` sends the request through that proxy URL instead of the installed egress.
 */
export type Fetcher = (
  url: string,
  timeout: Duration.Duration,
  via?: string,
) => Effect.Effect<HttpAnswer, string>;

export type TraceProbe =
  | { readonly ok: true; readonly trace: ClaudeEgressTrace }
  | { readonly ok: false; readonly error: string };

const CHECK_TIMEOUT = Duration.seconds(8);
const PAC_TIMEOUT = Duration.seconds(5);

const SERVICES: ReadonlyArray<{
  readonly service: EgressService;
  readonly host: string;
  readonly trace: string;
}> = [
  {
    service: "anthropic",
    host: "api.anthropic.com",
    trace: "https://api.anthropic.com/cdn-cgi/trace",
  },
  { service: "openai", host: "api.openai.com", trace: "https://api.openai.com/cdn-cgi/trace" },
  // Google echoes no egress; Cloudflare's trace stands in when it leaves by the same route.
  {
    service: "antigravity",
    host: "cloudcode-pa.googleapis.com",
    trace: "https://www.cloudflare.com/cdn-cgi/trace",
  },
];

export const ANTHROPIC_TRACE_URL = "https://api.anthropic.com/cdn-cgi/trace";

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

const traceFrom = (answer: HttpAnswer): TraceProbe => {
  if (answer.status !== 200) return { ok: false, error: `HTTP ${answer.status}` };
  const trace = parseTrace(answer.text);
  return trace === null ? { ok: false, error: "trace 里没有 ip" } : { ok: true, trace };
};

export const probeTrace = (
  fetcher: Fetcher,
  url: string,
  timeout: Duration.Duration,
  via?: string,
): Effect.Effect<TraceProbe> =>
  fetcher(url, timeout, via).pipe(
    Effect.map(traceFrom),
    Effect.catch((error) => Effect.succeed<TraceProbe>({ ok: false, error })),
  );

// System PAC

export type PacDecision =
  | { readonly kind: "direct" }
  | { readonly kind: "proxy"; readonly address: string; readonly secure: boolean }
  | null;

export function parsePacResult(result: unknown): PacDecision {
  if (typeof result !== "string") return null;
  const first = result.split(";")[0]?.trim() ?? "";
  if (/^DIRECT$/iu.test(first)) return { kind: "direct" };
  const match = /^(PROXY|HTTP|HTTPS)\s+(\S+)$/iu.exec(first);
  return match?.[2]
    ? { kind: "proxy", address: match[2], secure: match[1]!.toUpperCase() === "HTTPS" }
    : null;
}

/** Only two real decisions can match; an undecided host never proves anything. */
const sameDecision = (a: PacDecision, b: PacDecision): boolean =>
  a !== null &&
  b !== null &&
  a.kind === b.kind &&
  (a.kind === "direct" || a.address === (b as { address: string }).address);

/**
 * The PAC helper functions, written as script so they are created inside the sandbox. Handing the
 * PAC any function or object from the server would let it climb to Node through `.constructor`.
 */
const PAC_HELPERS = String.raw`
function isPlainHostName(host) { return String(host).indexOf(".") === -1; }
function dnsDomainIs(host, domain) {
  host = String(host).toLowerCase(); domain = String(domain).toLowerCase();
  return host.length >= domain.length && host.slice(host.length - domain.length) === domain;
}
function localHostOrDomainIs(host, full) {
  host = String(host); full = String(full);
  return host === full || (host.indexOf(".") === -1 && full.indexOf(host + ".") === 0);
}
function dnsDomainLevels(host) { return String(host).split(".").length - 1; }
function shExpMatch(value, pattern) {
  var source = String(pattern)
    .replace(/[.+^\${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp("^" + source + "$", "i").test(String(value));
}
// Never resolve here: a lookup would leave through this machine's DNS, the very leak checked.
function isResolvable() { return false; }
function dnsResolve() { return null; }
function isInNet() { return false; }
function myIpAddress() { return "127.0.0.1"; }
function weekdayRange() { return true; }
function dateRange() { return true; }
function timeRange() { return true; }
function alert() {}
`;

const PAC_TIMEOUT_MS = 1000;

/**
 * Evaluates the user's own system PAC for the URL that will really be fetched (a PAC may route
 * http and https differently). Returns null for any URL it cannot decide.
 *
 * The PAC is downloaded, so it is treated as untrusted: its sandbox has no prototype, no
 * server-side functions, no eval, and only strings go in and only a string is read back.
 */
export function makePacResolver(script: string): (url: string) => PacDecision {
  const context = NodeVM.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
  });
  NodeVM.runInContext(`${PAC_HELPERS}\n${script}`, context, { timeout: PAC_TIMEOUT_MS });
  return (url) => {
    try {
      const host = new URL(url).hostname;
      const result: unknown = NodeVM.runInContext(
        `(function () { var r = FindProxyForURL(${JSON.stringify(url)}, ${JSON.stringify(host)}); return typeof r === "string" ? r : null; })()`,
        context,
        { timeout: PAC_TIMEOUT_MS },
      );
      return parsePacResult(result);
    } catch {
      return null;
    }
  };
}

// This machine

export function parseScutilPac(output: string): string | null {
  const field = (name: string) => output.match(new RegExp(`\\b${name}\\s*:\\s*(\\S+)`))?.[1];
  return field("ProxyAutoConfigEnable") === "1"
    ? (field("ProxyAutoConfigURLString") ?? null)
    : null;
}

export function parseScutilDns(output: string): ReadonlyArray<string> {
  const servers = [...output.matchAll(/nameserver\[\d+\]\s*:\s*(\S+)/gu)].map((match) => match[1]!);
  return [...new Set(servers)].slice(0, 3);
}

export interface SystemNetwork {
  readonly pacUrl: string | null;
  readonly dnsServers: ReadonlyArray<string>;
}

export const readSystemNetwork = Effect.fn("VibeBossEgressRoute.readSystemNetwork")(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform !== "darwin") return { pacUrl: null, dnsServers: [] } satisfies SystemNetwork;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scutil = (flag: string) =>
    spawner.string(ChildProcess.make("scutil", [flag])).pipe(
      Effect.timeout("2 seconds"),
      Effect.orElseSucceed(() => ""),
    );
  const [proxy, dns] = yield* Effect.all([scutil("--proxy"), scutil("--dns")], {
    concurrency: "unbounded",
  });
  return { pacUrl: parseScutilPac(proxy), dnsServers: parseScutilDns(dns) } satisfies SystemNetwork;
});

const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** The proxy agents inherit, as NetworkEgress.ts set it. */
export function egressProxy(env: NodeJS.ProcessEnv): { address: string; local: boolean } | null {
  const raw = env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy;
  if (!raw?.trim()) return null;
  try {
    const url = new URL(raw.trim());
    return { address: url.host, local: LOOPBACK.has(url.hostname.toLowerCase()) };
  } catch {
    return null;
  }
}

/** Index of the proxy the request broke at, or "service" when it got past them all. */
export function locateFailure(
  error: string,
  proxies: ReadonlyArray<EgressProxyHop>,
): number | "service" {
  if (proxies.length === 0) return "service";
  if (/Proxy response \(\d+\)/u.test(error)) return proxies.length - 1;
  const index = proxies.findIndex((proxy) => error.includes(proxy.address));
  return index === -1 ? "service" : index;
}

function parseDnsEcho(answer: HttpAnswer): EgressDnsEcho {
  if (answer.status !== 200) throw new Error(`HTTP ${answer.status}`);
  const body: unknown = JSON.parse(answer.text);
  const dns = typeof body === "object" && body !== null ? (body as { dns?: unknown }).dns : null;
  if (typeof dns !== "object" || dns === null) throw new Error("没有返回 DNS 信息");
  const { ip, geo } = dns as Record<string, unknown>;
  if (typeof ip !== "string" || ip === "") throw new Error("没有返回 DNS 服务器");
  return { ip, geo: typeof geo === "string" ? geo : "" };
}

const randomHex = Effect.forEach(Array.from({ length: 32 }), () =>
  Random.nextIntBetween(0, 16, { halfOpen: true }),
).pipe(Effect.map((digits) => digits.map((digit) => digit.toString(16)).join("")));

export interface RouteInputs {
  readonly fetcher: Fetcher;
  readonly proxy: { readonly address: string; readonly local: boolean } | null;
  readonly system: SystemNetwork;
}

export const checkRoutes = Effect.fn("VibeBossEgressRoute.checkRoutes")(function* (
  inputs: RouteInputs,
) {
  const { fetcher, proxy, system } = inputs;
  // The local proxy is assumed to follow the system PAC; a remote proxy or no proxy ignores it.
  const pacInUse = proxy?.local === true && system.pacUrl !== null;
  const pac =
    pacInUse && system.pacUrl
      ? yield* fetcher(system.pacUrl, PAC_TIMEOUT).pipe(
          Effect.flatMap((answer) =>
            answer.status === 200
              ? Effect.try({ try: () => makePacResolver(answer.text), catch: String })
              : Effect.fail(`HTTP ${answer.status}`),
          ),
          Effect.orElseSucceed(() => null),
        )
      : null;

  const checkOne = Effect.fn("VibeBossEgressRoute.checkOne")(function* (
    target: (typeof SERVICES)[number],
  ) {
    const reachUrl = target.service === "antigravity" ? `https://${target.host}/` : target.trace;
    const decision = pac?.(`https://${target.host}/`) ?? null;
    const proxies: Array<EgressProxyHop> = proxy
      ? [{ address: proxy.address, local: proxy.local, viaPac: false }]
      : [];
    if (pac && decision?.kind === "proxy") {
      proxies.push({ address: decision.address, local: false, viaPac: true });
    }
    // An echo only speaks for this route when it leaves the same way the service does.
    // A PAC that is in use but could not be read or decided is unknown, not "the same route".
    const echoRoute = (url: string): { via?: string } | "differs" => {
      if (!pacInUse) return {};
      if (pac === null || decision === null) return "differs";
      if (sameDecision(pac(url), decision)) return {};
      return decision.kind === "proxy"
        ? { via: `${decision.secure ? "https" : "http"}://${decision.address}` }
        : "differs";
    };
    const dnsProbe = Effect.fn("VibeBossEgressRoute.dnsProbe")(function* () {
      const echoUrl = `http://${yield* randomHex}.edns.ip-api.com/json`;
      const route = echoRoute(echoUrl);
      if (route === "differs") {
        return { status: "skipped", reason: "route_differs" } as const;
      }
      return yield* fetcher(echoUrl, CHECK_TIMEOUT, route.via).pipe(
        Effect.flatMap((answer) =>
          Effect.try({
            try: () => parseDnsEcho(answer),
            catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
          }),
        ),
        Effect.match({
          onSuccess: (data): EgressRouteCheck["dns"] => ({ status: "ok", data }),
          onFailure: (error): EgressRouteCheck["dns"] => ({ status: "failed", error }),
        }),
      );
    });

    const timedReach = Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis;
      const answer = yield* Effect.result(fetcher(reachUrl, CHECK_TIMEOUT));
      return { answer, elapsedMs: (yield* Clock.currentTimeMillis) - startedAt };
    });
    const [{ answer: reachAnswer, elapsedMs }, dns] = yield* Effect.all([timedReach, dnsProbe()], {
      concurrency: "unbounded",
    });
    const reach =
      reachAnswer._tag === "Success"
        ? {
            ok: true,
            status: reachAnswer.success.status,
            elapsedMs,
            failedAt: null,
            error: null,
          }
        : {
            ok: false,
            status: null,
            elapsedMs,
            failedAt: locateFailure(reachAnswer.failure, proxies),
            error: reachAnswer.failure,
          };

    const exitProbe = (): Effect.Effect<EgressRouteCheck["exit"]> => {
      if (target.service !== "antigravity") {
        if (reachAnswer._tag === "Failure") {
          return Effect.succeed({ status: "failed", error: reachAnswer.failure });
        }
        const probe = traceFrom(reachAnswer.success);
        return Effect.succeed(
          probe.ok ? { status: "ok", data: probe.trace } : { status: "failed", error: probe.error },
        );
      }
      const route = echoRoute(target.trace);
      if (route === "differs")
        return Effect.succeed({ status: "skipped", reason: "route_differs" });
      return probeTrace(fetcher, target.trace, CHECK_TIMEOUT, route.via).pipe(
        Effect.map((probe) =>
          probe.ok ? { status: "ok", data: probe.trace } : { status: "failed", error: probe.error },
        ),
      );
    };

    const exit = yield* exitProbe();
    const resolvesHere = proxies.length === 0 || (pac !== null && decision?.kind === "direct");
    return {
      service: target.service,
      host: target.host,
      proxies,
      pacDirect: pac !== null && decision?.kind === "direct",
      reach,
      exit,
      dns,
      localDns: resolvesHere ? system.dnsServers : [],
    } satisfies EgressRouteCheck;
  });

  return yield* Effect.forEach(SERVICES, checkOne, { concurrency: "unbounded" });
});
