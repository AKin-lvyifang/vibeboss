import {
  isLocalLoopbackHost,
  isPrivateNetworkHost,
  normalizeHostname,
} from "@t3tools/shared/hostClassification";
import type { EgressRoute } from "@t3tools/shared/VibeBossEgress";
// VibeBoss: works out the route each agent's requests take (proxy, the system PAC's upstream,
// exit, resolver) from this machine's own settings, and only echoes the exit and resolver over
// that same route. Nothing here leaves outside the egress NetworkEgress.ts installed.
import * as NodeVM from "node:vm";

import type {
  ClaudeEgressTrace,
  EgressDnsEcho,
  EgressIpv6Check,
  EgressProxyHop,
  EgressRouteCheck,
  EgressService,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Fiber from "effect/Fiber";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { CLOUDFLARE_TRACE, makeIpv6Checks, parseTrace, type Ipv6Inputs } from "./Ipv6Egress.ts";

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

const SERVICES: ReadonlyArray<{ readonly service: EgressService; readonly host: string }> = [
  { service: "anthropic", host: "api.anthropic.com" },
  { service: "openai", host: "api.openai.com" },
  { service: "antigravity", host: "cloudcode-pa.googleapis.com" },
];

const ANTHROPIC_TRACE_URL = "https://api.anthropic.com/cdn-cgi/trace";

// Both address families must exercise the same host's routing rules.
// Only Google lacks a trace of its own.
export function serviceTraceUrl(service: EgressService, target: URL) {
  if (service === "anthropic") return ANTHROPIC_TRACE_URL;
  if (service === "openai") return target.origin + "/cdn-cgi/trace";
  return CLOUDFLARE_TRACE;
}

/** The unauthenticated Google root normally answers 404. Gateway errors cannot prove reachability. */
export function googleReachable(status: number): boolean {
  return status >= 200 && status < 500 && status !== 407;
}

const traceFrom = (answer: HttpAnswer): TraceProbe => {
  if (answer.status !== 200) return { ok: false, error: `HTTP ${answer.status}` };
  const trace = parseTrace(answer.text);
  return trace === null ? { ok: false, error: "trace 的 IP 或地区无效" } : { ok: true, trace };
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
  | {
      readonly kind: "proxy";
      readonly address: string;
      readonly secure: boolean;
      readonly socks?: true;
    }
  | null;

function parsePacResult(result: unknown): PacDecision {
  if (typeof result !== "string") return null;
  const choices = result
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  if (choices.length !== 1) return null;
  const first = choices[0]!;
  if (/^DIRECT$/iu.test(first)) return { kind: "direct" };
  const match = /^(PROXY|HTTP|HTTPS|SOCKS5)\s+((?:\[[\da-f:]+\]|[\w.-]+):(\d+))$/iu.exec(first);
  if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) return null;
  return match?.[2]
    ? {
        kind: "proxy",
        address: match[2],
        secure: match[1]!.toUpperCase() === "HTTPS",
        ...(match[1]!.toUpperCase() === "SOCKS5" ? { socks: true as const } : {}),
      }
    : null;
}

export function isLoopbackProxy(host: string) {
  const literal = host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host;
  const name = normalizeHostname(URL.parse("http://" + literal)?.hostname ?? host);
  // URL normalizes IPv4-mapped IPv6 literals to their hexadecimal form.
  return (
    isLocalLoopbackHost(name) || name.endsWith(".localhost") || /^::ffff:7f[0-9a-f]{2}:/u.test(name)
  );
}

export function remotePacProxy(decision: PacDecision): string | undefined {
  if (decision?.kind !== "proxy") return undefined;
  const raw =
    (decision.socks ? "socks5" : decision.secure ? "https" : "http") + "://" + decision.address;
  const url = URL.parse(raw);
  if (!url || isLoopbackProxy(url.hostname)) return undefined;
  // Normalized so one upstream spelled two ways (case, leading zeros) compares equal.
  const port = url.port || { "http:": "80", "https:": "443" }[url.protocol] || "1080";
  return url.protocol + "//" + url.hostname.toLowerCase() + ":" + port;
}

const sameDecision = (a: PacDecision, b: PacDecision): boolean =>
  a !== null &&
  b !== null &&
  a.kind === b.kind &&
  (a.kind === "direct" ||
    (b.kind === "proxy" &&
      a.address === b.address &&
      a.secure === b.secure &&
      a.socks === b.socks));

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
let unsupportedPacCall = false;
function unsupportedHelper() { unsupportedPacCall = true; throw new Error("Unsupported PAC helper"); }
var isResolvable = unsupportedHelper, dnsResolve = unsupportedHelper, isInNet = unsupportedHelper,
    myIpAddress = unsupportedHelper, weekdayRange = unsupportedHelper,
    dateRange = unsupportedHelper, timeRange = unsupportedHelper;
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
export function compilePac(script: string): (url: string) => string | null {
  const context = NodeVM.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: "afterEvaluate",
  });
  NodeVM.runInContext(
    `${PAC_HELPERS}\n${script}\nif (typeof FindProxyForURL !== "function") throw new Error("Missing FindProxyForURL");`,
    context,
    { timeout: PAC_TIMEOUT_MS },
  );
  return (url) => {
    try {
      const parsed = new URL(url);
      // A CONNECT tunnel exposes only the HTTPS authority to the local PAC listener.
      const pacUrl = parsed.protocol === "https:" ? parsed.origin + "/" : parsed.href;
      const host = parsed.hostname;
      const result: unknown = NodeVM.runInContext(
        `(function () { unsupportedPacCall = false; var r = FindProxyForURL(${JSON.stringify(pacUrl)}, ${JSON.stringify(host)}); return !unsupportedPacCall && typeof r === "string" ? r : null; })()`,
        context,
        { timeout: PAC_TIMEOUT_MS },
      );
      return typeof result === "string" ? result : null;
    } catch {
      return null;
    }
  };
}

function pacForMeasurement(script: string) {
  try {
    return compilePac(script);
  } catch {
    // An unusable script cannot establish a route for any echo.
    return () => null;
  }
}

export function makePacResolver(script: string): (url: string) => PacDecision {
  const evaluate = pacForMeasurement(script);
  return (url) => parsePacResult(evaluate(url));
}

// Only this decision authorizes an extra, direct connection to the corresponding IPv6 echo.
export function ipv6Route(
  route: EgressRoute | undefined,
  target: string,
  echo: string,
  evaluate = route?.pacScript ? pacForMeasurement(route.pacScript) : null,
  raw = evaluate?.(target),
): "direct" | Extract<EgressIpv6Check, { status: "proxied" | "unknown" }> {
  const unknown = {
    status: "unknown",
    stage: "route",
    error: "无法确认 IPv6 线路 / IPv6 route unknown",
  } as const;
  const url = URL.parse(target);
  if (
    !route ||
    route.error ||
    route.source === "blocked" ||
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    isPrivateNetworkHost(url.hostname)
  )
    return unknown;
  if (route.source === "direct")
    return route.http === null && route.https === null ? "direct" : unknown;
  if (route.source !== "pac") return { status: "proxied" };
  if (!evaluate) return unknown;
  const decision = parsePacResult(raw);
  if (decision?.kind === "proxy") return { status: "proxied" };
  if (decision?.kind === "direct") {
    return parsePacResult(evaluate(echo))?.kind === "direct" ? "direct" : unknown;
  }
  const choices =
    raw
      ?.split(";")
      .filter((part) => part.trim())
      .map(parsePacResult) ?? [];
  if (
    choices.every(Boolean) &&
    choices.some((item) => item?.kind === "proxy") &&
    choices.some((item) => item?.kind === "direct")
  )
    return { status: "proxied" };
  return unknown;
}

// This machine

export function parseScutilPac(output: string) {
  const lines = output.trim().split(/\r?\n/u);
  const hasRoot = lines[0]?.trim() === "<dictionary> {";
  const root = new Map<string, string>();
  const scopes = [root];
  const interfaces = new Set<typeof root>();
  const stack = [{ name: "", fields: root }];
  for (const raw of hasRoot ? lines.slice(1) : lines) {
    const line = raw.trim();
    const group = /^(.+?)\s*:\s*<(dictionary|array)>\s*\{$/u.exec(line);
    if (group) {
      const fields = new Map<string, string>();
      if (stack.length === 2 && stack[1]?.name === "__SCOPED__" && group[2] === "dictionary")
        interfaces.add(fields);
      scopes.push(fields);
      stack.push({ name: group[1]!, fields });
    } else if (line === "}") {
      stack.pop();
      if (!stack.length) break;
    } else {
      const field =
        /^(ProxyAutoConfigEnable|ProxyAutoDiscoveryEnable|ProxyAutoConfigURLString)\s*:\s*(\S+)$/u.exec(
          line,
        );
      if (field) stack.at(-1)!.fields.set(field[1]!, field[2]!);
    }
  }

  const active = scopes.filter((fields) => fields.get("ProxyAutoConfigEnable") === "1");
  const discovery = scopes.some((fields) => fields.get("ProxyAutoDiscoveryEnable") === "1");
  const enabled = discovery || active.length > 0;
  let url: string | null = null;
  if (!discovery && active.every((fields) => fields.has("ProxyAutoConfigURLString"))) {
    if (active.includes(root)) url = root.get("ProxyAutoConfigURLString")!;
    else if (active.every((fields) => interfaces.has(fields))) {
      const urls = new Set(active.map((fields) => fields.get("ProxyAutoConfigURLString")!));
      if (urls.size === 1) url = [...urls][0]!;
    }
  }
  return { url, enabled, confirmedDisabled: hasRoot && !stack.length && !enabled };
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
  return {
    pacUrl: parseScutilPac(proxy).url,
    dnsServers: parseScutilDns(dns),
  } satisfies SystemNetwork;
});

/** The proxy agents inherit, as NetworkEgress.ts set it. */
export function egressProxy(env: NodeJS.ProcessEnv): { address: string; local: boolean } | null {
  const raw = env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy;
  if (!raw?.trim()) return null;
  try {
    const url = new URL(raw.trim());
    return { address: url.host, local: isLoopbackProxy(url.hostname) };
  } catch {
    return null;
  }
}

/** Index of the proxy the request broke at, or "service" when it got past them all. */
function locateFailure(error: string, proxies: ReadonlyArray<EgressProxyHop>): number | "service" {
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
  readonly ipv6?: Ipv6Inputs;
  readonly allowedRegions?: string;
  readonly route?: EgressRoute | undefined;
}

export const checkRoutes = Effect.fn("VibeBossEgressRoute.checkRoutes")(function* (
  inputs: RouteInputs,
) {
  const { fetcher, proxy, system } = inputs;
  const pac = inputs.route?.pacScript ? pacForMeasurement(inputs.route.pacScript) : null;
  const ipv6Check = inputs.ipv6
    ? yield* makeIpv6Checks(inputs.ipv6, inputs.allowedRegions ?? "")
    : () => Effect.undefined;

  const checkOne = Effect.fn("VibeBossEgressRoute.checkOne")(function* (
    target: (typeof SERVICES)[number],
  ) {
    const origin = new URL(`https://${target.host}/`);
    const trace = serviceTraceUrl(target.service, origin);
    const reachUrl = target.service === "antigravity" ? origin.href : trace;
    const raw = pac?.(reachUrl);
    const decision = parsePacResult(raw);
    const path = ipv6Route(inputs.route, reachUrl, trace, pac, raw);
    const pending = path === "direct" ? yield* Effect.forkChild(ipv6Check(trace)) : undefined;
    const proxies: Array<EgressProxyHop> = proxy
      ? [{ address: proxy.address, local: proxy.local, viaPac: false }]
      : [];
    if (pac && decision?.kind === "proxy") {
      proxies.push({ address: decision.address, local: false, viaPac: true });
    }
    // An echo only speaks for this route when it leaves the same way the service does.
    // A PAC that is in use but could not be read or decided is unknown, not "the same route".
    const echoRoute = (url: string): { via?: string } | "differs" => {
      if (!pac)
        return (inputs.route?.sameRoute(reachUrl, url) ??
          (proxy === null || new URL(reachUrl).origin === new URL(url).origin))
          ? {}
          : "differs";
      if (decision === null) return "differs";
      if (
        sameDecision(parsePacResult(pac(url)), decision) &&
        (decision.kind === "direct" || remotePacProxy(decision))
      )
        return {};
      const via = remotePacProxy(decision);
      return via ? { via } : "differs";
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

    const exitProbe = Effect.fnUntraced(function* (): Effect.fn.Return<EgressRouteCheck["exit"]> {
      if (target.service !== "antigravity") {
        if (reachAnswer._tag === "Failure") {
          return { status: "failed", error: reachAnswer.failure };
        }
        const probe = traceFrom(reachAnswer.success);
        return probe.ok
          ? { status: "ok", data: probe.trace }
          : { status: "failed", error: probe.error };
      }
      if (!reach.ok) return { status: "failed", error: reach.error ?? "Google unreachable" };
      if (reach.status === null || !googleReachable(reach.status))
        return { status: "failed", error: "Google HTTP " + reach.status };
      const route = echoRoute(trace);
      const readProxy = inputs.route?.readAntigravityEchoProxy;
      const via =
        route === "differs"
          ? readProxy && (yield* Effect.promise(() => readProxy(reachUrl)))
          : route.via;
      if (route === "differs" && !via) return { status: "skipped", reason: "route_differs" };
      const probe = yield* probeTrace(fetcher, trace, CHECK_TIMEOUT, via);
      return probe.ok
        ? { status: "ok", data: probe.trace }
        : { status: "failed", error: probe.error };
    });

    const exit = yield* exitProbe();
    const ipv6Result = path === "direct" ? yield* Fiber.join(pending!) : path;
    const resolvesHere = proxies.length === 0 || (pac !== null && decision?.kind === "direct");
    return {
      service: target.service,
      host: target.host,
      proxies,
      pacDirect: pac !== null && decision?.kind === "direct",
      reach,
      exit,
      dns,
      ...(ipv6Result ? { ipv6: ipv6Result } : {}),
      localDns: resolvesHere ? system.dnsServers : [],
    } satisfies EgressRouteCheck;
  });

  return yield* Effect.forEach(SERVICES, checkOne, { concurrency: "unbounded" });
});
