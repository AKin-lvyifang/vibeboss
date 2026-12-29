import { expect, it } from "@effect/vitest";
import type * as CodexClient from "effect-codex-app-server/client";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { describe } from "vite-plus/test";

import { readCodexTarget } from "./CodexEgress.ts";
import { codexEnvironmentBaseUrl } from "./CodexRoute.ts";

type Client = Pick<CodexClient.CodexAppServerClient["Service"], "raw">;

/** Answers each method with exactly what the app-server would send, optionally late. */
const fakeClient = (answers: Record<string, unknown>, seconds = 0) =>
  ({
    raw: {
      request: (method: string) => {
        const answer = Effect.succeed(answers[method]);
        return seconds === 0 ? answer : answer.pipe(Effect.delay(`${seconds} seconds`));
      },
    },
  }) as unknown as Client;

const chatgpt = { account: { type: "chatgpt", email: null, planType: "plus" } };

describe("readCodexTarget", () => {
  it.effect("reads the address when unrelated config values are unknown to this build", () =>
    Effect.gen(function* () {
      const client = fakeClient({
        "config/read": { config: { sandbox_mode: "a-newer-mode" }, origins: {} },
        "account/read": chatgpt,
      });
      expect(yield* readCodexTarget(client, null, undefined, false)).toEqual({
        url: "https://chatgpt.com",
      });
    }),
  );

  it("ignores OPENAI_BASE_URL only for a Codex known not to read it", () => {
    const environment = { OPENAI_BASE_URL: "https://other.invalid" };
    const seen = (userAgent: string | null) => codexEnvironmentBaseUrl(environment, userAgent);
    expect(
      seen("VibeBoss/0.179.0 (Windows 11; x86_64) unknown (VibeBoss; 0.1.107)"),
    ).toBeUndefined();
    expect(seen("VibeBoss/0.119.0")).toBeUndefined();
    for (const userAgent of ["VibeBoss/0.118.0", "VibeBoss/0.119.0-alpha.1", "VibeBoss/dev", null])
      expect(seen(userAgent)).toBe("https://other.invalid");
  });

  it.effect("waits for a slow app-server", () =>
    Effect.gen(function* () {
      const slow = fakeClient({ "config/read": { config: {} }, "account/read": chatgpt }, 6);
      const reading = yield* Effect.forkChild(readCodexTarget(slow, null, undefined, false));
      yield* TestClock.adjust("12 seconds");
      expect(yield* Fiber.join(reading)).toEqual({ url: "https://chatgpt.com" });
    }),
  );

  it.effect("names the step that failed instead of guessing an address", () =>
    Effect.gen(function* () {
      const read = (answers: Record<string, unknown>, environmentBaseUrl?: string) =>
        readCodexTarget(fakeClient(answers), null, environmentBaseUrl, false);
      const config = { "config/read": { config: {} } };
      expect(yield* read({})).toEqual({ unknown: expect.stringContaining("config/read failed") });
      expect(yield* read(config)).toEqual({
        unknown: expect.stringContaining("account/read failed"),
      });
      expect(yield* read({ ...config, "account/read": { account: null } })).toEqual({
        unknown: expect.stringContaining("not signed in"),
      });
      expect(yield* read({ ...config, "account/read": { account: { type: "gcp" } } })).toEqual({
        unknown: expect.stringContaining("account type gcp"),
      });
      expect(yield* read(config, "https://other.invalid")).toEqual({
        unknown: expect.stringContaining("OPENAI_BASE_URL"),
      });
      const hung = { raw: { request: () => Effect.never } } as unknown as Client;
      const reading = yield* Effect.forkChild(readCodexTarget(hung, null, undefined, false));
      yield* TestClock.adjust("15 seconds");
      expect(yield* Fiber.join(reading)).toEqual({
        unknown: expect.stringContaining("config/read timed out"),
      });
    }),
  );
});
