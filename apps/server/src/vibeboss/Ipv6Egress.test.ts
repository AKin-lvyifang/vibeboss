import { describe, it, expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeEgressCheckResult } from "@t3tools/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { PinnedEgress, type EgressRoute } from "@t3tools/shared/VibeBossEgress";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { check, makeClaudeEgressGuard } from "./ClaudeEgress.ts";
import { checkRoutes, type Fetcher } from "./EgressRoute.ts";
import { ipv6Fingerprint, probeIpv6, type Ipv6Inputs } from "./Ipv6Egress.ts";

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
    fetch: Effect.sync(() => {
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
    proxy: route.https ? { address: "127.0.0.1:8118", local: true } : null,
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
  it.effect("shares one echo across eligible services and omits the proxy route", () =>
    Effect.gen(function* () {
      const { state, ipv6 } = fixture();
      const page = yield* routes(
        pac('host === "api.openai.com" ? "PROXY upstream.invalid:80" : "DIRECT"'),
        ipv6,
      );
      expect(page.map((r) => r.ipv6?.status)).toEqual(["ok", "proxied", "ok"]);
      expect(state.requests).toBe(1);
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
    ['host === "www.cloudflare.com" ? "PROXY b:80" : "DIRECT"', "unknown"],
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
        const guard = makeClaudeEgressGuard(normal, { ...ipv6, fetch: Effect.fail(code) });
        yield* guard.configure(settings);
        yield* guard.ensureService("anthropic", target, direct);
      }
      const pending = yield* Effect.forkChild(probeIpv6(sample, Effect.never, ""));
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
          fetch: Effect.suspend(() => (++attempts === 1 ? failure : Effect.succeed(echo("DE")))),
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
        const data = yield* probeIpv6(sample, Effect.succeed(echo(region, "192.0.2.42")), "DE");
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
      expect(state.requests).toBe(2);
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
            fetch: Deferred.succeed(extra, undefined).pipe(
              Effect.andThen(Deferred.await(finish)),
              Effect.andThen(ipv6.fetch),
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
