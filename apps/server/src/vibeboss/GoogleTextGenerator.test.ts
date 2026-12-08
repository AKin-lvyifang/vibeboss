import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import { expect, vi } from "vite-plus/test";

import {
  TEXT_GENERATOR_DRIVERS,
  type TextGeneratorConnection,
} from "../textGeneration/textGeneratorDrivers.ts";
import { GOOGLE_AGENT_PLATFORM_MODELS, isGoogleTextModel } from "./GoogleTextGenerator.ts";

const google = TEXT_GENERATOR_DRIVERS.google;
const connection = (baseUrl: string): TextGeneratorConnection => ({
  baseUrl,
  apiKey: "secret",
  label: "Google",
});
const answer = (text: string) => ({
  candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }],
});
const run = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>, upstream: typeof fetch) =>
  effect.pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, upstream),
  );

it.effect.each([
  {
    access: "Gemini API",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent",
  },
  {
    access: "Agent Platform express key",
    baseUrl: "https://aiplatform.googleapis.com/v1",
    url: "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-x:generateContent",
  },
  {
    access: "Agent Platform project in a region",
    baseUrl: "https://us-central1-aiplatform.googleapis.com/v1/projects/p-1/locations/us-central1",
    url: "https://us-central1-aiplatform.googleapis.com/v1/projects/p-1/locations/us-central1/publishers/google/models/gemini-x:generateContent",
  },
] as const)("$access generates text with the key in x-goog-api-key", (api) =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(api.url);
      const headers = new Headers(init?.headers);
      expect(headers.get("x-goog-api-key")).toBe("secret");
      expect(headers.get("authorization")).toBeNull();
      expect(JSON.parse(String(init?.body))).toEqual({
        contents: [{ role: "user", parts: [{ text: "Name this thread." }] }],
      });
      // Thinking parts are not the answer.
      return Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ text: "hmm", thought: true }, { text: "Fix login" }] },
          },
        ],
      });
    });
    // A "models/" prefix from the Gemini API's list still lands on the right path.
    const text = yield* run(
      google.generate(connection(api.baseUrl), "models/gemini-x", "Name this thread."),
      upstream,
    );
    expect(text).toBe("Fix login");
  }),
);

it.effect("reports output limits, blocked prompts and API errors", () =>
  Effect.gen(function* () {
    const replies = [
      Response.json({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [] } }] }),
      Response.json({ promptFeedback: { blockReason: "SAFETY" } }),
      Response.json(
        { error: { code: 402, message: "Your prepayment credits are depleted." } },
        { status: 402 },
      ),
    ];
    const upstream = vi.fn<typeof fetch>(async () => replies.shift()!);
    const generate = () =>
      Effect.flip(
        run(
          google.generate(
            connection("https://generativelanguage.googleapis.com/v1beta"),
            "gemini-x",
            "hi",
          ),
          upstream,
        ),
      );
    expect((yield* generate()).detail).toBe("Google reached its output limit.");
    expect((yield* generate()).detail).toBe("Google returned no text (SAFETY).");
    expect((yield* generate()).detail).toContain("Your prepayment credits are depleted.");
  }),
);

it.effect("lists Gemini API models that can generate text, across pages", () =>
  Effect.gen(function* () {
    const seen: Array<string> = [];
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      seen.push(String(url));
      expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("secret");
      return new URL(String(url)).searchParams.get("pageToken")
        ? Response.json({
            models: [
              {
                name: "models/gemini-b",
                displayName: "Gemini B",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          })
        : Response.json({
            models: [
              {
                name: "models/gemini-a",
                supportedGenerationMethods: ["generateContent", "countTokens"],
              },
              { name: "models/embedding-1", supportedGenerationMethods: ["embedContent"] },
            ],
            nextPageToken: "next",
          });
    });
    const models = yield* run(
      google.listModels(connection("https://generativelanguage.googleapis.com/v1beta")),
      upstream,
    );
    expect(models).toEqual([
      { id: "gemini-a", name: "gemini-a" },
      { id: "gemini-b", name: "Gemini B" },
    ]);
    expect(seen).toEqual([
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=next",
    ]);
  }),
);

it.effect("checks an Agent Platform key with one prompt, since it cannot list models", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (url) => {
      expect(String(url)).toBe(
        `https://aiplatform.googleapis.com/v1/projects/p-1/locations/global/publishers/google/models/${GOOGLE_AGENT_PLATFORM_MODELS[0]!.id}:generateContent`,
      );
      return Response.json(answer("OK"));
    });
    const models = yield* run(
      google.listModels(
        connection("https://aiplatform.googleapis.com/v1/projects/p-1/locations/global"),
      ),
      upstream,
    );
    expect(models).toBe(GOOGLE_AGENT_PLATFORM_MODELS);
    expect(upstream).toHaveBeenCalledTimes(1);

    upstream.mockResolvedValueOnce(
      Response.json(
        { error: { message: "Permission 'aiplatform.endpoints.predict' denied" } },
        { status: 403 },
      ),
    );
    const failure = yield* Effect.flip(
      run(google.listModels(connection("https://aiplatform.googleapis.com/v1")), upstream),
    );
    expect(failure.detail).toMatch(/rejected the API key: Permission/);
  }),
);

it("keeps only models that answer with text", () => {
  for (const id of ["gemini-4-carbon", "gemini-3.5-flash-lite", "gemma-4-27b-it"]) {
    expect(isGoogleTextModel(id)).toBe(true);
  }
  for (const id of [
    "gemini-3.5-flash-preview-tts",
    "gemini-3.5-flash-image",
    "gemini-3.5-flash-native-audio-preview",
    "gemini-embedding-001",
    "imagen-4.0-generate-001",
  ]) {
    expect(isGoogleTextModel(id)).toBe(false);
  }
});
