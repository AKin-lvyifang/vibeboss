import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { TestClock } from "effect/testing";
import { describe } from "vite-plus/test";

import {
  type Fetcher,
  judgeClaudeEgress,
  makeClaudeEgressGuard,
  parseProxyCheck,
  parseTrace,
  runClaudeEgressCheck,
} from "./ClaudeEgress.ts";

const trace = (loc: string, ip = "8.209.74.122") =>
  `fl=1\nh=claude.ai\nip=${ip}\nts=1\nvisit_scheme=https\ncolo=FRA\nloc=${loc}\ntls=TLSv1.3\n`;

const settings = (patch: Partial<ServerSettings> = {}): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  ...patch,
});

/** Answers claude.ai's trace with the current `loc`, and counts the probes. */
const fakeClaude = (initial: string) => {
  const state = { loc: initial, probes: 0 };
  const fetcher: Fetcher = (url) =>
    Effect.sync(() => {
      state.probes += 1;
      return { status: 200, text: trace(state.loc) };
    }).pipe(
      Effect.filterOrFail(
        () => url.includes("claude.ai"),
        () => "unexpected url",
      ),
    );
  return { state, fetcher };
};

describe("parseTrace", () => {
  it("reads ip, loc and colo", () => {
    expect(parseTrace(trace("de"))).toEqual({ ip: "8.209.74.122", loc: "DE", colo: "FRA" });
  });

  it("needs an ip", () => {
    expect(parseTrace("loc=DE\ncolo=FRA")).toBeNull();
  });
});

describe("parseProxyCheck", () => {
  it("reads the vpn flag proxycheck returns for ?vpn=3", () => {
    expect(
      parseProxyCheck(
        {
          status: "ok",
          "8.209.74.122": { provider: "Alibaba", risk: 66, proxy: "no", vpn: "yes" },
        },
        "8.209.74.122",
      ),
    ).toEqual({ vpn: true, proxy: false, tor: false, risk: 66, type: null, provider: "Alibaba" });
  });
});

describe("judgeClaudeEgress", () => {
  const judge = (loc: string, allowedRegions = "") =>
    judgeClaudeEgress({
      enabled: true,
      allowedRegions,
      probe: { ok: true, trace: { ip: "1.2.3.4", loc, colo: "X" } },
    });

  it("blocks the regions Claude does not serve", () => {
    for (const loc of ["CN", "HK", "MO"]) expect(judge(loc).reason).toBe("unsupported_region");
    expect(judge("CN").message).toContain("1.2.3.4");
  });

  it("allows any other region while no list is set", () => {
    expect(judge("DE")).toMatchObject({ allowed: true, reason: "allowed", region: "DE" });
  });

  it("only allows the listed regions once a list is set", () => {
    expect(judge("DE", "US")).toMatchObject({ allowed: false, reason: "not_in_allowed_regions" });
    expect(judge("DE", "us, de").allowed).toBe(true);
    expect(judge("CN", "CN").reason).toBe("unsupported_region");
  });

  it("blocks when the egress cannot be read or has no region", () => {
    expect(
      judgeClaudeEgress({ enabled: true, allowedRegions: "", probe: { ok: false, error: "x" } }),
    ).toMatchObject({ allowed: false, reason: "unreachable" });
    expect(judge("").reason).toBe("unreachable");
  });

  it("allows everything when turned off", () => {
    expect(
      judgeClaudeEgress({ enabled: false, allowedRegions: "", probe: { ok: false, error: "x" } }),
    ).toMatchObject({ allowed: true, reason: "disabled" });
  });
});

describe("makeClaudeEgressGuard", () => {
  it.effect("fails with the reason when the egress is in China", () =>
    Effect.gen(function* () {
      const { fetcher } = fakeClaude("CN");
      const guard = makeClaudeEgressGuard(fetcher);
      yield* guard.configure(settings());
      const exit = yield* Effect.exit(guard.ensure);
      expect(Exit.isFailure(exit)).toBe(true);
      const error = Exit.isFailure(exit) ? exit.cause : undefined;
      expect(String(error)).toContain("CN");
    }),
  );

  it.effect("caches a pass for 60 seconds, then probes again", () =>
    Effect.gen(function* () {
      const { state, fetcher } = fakeClaude("DE");
      const guard = makeClaudeEgressGuard(fetcher);
      yield* guard.configure(settings());
      yield* guard.ensure;
      yield* guard.ensure;
      expect(state.probes).toBe(1);
      yield* TestClock.adjust("61 seconds");
      yield* guard.ensure;
      expect(state.probes).toBe(2);
    }),
  );

  it.effect("does not cache a block", () =>
    Effect.gen(function* () {
      const { state, fetcher } = fakeClaude("HK");
      const guard = makeClaudeEgressGuard(fetcher);
      yield* guard.configure(settings());
      yield* Effect.exit(guard.ensure);
      state.loc = "DE";
      yield* guard.ensure;
      expect(state.probes).toBe(2);
    }),
  );

  it.effect("drops a cached pass when egress or guard settings change", () =>
    Effect.gen(function* () {
      const { state, fetcher } = fakeClaude("DE");
      const guard = makeClaudeEgressGuard(fetcher);
      yield* guard.configure(settings());
      yield* guard.ensure;
      yield* guard.configure(settings({ networkEgressMode: "direct" }));
      yield* guard.ensure;
      expect(state.probes).toBe(2);
      // An unrelated setting keeps the pass.
      yield* guard.configure(settings({ networkEgressMode: "direct", tasteMemoryEnabled: true }));
      yield* guard.ensure;
      expect(state.probes).toBe(2);
      yield* guard.configure(
        settings({ networkEgressMode: "direct", claudeEgressAllowedRegions: "US" }),
      );
      expect(Exit.isFailure(yield* Effect.exit(guard.ensure))).toBe(true);
      guard.invalidate();
      expect(state.probes).toBe(3);
    }),
  );

  it.effect("never probes while turned off", () =>
    Effect.gen(function* () {
      const { state, fetcher } = fakeClaude("CN");
      const guard = makeClaudeEgressGuard(fetcher);
      yield* guard.configure(settings({ claudeEgressGuardEnabled: false }));
      yield* guard.ensure;
      yield* guard.ensure;
      expect(state.probes).toBe(0);
    }),
  );
});

describe("runClaudeEgressCheck", () => {
  it.effect("reports every item and keeps one failure to its own card", () =>
    Effect.gen(function* () {
      const fetcher: Fetcher = (url) => {
        if (url.startsWith("https://claude.ai/cdn-cgi/trace")) {
          return Effect.succeed({ status: 200, text: trace("DE") });
        }
        if (url.startsWith("https://www.cloudflare.com/")) {
          return Effect.succeed({ status: 200, text: trace("SG", "47.236.1.1") });
        }
        if (url.startsWith("http://ip-api.com/json/8.209.74.122")) {
          return Effect.succeed({
            status: 200,
            text: JSON.stringify({
              status: "success",
              country: "Germany",
              countryCode: "DE",
              regionName: "Hesse",
              city: "Frankfurt am Main",
              isp: "Alibaba.com LLC",
              as: "AS45102 Alibaba (US) Technology Co., Ltd.",
              mobile: false,
              proxy: false,
              hosting: true,
            }),
          });
        }
        if (url.startsWith("https://proxycheck.io/")) return Effect.fail("超时 timeout");
        if (url.includes(".edns.ip-api.com/") && !/^http:\/\/[0-9a-f]{32}\.edns/u.test(url)) {
          return Effect.succeed({ status: 404, text: "" });
        }
        if (url.includes(".edns.ip-api.com/")) {
          return Effect.succeed({
            status: 200,
            text: JSON.stringify({ dns: { ip: "180.153.91.53", geo: "China - China Telecom" } }),
          });
        }
        if (url === "https://api.anthropic.com/") return Effect.fail("ECONNRESET");
        return Effect.succeed({ status: 403, text: "" });
      };
      const result = yield* runClaudeEgressCheck(settings(), fetcher);
      expect(result.claude).toEqual({
        status: "ok",
        data: { ip: "8.209.74.122", loc: "DE", colo: "FRA" },
      });
      expect(result.cloudflare).toMatchObject({ status: "ok", data: { loc: "SG" } });
      expect(result.ipInfo).toMatchObject({
        status: "ok",
        data: { kind: "hosting", city: "Frankfurt am Main" },
      });
      expect(result.ipSecurity).toEqual({ status: "failed", error: "超时 timeout" });
      expect(result.dnsLeak).toMatchObject({ status: "ok", data: { inChina: true } });
      expect(result.availability.map((host) => [host.host, host.reachable, host.status])).toEqual([
        ["claude.ai", true, 403],
        ["anthropic.com", true, 403],
        ["api.anthropic.com", false, null],
      ]);
      expect(result.verdict).toMatchObject({ allowed: true, reason: "allowed" });
    }),
  );

  it.effect("fails the IP cards when claude.ai cannot be reached", () =>
    Effect.gen(function* () {
      const result = yield* runClaudeEgressCheck(settings(), () => Effect.fail("ENOTFOUND"));
      expect(result.claude).toEqual({ status: "failed", error: "ENOTFOUND" });
      expect(result.ipInfo.status).toBe("failed");
      expect(result.verdict.reason).toBe("unreachable");
    }),
  );
});
