import { expect, it } from "@effect/vitest";
import type * as CodexClient from "effect-codex-app-server/client";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { describe } from "vite-plus/test";

import { readCodexTarget } from "./CodexEgress.ts";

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
