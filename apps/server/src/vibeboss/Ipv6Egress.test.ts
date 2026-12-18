// oxlint-disable effecttsgo/node-builtin-import -- Isolate DNS and interface overrides in a loopback-only process.
import * as NodeChildProcess from "node:child_process";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import { describe, it, expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeEgressCheckResult } from "@t3tools/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  currentEgress,
  publishEgress,
  PinnedEgress,
  type EgressRoute,
} from "@t3tools/shared/VibeBossEgress";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { check, makeClaudeEgressGuard } from "./ClaudeEgress.ts";
import { checkRoutes, type Fetcher } from "./EgressRoute.ts";
import { prepareRoute, selectEgress } from "./NetworkEgress.ts";
import {
  ipv6Connect,
  ipv6Fingerprint,
  makeIpv6Checks,
  probeIpv6,
  type Ipv6Inputs,
} from "./Ipv6Egress.ts";

const direct: EgressRoute = {
  source: "direct",
  http: null,
  https: null,
  version: "direct",
  sameRoute: () => true,
};
const proxy = "http://127.0.0.1:8118";
const proxied = (source: "environment" | "manual" | "custom" | "pac"): EgressRoute => ({
  source,
  http: proxy,
  https: proxy,
  version: source,
  sameRoute: () => false,
});
const pac = (rule: string): EgressRoute => ({
  ...proxied("pac"),
  pacScript: "function FindProxyForURL(url, host) { return " + rule + "; }",
});
const target = "https://api.anthropic.com";
const anthropicTrace = target + "/cdn-cgi/trace";
const openaiTrace = "https://api.openai.com/cdn-cgi/trace";
const googleTrace = "https://www.cloudflare.com/cdn-cgi/trace";
const google = "https://cloudcode-pa.googleapis.com";
const system = { networkEgressMode: "system", networkEgressProxyUrl: "" } as const;
const address = (ip: string, internal = false) => ({
  family: "IPv6" as const,
  address: ip,
  internal,
});
const sample = "2408::a";
const echo = (loc: string, ip = "2606::1") => ({
  status: 200,
  text: "ip=" + ip + "\nloc=" + loc + "\ncolo=FRA",
});
const normal: Fetcher = (url) =>
  Effect.succeed(
    url.includes(".edns.")
      ? { status: 200, text: '{"dns":{"ip":"192.0.2.1","geo":"Germany"}}' }
      : url.includes("googleapis.com")
        ? { status: 404, text: "" }
        : echo("DE", "192.0.2.1"),
  );
const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  claudeEgressGuardEnabled: true,
  claudeEgressAllowedRegions: "DE",
};
function fixture() {
  const state = { reads: 0, requests: 0, addresses: [sample], region: "CN" };
  const ipv6: Ipv6Inputs = {
    interfaces: () => {
      state.reads++;
      return { en0: state.addresses.map((ip) => address(ip)) };
    },
    fetch: () =>
      Effect.sync(() => {
        state.requests++;
        return echo(state.region);
      }),
  };
  return { state, ipv6 };
}

const routes = (route: EgressRoute, ipv6: Ipv6Inputs) =>
  checkRoutes({
    route,
    ipv6,
    fetcher: normal,
    proxy: route.https ? { address: new URL(route.https).host, local: true } : null,
    system: { pacUrl: null, dnsServers: [] },
    allowedRegions: "DE",
  });

describe("IPv6 eligibility and sharing", () => {
  it("uses only distinct global unicast addresses and ignores interface order", () => {
    const local = [
      address("::1"),
      address("fe80::a"),
      address("fd00::b"),
      address("fc00::1"),
      address("2401::1", true),
      address("ff02::1"),
      address("2400::bad::1"),
    ];
    expect(ipv6Fingerprint(() => ({ en0: local }))).toBe("");
    const a = address("2408::1"),
      b = address("3001::2");
    expect(ipv6Fingerprint(() => ({ en0: [b, a], en1: [a, ...local] }))).toBe(
      ipv6Fingerprint(() => ({ en0: [a, b] })),
    );
    expect(ipv6Fingerprint(() => ({ en0: [b, a, a] }))).toBe("2408::1,3001::2");
  });
  it.effect("sends no IPv6 requests without a global address or on an interface read error", () =>
    Effect.gen(function* () {
      const { state, ipv6 } = fixture();
      state.addresses = ["fe80::a", "fd01::b"];
      expect((yield* routes(direct, ipv6)).map((r) => r.ipv6?.status)).toEqual([
        "none",
        "none",
        "none",
      ]);
      const guard = makeClaudeEgressGuard(normal, ipv6);
      yield* guard.configure(settings);
      yield* guard.ensureService("anthropic", target, direct);
      const failed = yield* routes(direct, {
        ...ipv6,
        interfaces: () => {
          throw new Error("offline");
        },
      });
      expect(failed[0]?.ipv6).toMatchObject({ status: "unknown", stage: "route" });
      expect(state.requests).toBe(0);
    }),
  );
  it.effect.each(["custom", "environment", "manual", "pac"] as const)(
    "never probes IPv6 for %s proxies",
    (source) =>
      Effect.gen(function* () {
        const { state, ipv6 } = fixture();
        const route = source === "pac" ? pac('"PROXY upstream.invalid:80"') : proxied(source);
        const page = yield* routes(route, ipv6);
        expect(page.map((r) => r.ipv6?.status)).toEqual(["proxied", "proxied", "proxied"]);
        const guard = makeClaudeEgressGuard(normal, ipv6);
        yield* guard.configure(settings);
        yield* guard.ensureService("anthropic", target, route);
        yield* guard.ensureService("antigravity", "https://cloudcode-pa.googleapis.com", {
          ...route,
          readAntigravityEchoProxy: async () => proxy,
        });
        expect(state.requests).toBe(0);
        expect(state.reads).toBe(0);
      }),
  );
  it.effect("probes each eligible host once and omits the proxy route", () =>
    Effect.gen(function* () {
      const { state, ipv6 } = fixture();
      const page = yield* routes(
        pac('host === "api.openai.com" ? "PROXY upstream.invalid:80" : "DIRECT"'),
        ipv6,
      );
      expect(page.map((r) => r.ipv6?.status)).toEqual(["ok", "proxied", "ok"]);
      expect(state.requests).toBe(2);
      expect(state.reads).toBe(1);
    }),
  );
  it.effect.each([
    ['"PROXY a:80; DIRECT"', "proxied"],
    ['"PROXY a:80; PROXY b:80"', "unknown"],
    ['"DIRECT; DIRECT"', "unknown"],
    ['"invalid"', "unknown"],
    ["(", "unknown"],
    ["dnsResolve(host)", "unknown"],
  ] as const)(
    "skips uncertain or mixed PAC decisions without adding a block: %s",
    ([rule, status]) =>
      Effect.gen(function* () {
        const { state, ipv6 } = fixture();
        const route = pac(rule);
        const page = yield* routes(route, ipv6);
        expect(page[0]?.ipv6).toMatchObject(
          status === "unknown" ? { status, stage: "route" } : { status },
        );
        const guard = makeClaudeEgressGuard(normal, ipv6);
        yield* guard.configure(settings);
        yield* guard.ensureService("anthropic", target, route);
        expect(state.requests).toBe(0);
        expect(state.reads).toBe(0);
      }),
  );
  it.effect(
    "uses the actual Codex target and never probes local/private targets or broken routes",
    () =>
      Effect.gen(function* () {
        const { state, ipv6 } = fixture();
        const guard = makeClaudeEgressGuard(normal, ipv6);
        yield* guard.configure(settings);
        for (const host of [
          "localhost",
          "127.0.0.1",
          "[::1]",
          "[fd12::1]",
          "192.168.10.8",
          "100.88.1.1",
          "agent.local",
          "office.ts.net",
        ]) {
          yield* guard.ensureService("openai", "https://" + host, direct);
        }
        const route = pac('host === "api.openai.com" ? "PROXY upstream.invalid:80" : "DIRECT"');
        yield* guard.ensureService("openai", "https://api.openai.com", route);
        expect(
          yield* Effect.isFailure(
            guard.ensureService("openai", "https://chatgpt.com", { ...direct, error: "blocked" }),
          ),
        ).toBe(true);
        expect(state.requests).toBe(0);
        expect(
          yield* Effect.isFailure(guard.ensureService("openai", "https://chatgpt.com", route)),
        ).toBe(true);
        expect(state.requests).toBe(1);
      }),
  );
});

describe("IPv6 echo and verdict", () => {
  it.effect("allows an unreachable network and interrupts a hung echo at three seconds", () =>
    Effect.gen(function* () {
      for (const code of ["ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT"]) {
        const { ipv6 } = fixture();
        const guard = makeClaudeEgressGuard(normal, { ...ipv6, fetch: () => Effect.fail(code) });
        yield* guard.configure(settings);
        yield* guard.ensureService("anthropic", target, direct);
      }
      const pending = yield* Effect.forkChild(
        probeIpv6(sample, () => Effect.never, anthropicTrace, ""),
      );
      yield* TestClock.adjust("2999 millis");
      expect(pending.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 millis");
      expect(yield* Fiber.join(pending)).toMatchObject({ status: "unreachable" });
    }),
  );
  it.effect("blocks TLS, HTTP and malformed replies without caching a pass", () =>
    Effect.gen(function* () {
      const { ipv6 } = fixture();
      for (const failure of [
        Effect.fail("CERT_HAS_EXPIRED"),
        Effect.succeed({ status: 302, text: "" }),
        Effect.succeed({ status: 500, text: "" }),
        Effect.succeed(echo("DE", "bad")),
        Effect.succeed(echo("1A")),
        Effect.succeed(echo("USA")),
        Effect.succeed({ status: 200, text: "ip=2408::1" }),
      ]) {
        let attempts = 0;
        const guard = makeClaudeEgressGuard(normal, {
          ...ipv6,
          fetch: () => (++attempts === 1 ? failure : Effect.succeed(echo("DE"))),
        });
        yield* guard.configure(settings);
        const run = guard.ensureService("anthropic", target, direct);
        const message = (yield* Effect.flip(run)).detail;
        expect(message).toContain("无法确认 IPv6");
        expect(message).toContain("Link-local only");
        yield* run;
        expect(attempts).toBe(2);
      }
    }),
  );
  it.effect("preserves translated IPv4 echoes and applies the same regional rules", () =>
    Effect.gen(function* () {
      for (const [region, risk] of [
        ["CN", "unsupported_region"],
        ["HK", "unsupported_region"],
        ["MO", "unsupported_region"],
        ["US", "not_in_allowed_regions"],
        ["de", "none"],
      ] as const) {
        const data = yield* probeIpv6(
          sample,
          () => Effect.succeed(echo(region, "192.0.2.42")),
          anthropicTrace,
          "DE",
        );
        expect(data).toMatchObject({
          status: "ok",
          risk,
          data: { ip: "192.0.2.42", loc: region.toUpperCase() },
        });
      }
    }),
  );
  it.effect("shares the legacy verdict and returns risk even when the guard is off", () =>
    Effect.gen(function* () {
      const { state, ipv6 } = fixture();
      for (const enabled of [true, false]) {
        const result = yield* check(
          { ...settings, claudeEgressGuardEnabled: enabled },
          normal,
          ipv6,
        ).pipe(
          Effect.provideService(PinnedEgress, direct),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provide(NodeServices.layer),
        );
        expect(result.verdict).toBe(result.verdicts?.[0]?.verdict);
        expect(result.verdicts?.every((entry) => entry.verdict.allowed === !enabled)).toBe(true);
        expect(result.verdict).toMatchObject(
          enabled
            ? { reason: "unsupported_region", detail: "ipv6_leak", region: "CN" }
            : { reason: "disabled" },
        );
        expect(result.routes[0]?.ipv6).toMatchObject({ status: "ok", risk: "unsupported_region" });
        const decode = Schema.decodeUnknownEffect(ClaudeEgressCheckResult);
        expect(yield* decode(result)).toEqual(result);
        expect(
          (yield* decode({
            ...result,
            routes: result.routes.map(({ ipv6: _ipv6, ...rest }) => rest),
          })).routes[0]?.ipv6,
        ).toBeUndefined();
      }
      expect(state.requests).toBe(6);
    }),
  );
});

describe("egress switch during a guard check", () => {
  const initial = { ...settings, networkEgressMode: "direct" as const };
  const custom = proxied("custom");
  const next = { ...settings, networkEgressMode: "proxy" as const, networkEgressProxyUrl: proxy };

  it.each(["client", "generation"])(
    "blocks stale Codex %s config reads without direct probes and retries via the new proxy",
    async (entry) => {
      const fixture = NodeURL.fileURLToPath(
        new URL("./fixtures/codexEgressSwitch.mjs", import.meta.url),
      );
      await NodeUtil.promisify(NodeChildProcess.execFile)(NodeProcess.execPath, [fixture, entry], {
        timeout: 15000,
      });
    },
  );

  it.effect.each(["anthropic", "antigravity"] as const)(
    "rejects a retired %s route before checking the cache or probing",
    (service) =>
      Effect.gen(function* () {
        const original = currentEgress();
        const calls: string[] = [];
        const { state, ipv6 } = fixture();
        state.region = "DE";
        const guard = makeClaudeEgressGuard((url, timeout, via) => {
          calls.push(via ?? "default");
          return normal(url, timeout);
        }, ipv6);
        const old = { ...direct };
        const nextRoute = { ...custom, sameRoute: () => true };
        const send = (route: EgressRoute) =>
          guard.ensureService(service, service === "anthropic" ? target : google, route);
        try {
          publishEgress(old);
          yield* guard.configure(initial);
          yield* send(old);
          calls.length = 0;
          const before = state.requests;
          publishEgress(nextRoute);
          expect(yield* Effect.isFailure(send(old))).toBe(true);
          expect(calls).toEqual([]);
          expect(state.requests).toBe(before);
          yield* send(nextRoute);
          expect(calls).toEqual(service === "anthropic" ? [proxy] : [proxy, proxy]);
        } finally {
          publishEgress(original);
        }
      }),
  );

  it.effect.each(["installed", "pending", "version only"] as const)(
    "rejects in-flight and queued sends without retrying direct probes (%s)",
    (phase) =>
      Effect.gen(function* () {
        const original = currentEgress();
        const entered = yield* Deferred.make<void>();
        const finish = yield* Deferred.make<void>();
        const calls: string[] = [];
        const guard = makeClaudeEgressGuard(
          (_url, _timeout, via) =>
            Effect.sync(() => {
              calls.push(via ?? "default");
              return echo("DE", "192.0.2.1");
            }),
          {
            interfaces: () => ({ en0: [address(sample)] }),
            fetch: () =>
              Effect.gen(function* () {
                calls.push("IPv6");
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(finish);
                return echo("DE");
              }),
          },
        );
        try {
          publishEgress({ ...direct });
          yield* guard.configure(initial);
          const first = yield* Effect.forkChild(Effect.result(guard.ensure));
          yield* Deferred.await(entered);
          const queued = yield* Effect.forkChild(Effect.result(guard.ensure), {
            startImmediately: true,
          });
          expect(calls.toSorted()).toEqual(["IPv6", "direct"]);
          calls.length = 0;
          if (phase !== "version only") yield* guard.configure(next);
          if (phase !== "pending") publishEgress(custom);
          if (phase === "installed") guard.invalidate();
          yield* Deferred.succeed(finish, undefined);
          const results = [yield* Fiber.join(first), yield* Fiber.join(queued)];
          if (phase === "pending") results.push(yield* Effect.result(guard.ensure));
          expect(calls).toEqual([]);
          for (const result of results) {
            expect(result).toMatchObject({
              _tag: "Failure",
              failure: { detail: expect.stringContaining("探测期间出口已切换，请重发") },
            });
          }
          if (phase === "pending") {
            publishEgress(custom);
            guard.invalidate();
          }
          yield* guard.ensure;
          expect(calls).toEqual([proxy]);
        } finally {
          publishEgress(original);
        }
      }),
  );

  it.effect("stops the second direct Google request when only the proxy URL changes", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const calls: string[] = [];
      const guard = makeClaudeEgressGuard((url, timeout) =>
        Effect.gen(function* () {
          calls.push(url);
          yield* Deferred.succeed(reached, undefined);
          yield* Deferred.await(finish);
          return yield* normal(url, timeout);
        }),
      );
      yield* guard.configure(initial);
      const pending = yield* Effect.forkChild(
        Effect.isFailure(guard.ensureService("antigravity", google, direct)),
      );
      yield* Deferred.await(reached);
      yield* guard.configure({ ...initial, networkEgressProxyUrl: proxy });
      yield* Deferred.succeed(finish, undefined);
      expect(yield* Fiber.join(pending)).toBe(true);
      expect(calls).toEqual([google]);
    }),
  );

  it.effect("keeps a guard-only disable effective while an echo is pending", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const guard = makeClaudeEgressGuard(normal, {
        interfaces: () => ({ en0: [address(sample)] }),
        fetch: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(finish);
            return echo("CN");
          }),
      });
      yield* guard.configure(initial);
      const pending = yield* Effect.forkChild(guard.ensureService("anthropic", target, direct));
      yield* Deferred.await(entered);
      yield* guard.configure({ ...initial, claudeEgressGuardEnabled: false });
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(pending);
      yield* guard.configure(initial);
      expect(yield* Effect.isFailure(guard.ensureService("anthropic", target, direct))).toBe(true);
    }),
  );
});

describe("IPv6 guard invalidation", () => {
  it.effect("avoids all probes when disabled and clears passes as addresses change", () =>
    Effect.gen(function* () {
      const { state, ipv6 } = fixture();
      const guard = makeClaudeEgressGuard(normal, ipv6);
      const send = guard.ensureService("anthropic", target, direct);
      yield* guard.configure({ ...settings, claudeEgressGuardEnabled: false });
      yield* send;
      expect(state.reads).toBe(0);
      yield* guard.configure(settings);
      state.addresses = [];
      yield* send;
      expect(state.requests).toBe(0);
      state.addresses = [sample];
      state.region = "DE";
      yield* Effect.all([send, send, send], { concurrency: "unbounded" });
      expect(state.requests).toBe(1);
      state.addresses = ["2408::b"];
      state.region = "CN";
      expect((yield* Effect.flip(send)).detail).toContain("检测到 IPv6 出口风险");
      state.addresses = [sample];
      state.region = "US";
      expect((yield* Effect.flip(send)).detail).toContain("不在允许的地区（DE）里");
      expect(state.requests).toBe(3);
    }),
  );
  it.effect.each(["address", "revision", "settings"] as const)(
    "runs both probes in parallel and discards a stale result after a change to %s",
    (change) =>
      Effect.gen(function* () {
        const { state, ipv6 } = fixture();
        state.region = "DE";
        const ordinary = yield* Deferred.make<void>();
        const extra = yield* Deferred.make<void>();
        const finish = yield* Deferred.make<void>();
        const guard = makeClaudeEgressGuard(
          (url, timeout) =>
            Deferred.succeed(ordinary, undefined).pipe(
              Effect.andThen(Deferred.await(extra)),
              Effect.andThen(normal(url, timeout)),
            ),
          {
            ...ipv6,
            fetch: (url) =>
              Deferred.succeed(extra, undefined).pipe(
                Effect.andThen(Deferred.await(finish)),
                Effect.andThen(ipv6.fetch(url)),
              ),
          },
        );
        yield* guard.configure(settings);
        const send = guard.ensureService("anthropic", target, direct);
        const pending = yield* Effect.forkChild(Effect.isFailure(send));
        yield* Deferred.await(extra);
        yield* Deferred.await(ordinary);
        if (change === "address") state.addresses = ["2600::b"];
        else if (change === "revision") guard.invalidate();
        else yield* guard.configure({ ...settings, claudeEgressAllowedRegions: "US" });
        yield* Deferred.succeed(finish, undefined);
        expect(yield* Fiber.join(pending)).toBe(true);
        yield* guard.configure(settings);
        yield* send;
        expect(state.requests).toBe(change === "settings" ? 3 : 2);
      }),
  );
});

describe("Clash Verge", () => {
  it.effect("keeps the macOS 127.0.0.1:7897 system proxy on manual without IPv6 probes", () =>
    Effect.gen(function* () {
      const selected = yield* Effect.promise(() =>
        selectEgress(
          system,
          {},
          async () => `<dictionary> {
        HTTPEnable : 1
        HTTPProxy : 127.0.0.1
        HTTPPort : 7897
        HTTPSEnable : 1
        HTTPSProxy : 127.0.0.1
        HTTPSPort : 7897
      }`,
        ),
      );
      const { route } = yield* Effect.promise(() => prepareRoute(selected, "manual"));
      expect(route).toMatchObject({ source: "manual", https: "http://127.0.0.1:7897" });
      const { state, ipv6 } = fixture();
      expect((yield* routes(route, ipv6)).map((r) => r.ipv6?.status)).toEqual([
        "proxied",
        "proxied",
        "proxied",
      ]);
      const guard = makeClaudeEgressGuard(normal, ipv6);
      yield* guard.configure(settings);
      yield* guard.ensureService("anthropic", target, route);
      yield* guard.ensureService("antigravity", google, route);
      expect(state.requests).toBe(0);
      expect(state.reads).toBe(0);
    }),
  );
  it.effect(
    "treats PROXY 127.0.0.1:7897; SOCKS5 127.0.0.1:7897; DIRECT as proxied and preserves guard verdicts",
    () =>
      Effect.gen(function* () {
        const route = pac('"PROXY 127.0.0.1:7897; SOCKS5 127.0.0.1:7897; DIRECT"');
        const { state, ipv6 } = fixture();
        const page = yield* routes(route, ipv6);
        expect(page.map((r) => r.ipv6?.status)).toEqual(["proxied", "proxied", "proxied"]);
        for (const inputs of [undefined, ipv6]) {
          const guard = makeClaudeEgressGuard(normal, inputs);
          yield* guard.configure(settings);
          yield* guard.ensureService("anthropic", target, route);
          yield* guard.ensureService("openai", "https://api.openai.com", route);
          // The ordinary Google guard already requires a confirmed matching echo.
          expect(
            (yield* Effect.flip(guard.ensureService("antigravity", google, route))).detail,
          ).toContain("Route unknown");
        }
        expect(state.requests).toBe(0);
        expect(state.reads).toBe(0);
      }),
  );
  it.effect.each(["ENOTFOUND", "ENODATA"] as const)(
    "allows TUN without AAAA on %s and keeps the ordinary guard active",
    (code) =>
      Effect.gen(function* () {
        const { ipv6 } = fixture();
        const noAAAA = {
          ...ipv6,
          fetch: () => Effect.fail("getaddrinfo " + code + " api.anthropic.com (198.18.0.42)"),
        };
        const page = yield* routes(direct, noAAAA);
        expect(page[0]?.ipv6).toMatchObject({ status: "unreachable" });
        const guard = makeClaudeEgressGuard(normal, noAAAA);
        yield* guard.configure(settings);
        yield* guard.ensureService("anthropic", target, direct);
        const denied = makeClaudeEgressGuard(() => Effect.succeed(echo("CN")), noAAAA);
        yield* denied.configure(settings);
        expect(
          (yield* Effect.flip(denied.ensureService("anthropic", target, direct))).detail,
        ).toContain("CN");
      }),
  );
  it.effect("rejects a fake-IP IPv4 lookup answer before dialing and reports unreachable", () =>
    Effect.gen(function* () {
      const { ipv6 } = fixture();
      const connect = ipv6Connect((_host, opts, done) => {
        expect(opts).toMatchObject({ family: 6, all: false });
        done(null, "198.18.0.42", 4);
      });
      const fetch = (url: string) =>
        Effect.callback<never, string>((resume) => {
          connect.lookup(new URL(url).hostname, {}, (error) => {
            if (!error) return resume(Effect.die("unexpected IPv4 connection"));
            resume(Effect.fail(error.code ?? "missing code"));
          });
        });
      expect(yield* probeIpv6(sample, fetch, anthropicTrace, "DE")).toEqual({
        status: "unreachable",
        error: "ENODATA",
      });
      const guard = makeClaudeEgressGuard(normal, { ...ipv6, fetch });
      yield* guard.configure(settings);
      yield* guard.ensureService("anthropic", target, direct);
      const literal = yield* probeIpv6(
        sample,
        () => Effect.die("unexpected literal IPv4 connection"),
        "https://8.8.8.8/cdn-cgi/trace",
        "DE",
      );
      expect(literal.status).toBe("unreachable");
    }),
  );
  it.effect("probes a TUN-only direct route and allows the compliant node region", () =>
    Effect.gen(function* () {
      const selected = yield* Effect.promise(() =>
        selectEgress(system, {}, async () => "<dictionary> {\n}"),
      );
      const { route } = yield* Effect.promise(() => prepareRoute(selected, "tun"));
      expect(route.source).toBe("direct");
      const { state, ipv6 } = fixture();
      state.region = "DE";
      const guard = makeClaudeEgressGuard(normal, ipv6);
      yield* guard.configure(settings);
      yield* guard.ensureService("anthropic", target, route);
      expect(state.requests).toBe(1);
    }),
  );
  it.effect("excludes the private utun fdfe:dcba:9876::1 address", () =>
    Effect.gen(function* () {
      const { state, ipv6 } = fixture();
      const tun = { utun4: [address("fdfe:dcba:9876::1")] };
      expect(ipv6Fingerprint(() => ({ ...tun, en0: [address(sample)] }))).toBe(sample);
      expect((yield* routes(direct, { ...ipv6, interfaces: () => tun }))[0]?.ipv6).toEqual({
        status: "none",
      });
      expect(state.requests).toBe(0);
    }),
  );
  it.effect("isolates TUN rules by host and probes distinct echoes in parallel", () =>
    Effect.gen(function* () {
      const { state, ipv6 } = fixture();
      const calls: string[] = [];
      const ready = yield* Deferred.make<void>();
      const fetch = (url: string) =>
        Effect.gen(function* () {
          calls.push(url);
          if (calls.length === 3) yield* Deferred.succeed(ready, undefined);
          yield* Deferred.await(ready);
          return echo(url === anthropicTrace ? "CN" : url === openaiTrace ? "DE" : "US");
        });
      const page = yield* routes(direct, { ...ipv6, fetch });
      expect(calls.toSorted()).toEqual([anthropicTrace, openaiTrace, googleTrace].toSorted());
      expect(page.map((r) => (r.ipv6?.status === "ok" ? r.ipv6.risk : null))).toEqual([
        "unsupported_region",
        "none",
        "not_in_allowed_regions",
      ]);
      expect(state.reads).toBe(1);
      const guard = makeClaudeEgressGuard(normal, { ...ipv6, fetch });
      yield* guard.configure(settings);
      expect(
        (yield* Effect.flip(guard.ensureService("anthropic", target, direct))).detail,
      ).toContain("CN");
      yield* guard.ensureService("openai", "https://api.openai.com", direct);
      expect(
        (yield* Effect.flip(guard.ensureService("antigravity", google, direct))).detail,
      ).toContain("US");
      expect(calls.slice(3)).toEqual([anthropicTrace, openaiTrace, googleTrace]);
    }),
  );
  it.effect("coalesces repeated echo URLs only within one check", () =>
    Effect.gen(function* () {
      const { state, ipv6 } = fixture();
      for (const count of [1, 2]) {
        const lookup = yield* makeIpv6Checks(ipv6, "DE");
        yield* Effect.all([lookup(openaiTrace), lookup(openaiTrace)], { concurrency: "unbounded" });
        expect(state.requests).toBe(count);
      }
    }),
  );
  it.effect("uses the Codex origin and checks PAC for the exact HTTP echo path", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const ordinary: string[] = [];
      const guard = makeClaudeEgressGuard(
        (url, timeout) => {
          ordinary.push(url);
          return normal(url, timeout);
        },
        {
          ...fixture().ipv6,
          fetch: (url) => {
            calls.push(url);
            return Effect.succeed(echo("DE"));
          },
        },
      );
      yield* guard.configure(settings);
      yield* guard.ensureService("openai", "https://chatgpt.com/backend-api", direct);
      yield* guard.ensureService(
        "openai",
        "https://custom.invalid:8443/v1/responses?model=test",
        direct,
      );
      expect(calls).toEqual([
        "https://chatgpt.com/cdn-cgi/trace",
        "https://custom.invalid:8443/cdn-cgi/trace",
      ]);
      expect(calls).toEqual(ordinary);
      const split = pac('url.includes("/cdn-cgi/trace") ? "PROXY upstream.invalid:80" : "DIRECT"');
      expect(
        yield* Effect.isFailure(
          guard.ensureService("openai", "http://custom.invalid/v1/responses", split),
        ),
      ).toBe(true);
      expect(calls).toHaveLength(2);
    }),
  );
  it.effect("skips Google when Cloudflare is proxied but keeps both same-host DIRECT probes", () =>
    Effect.gen(function* () {
      const route = pac('host === "www.cloudflare.com" ? "PROXY b:80" : "DIRECT"');
      const calls: string[] = [];
      const ipv6 = {
        ...fixture().ipv6,
        fetch: (url: string) => {
          calls.push(url);
          return Effect.succeed(echo("DE"));
        },
      };
      const page = yield* routes(route, ipv6);
      expect(page[2]?.ipv6).toMatchObject({ status: "unknown", stage: "route" });
      expect(calls.toSorted()).toEqual([anthropicTrace, openaiTrace].toSorted());
      const guard = makeClaudeEgressGuard(normal, ipv6);
      yield* guard.configure(settings);
      yield* guard.ensureService("anthropic", target, route);
      yield* guard.ensureService("openai", "https://api.openai.com", route);
      expect(yield* Effect.isFailure(guard.ensureService("antigravity", google, route))).toBe(true);
      expect(calls.slice(2)).toEqual([anthropicTrace, openaiTrace]);
    }),
  );
  it.effect("shows bilingual Clash Verge guidance for region blocks and invalid echoes", () =>
    Effect.gen(function* () {
      for (const reply of [echo("CN"), echo("US"), echo("")]) {
        const guard = makeClaudeEgressGuard(normal, {
          ...fixture().ipv6,
          fetch: () => Effect.succeed(reply),
        });
        yield* guard.configure(settings);
        const [zh, en] = (yield* Effect.flip(
          guard.ensureService("anthropic", target, direct),
        )).detail.split("\n");
        expect(zh).toMatch(/Clash Verge.*IPv6.*TUN.*系统代理.*跟随系统.*仅本地链接/u);
        expect(en).toMatch(/Clash Verge.*IPv6.*TUN.*system proxy.*Follow system.*Link-local only/u);
      }
    }),
  );
});
