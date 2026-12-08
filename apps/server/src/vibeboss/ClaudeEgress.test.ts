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
  parseTrace,
} from "./ClaudeEgress.ts";

const trace = (loc: string, ip = "8.209.74.122") =>
  `fl=1\nh=claude.ai\nip=${ip}\nts=1\nvisit_scheme=https\ncolo=FRA\nloc=${loc}\ntls=TLSv1.3\n`;

const settings = (patch: Partial<ServerSettings> = {}): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  ...patch,
});

/** Answers api.anthropic.com's trace with the current `loc`, and counts the probes. */
const fakeClaude = (initial: string) => {
  const state = { loc: initial, probes: 0 };
  const fetcher: Fetcher = (url) =>
    Effect.sync(() => {
      state.probes += 1;
      return { status: 200, text: trace(state.loc) };
    }).pipe(
      Effect.filterOrFail(
        () => url.includes("api.anthropic.com"),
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
