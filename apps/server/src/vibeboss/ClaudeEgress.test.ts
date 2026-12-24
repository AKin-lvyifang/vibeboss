import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import { TestClock } from "effect/testing";
import { codexEgressTarget } from "./CodexRoute.ts";
import { prepareRoute } from "./NetworkEgress.ts";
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
  it.effect("allows three concurrent sends on the same PAC upstream with one region probe", () =>
    Effect.gen(function* () {
      const traceStarted = yield* Deferred.make<void>();
      const finishTrace = yield* Deferred.make<void>();
      const confirming = Promise.withResolvers<void>();
      const finishRead = Promise.withResolvers<void>();
      let reads = 0;
      let traces = 0;
      const guard = makeClaudeEgressGuard((url) =>
        Effect.gen(function* () {
          if (url.includes("googleapis.com")) return { status: 404, text: "" };
          traces++;
          yield* Deferred.succeed(traceStarted, undefined);
          yield* Deferred.await(finishTrace);
          return { status: 200, text: trace("DE") };
        }),
      );
      yield* guard.configure(
        settings({ claudeEgressGuardEnabled: true, claudeEgressAllowedRegions: "DE" }),
      );
      const local = "http://localhost:8118";
      const send = guard.ensureService("antigravity", "https://cloudcode-pa.googleapis.com", {
        version: "local",
        source: "custom",
        http: local,
        https: local,
        sameRoute: () => false,
        readAntigravityEchoProxy: async () => {
          if (++reads === 2) {
            confirming.resolve();
            await finishRead.promise;
          }
          return "http://first.invalid:80";
        },
      });
      const first = yield* Effect.forkChild(send);
      yield* Deferred.await(traceStarted);
      const second = yield* Effect.forkChild(send, { startImmediately: true });
      yield* Deferred.succeed(finishTrace, undefined);
      yield* Effect.promise(() => confirming.promise);
      const third = yield* Effect.forkChild(send, { startImmediately: true });
      finishRead.resolve();
      for (const fiber of [first, second, third]) yield* Fiber.join(fiber);
      expect(traces).toBe(1);
      expect(reads).toBe(4);
    }),
  );

  it.effect.each(["http://hk.invalid:80", undefined])(
    "discards a lone region probe when its confirmation reads %s",
    (after) =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const finish = yield* Deferred.make<void>();
        const first = "http://de.invalid:80";
        let upstream: string | undefined = first;
        let traces = 0;
        const guard = makeClaudeEgressGuard((url, _timeout, via) =>
          Effect.gen(function* () {
            if (url.includes("googleapis.com")) return { status: 404, text: "" };
            expect(via).toBe(first);
            traces++;
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(finish);
            return { status: 200, text: trace("DE") };
          }),
        );
        yield* guard.configure(
          settings({ claudeEgressGuardEnabled: true, claudeEgressAllowedRegions: "DE" }),
        );
        const local = "http://localhost:8118";
        const send = guard.ensureService("antigravity", "https://cloudcode-pa.googleapis.com", {
          version: "local",
          source: "custom",
          http: local,
          https: local,
          sameRoute: () => false,
          readAntigravityEchoProxy: async () => upstream,
        });
        const pending = yield* Effect.forkChild(Effect.flip(send));
        yield* Deferred.await(started);
        upstream = after;
        yield* Deferred.succeed(finish, undefined);
        expect((yield* Fiber.join(pending)).detail).toContain("探测期间无法确认出口");
        upstream = first;
        yield* send;
        expect(traces).toBe(2);
      }),
  );
  it.effect(
    "serializes a delayed PAC read before a queued check can observe the newer upstream",
    () =>
      Effect.gen(function* () {
        const started = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<string>();
        const first = "http://first.invalid:80";
        const second = "http://second.invalid:80";
        let reads = 0;
        const local = "http://localhost:8118";
        const guard = makeClaudeEgressGuard((url, _timeout, via) =>
          Effect.succeed(
            url.includes("googleapis.com")
              ? { status: 404, text: "" }
              : { status: 200, text: trace(via === first ? "DE" : "HK") },
          ),
        );
        yield* guard.configure(
          settings({ claudeEgressGuardEnabled: true, claudeEgressAllowedRegions: "DE" }),
        );
        const probe = Effect.isFailure(
          guard.ensureService("antigravity", "https://cloudcode-pa.googleapis.com", {
            version: "local",
            source: "custom",
            http: local,
            https: local,
            sameRoute: () => false,
            readAntigravityEchoProxy: async () => {
              if (++reads !== 1) return second;
              started.resolve();
              return finish.promise;
            },
          }),
        );
        const older = yield* Effect.forkChild(probe);
        yield* Effect.promise(() => started.promise);
        const newer = yield* Effect.forkChild(probe, { startImmediately: true });
        expect(reads).toBe(1);
        finish.resolve(first);
        expect(yield* Fiber.join(older)).toBe(true);
        expect(yield* Fiber.join(newer)).toBe(true);
      }),
  );
  it.effect("judges the actual Codex origin and blocks opaque Google routes before probing", () =>
    Effect.gen(function* () {
      const visited: string[] = [];
      const guard = makeClaudeEgressGuard((url) => {
        visited.push(url);
        return Effect.succeed({
          status: 200,
          text: trace(url.includes("custom.invalid") ? "CN" : "DE"),
        });
      });
      yield* guard.configure(
        settings({ claudeEgressGuardEnabled: true, claudeEgressAllowedRegions: "DE" }),
      );
      for (const proxy of [
        "http://127.0.0.2:8118",
        "http://[::ffff:127.0.0.2]:8118",
        "http://localhost.:8118",
      ]) {
        const { route } = yield* Effect.promise(() =>
          prepareRoute({ source: "custom", http: proxy, https: proxy, pac: null }, proxy),
        );
        expect(
          yield* Effect.isFailure(
            guard.ensureService("antigravity", "https://cloudcode-pa.googleapis.com", route),
          ),
        ).toBe(true);
        expect(
          yield* Effect.isFailure(guard.ensureService("openai", "https://custom.invalid", route)),
        ).toBe(true);
      }
      const unread = yield* Effect.flip(
        guard.ensureService("openai", "", undefined, "config/read timed out"),
      );
      expect(unread.message).toContain("config/read timed out");
      yield* guard.ensureService("openai", "https://permitted.invalid");
      expect(visited).toEqual([
        ...Array(3).fill("https://custom.invalid/cdn-cgi/trace"),
        "https://permitted.invalid/cdn-cgi/trace",
      ]);
    }),
  );
  it.effect("returns a fixed-route cache hit while a miss for the same provider is probing", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      let probes = 0;
      const guard = makeClaudeEgressGuard((url) =>
        Effect.gen(function* () {
          probes++;
          if (url.startsWith("https://pending.invalid/")) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(finish);
          }
          return { status: 200, text: trace("DE") };
        }),
      );
      yield* guard.configure(settings({ claudeEgressGuardEnabled: true }));
      const cached = guard.ensureService("openai", "https://cached.invalid");
      yield* cached;
      const pending = yield* Effect.forkChild(
        guard.ensureService("openai", "https://pending.invalid"),
      );
      yield* Deferred.await(started);
      yield* cached;
      expect(probes).toBe(2);
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(pending);
    }),
  );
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

describe("provider egress guard", () => {
  it.effect(
    "compares the full HTTP model and echo URLs through PAC for each custom Codex route",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const pac = `function FindProxyForURL(url) {
        return /cdn-cgi|allowed.*api-version=1/.test(url) ? "PROXY echo.invalid:80" : "PROXY model.invalid:80";
      }`;
          const { route } = yield* Effect.acquireRelease(
            Effect.promise(() =>
              prepareRoute({ source: "pac", http: null, https: null, pac }, "path-test"),
            ),
            (prepared) => Effect.sync(() => prepared.release?.()),
          );
          const calls: string[] = [];
          const guard = makeClaudeEgressGuard((url) => {
            calls.push(url);
            return Effect.succeed({ status: 200, text: trace("DE") });
          });
          yield* guard.configure(
            settings({ claudeEgressGuardEnabled: true, claudeEgressAllowedRegions: "DE" }),
          );
          const target = (base: string) =>
            codexEgressTarget(
              {
                model_provider: "custom",
                model_providers: {
                  custom: { base_url: base, query_params: { "api-version": "1" } },
                },
              },
              undefined,
              true,
            );
          const host = "http://custom-codex.invalid";
          const allowed = target(host + "/allowed/v1/");
          const denied = target(host + "/denied/v1");
          expect(
            codexEgressTarget({ openai_base_url: host + "/v1" }, host + "/other", true),
          ).toBeUndefined();
          expect(
            codexEgressTarget(
              {
                model_provider: "custom",
                model_providers: {
                  custom: { base_url: host, query_params: { first: "1", second: "2" } },
                },
              },
              undefined,
              true,
            ),
          ).toBeUndefined();
          expect(allowed).toBe(host + "/allowed/v1/responses?api-version=1");
          expect(denied).toBe(host + "/denied/v1/responses?api-version=1");
          yield* guard.ensureService("openai", allowed!, route);
          expect(yield* Effect.isFailure(guard.ensureService("openai", denied!, route))).toBe(true);
          expect(yield* Effect.isFailure(guard.ensureService("openai", host, route))).toBe(true);
          const secure = target("https://custom-codex.invalid/denied/v1");
          expect(secure).toBe("https://custom-codex.invalid");
          yield* guard.ensureService("openai", secure!, route);
          expect(calls).toEqual([host + "/cdn-cgi/trace", secure + "/cdn-cgi/trace"]);
        }),
      ),
  );

  it.effect(
    "applies the same regional rules to all three providers and rejects a gateway error from Google",
    () =>
      Effect.gen(function* () {
        let region = "CN";
        let googleStatus = 404;
        const guard = makeClaudeEgressGuard((url) =>
          Effect.succeed({
            status: url.includes("googleapis.com") ? googleStatus : 200,
            text: trace(region),
          }),
        );
        const route = {
          source: "manual" as const,
          version: "test",
          http: "http://localhost:8118",
          https: "http://localhost:8118",
          sameRoute: () => true,
        };
        const targets = [
          ["anthropic", "https://api.anthropic.com"],
          ["openai", "https://api.openai.com"],
          ["antigravity", "https://cloudcode-pa.googleapis.com"],
        ] as const;
        yield* guard.configure(settings({ claudeEgressAllowedRegions: "DE" }));
        for (region of ["CN", "HK", "MO", "US"]) {
          for (const [service, target] of targets) {
            expect(
              Exit.isFailure(yield* Effect.exit(guard.ensureService(service, target, route))),
            ).toBe(true);
          }
        }
        region = "DE";
        googleStatus = 502;
        expect(
          Exit.isFailure(
            yield* Effect.exit(guard.ensureService("antigravity", targets[2][1], route)),
          ),
        ).toBe(true);
        yield* guard.configure(settings({ claudeEgressGuardEnabled: false }));
        for (const [service, target] of targets) yield* guard.ensureService(service, target, route);
      }),
  );
  it.effect("isolates passes by provider and route and requires a matching Google echo", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const guard = makeClaudeEgressGuard((url) => {
        calls.push(url);
        return Effect.succeed({
          status: 200,
          text: trace(url.includes("chatgpt.com") ? "HK" : "DE"),
        });
      });
      const route = {
        source: "manual" as const,
        version: "a",
        http: "http://localhost:8118",
        https: "http://localhost:8118",
        sameRoute: () => true,
      };
      yield* guard.configure(settings());
      yield* guard.ensureService("anthropic", "https://api.anthropic.com", route);
      expect(
        Exit.isFailure(
          yield* Effect.exit(guard.ensureService("openai", "https://chatgpt.com", route)),
        ),
      ).toBe(true);
      yield* guard.ensureService("antigravity", "https://cloudcode-pa.googleapis.com", route);
      expect(calls.slice(-2)).toEqual([
        "https://cloudcode-pa.googleapis.com",
        "https://www.cloudflare.com/cdn-cgi/trace",
      ]);
      expect(
        Exit.isFailure(
          yield* Effect.exit(
            guard.ensureService("antigravity", "https://cloudcode-pa.googleapis.com", {
              ...route,
              version: "b",
              sameRoute: () => false,
            }),
          ),
        ),
      ).toBe(true);
      yield* guard.configure(
        settings({ claudeEgressGuardEnabled: false, claudeEgressAllowedRegions: "US" }),
      );
      yield* guard.ensureService("openai", "https://custom.test", route);
      expect(calls).toHaveLength(4);
    }),
  );
});
