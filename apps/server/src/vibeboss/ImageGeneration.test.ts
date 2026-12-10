// @effect-diagnostics nodeBuiltinImport:off
import * as NodeBuffer from "node:buffer";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import {
  ImageGeneratorConfig,
  ImageGeneratorId,
  type ImageGeneratorConnection,
  ProviderInstanceId,
  ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import { resolveDefaultImageGenerator } from "@t3tools/shared/imageGenerators";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/http";
import { expect, vi } from "vite-plus/test";

import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { SECRET_REDACTED, withoutRedirectedSecrets } from "../settingsSecrets.ts";
import * as ImageGeneration from "./ImageGeneration.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeConfig = Schema.decodeUnknownSync(ImageGeneratorConfig);

const imageId = ImageGeneratorId.make("test-image");
const fallbackId = ImageGeneratorId.make("test-compatible");
const textId = ProviderInstanceId.make("test-text");
const threadId = ThreadId.make("test-generated-image-thread");

const googleSource = {
  kind: "google",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "fake-google-key",
  enabled: true,
} as const;
const compatibleConfig = {
  kind: "openaiCompatible",
  baseUrl: "https://images.example.test/v1",
  apiKey: "fake-compatible-key",
  model: "synthetic-image",
  enabled: true,
} as const;
const initialSettings = {
  textGenerators: { [textId]: googleSource },
  imageGenerators: {
    [imageId]: { kind: "google", keyFrom: textId, model: "gemini-test-image", enabled: true },
    [fallbackId]: compatibleConfig,
  },
  defaultImageGenerator: imageId,
} satisfies Schema.Codec.Encoded<typeof ServerSettings>;

const testLayer = ImageGeneration.layer.pipe(
  Layer.provideMerge(ServerSettingsService.layerTest(initialSettings)),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "vibeboss-image-test-" })),
  Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(NodeServices.layer),
);

// A 1x1 PNG.
const testImage = () =>
  Effect.succeed(
    NodeBuffer.Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );

it.effect(
  "generates a thread-owned original and a small MCP preview with the current source key",
  () =>
    Effect.gen(function* () {
      const generation = yield* ImageGeneration.ImageGeneration;
      const settings = yield* ServerSettingsService.ServerSettingsService;
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const png = yield* testImage();
      yield* settings.updateSettings({
        textGenerators: { [textId]: { ...googleSource, apiKey: "fake-rotated-key" } },
      });
      const upstream = vi.fn<typeof fetch>(async (url, init) => {
        expect(new URL(String(url)).pathname).toBe(
          "/v1beta/models/gemini-test-image:generateContent",
        );
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("fake-rotated-key");
        expect(JSON.parse(String(init?.body))).toMatchObject({
          contents: [{ parts: [{ text: "A blue circle" }] }],
          generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "3:2" } },
        });
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  { text: "fixture" },
                  { inlineData: { mimeType: "image/png", data: png.toString("base64") } },
                ],
              },
            },
          ],
        });
      });
      const result = yield* generation
        .generate({ threadId, prompt: "A blue circle", aspectRatio: "3:2" })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(result.imageGeneration).toMatchObject({
        status: "succeeded",
        model: "gemini-test-image",
        width: 1,
        height: 1,
        prompt: "A blue circle",
      });
      expect(result.imageGeneration.attachment.id).toMatch(/^test-generated-image-thread-/);
      expect(
        resolveAttachmentPathById({
          attachmentsDir,
          attachmentId: result.imageGeneration.attachment.id,
        }),
      ).toBe(result.imageGeneration.savedPath);
      expect(
        NodeBuffer.Buffer.from(yield* fileSystem.readFile(result.imageGeneration.savedPath)),
      ).toEqual(png);
      expect(NodeBuffer.Buffer.from(result.preview ?? [])).toEqual(png);
      expect(result.previewMimeType).toBe("image/png");
      expect(upstream).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "tests an unsaved draft without editing settings or binding the preview to a thread",
  () =>
    Effect.gen(function* () {
      const generation = yield* ImageGeneration.ImageGeneration;
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const png = yield* testImage();
      const upstream = vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe("https://images.example.test/v1/images/generations");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fake-compatible-key");
        expect(JSON.parse(String(init?.body))).toMatchObject({ model: "synthetic-image", n: 1 });
        expect(JSON.parse(String(init?.body))).not.toHaveProperty("response_format");
        return Response.json({ data: [{ b64_json: png.toString("base64") }] });
      });
      const preview = yield* generation
        .test({
          id: ImageGeneratorId.make("unsaved"),
          config: compatibleConfig,
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(preview.attachment.id).toMatch(/^pending-/);
      expect(
        resolveAttachmentPathById({ attachmentsDir, attachmentId: preview.attachment.id }),
      ).not.toBeNull();
      expect(preview).not.toHaveProperty("savedPath");
      expect(preview).not.toHaveProperty("data");
    }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps a saved credential for its own draft endpoint and rejects redirection", () =>
  Effect.gen(function* () {
    const generation = yield* ImageGeneration.ImageGeneration;
    const upstream = vi.fn<typeof fetch>(async () =>
      Response.json({ data: [{ id: "fixture-model" }] }),
    );
    const draft = { ...compatibleConfig, apiKey: SECRET_REDACTED };
    const list = (config: ImageGeneratorConnection) =>
      generation
        .listModels({ id: fallbackId, config })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect((yield* list(draft)).models).toEqual([{ id: "fixture-model", name: "fixture-model" }]);
    expect(
      (yield* list({ ...draft, baseUrl: "https://other.example.test/v1" }).pipe(Effect.flip)).code,
    ).toBe("connection_unavailable");
    expect(upstream).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("lists OpenAI image models live, newest first and without dated snapshots", () =>
  Effect.gen(function* () {
    const generation = yield* ImageGeneration.ImageGeneration;
    const upstream = vi.fn<typeof fetch>(async () =>
      Response.json({
        data: [
          { id: "gpt-image-2", created: 1 },
          { id: "gpt-5.5", created: 3 },
          { id: "gpt-image-2.6-flare", created: 2 },
          { id: "gpt-image-2.5-flare-2026-09-08", created: 2 },
        ],
      }),
    );
    const config = {
      kind: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "fake-openai-key",
      model: "gpt-image-2",
      enabled: true,
    } as const;
    expect(
      (yield* generation
        .listModels({ id: fallbackId, config })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream))).models,
    ).toEqual([
      { id: "gpt-image-2.6-flare", name: "GPT Image 2.6 Flare" },
      { id: "gpt-image-2", name: "GPT Image 2" },
    ]);
    expect(String(upstream.mock.calls[0]?.[0])).toBe("https://api.openai.com/v1/models");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("lists Gemini image models across pages, including Nano Banana aliases", () =>
  Effect.gen(function* () {
    const generation = yield* ImageGeneration.ImageGeneration;
    const upstream = vi.fn<typeof fetch>(async (url) =>
      new URL(String(url)).searchParams.has("pageToken")
        ? Response.json({
            models: [{ name: "models/gemini-nano-banana-fixture", displayName: "Banana fixture" }],
          })
        : Response.json({
            models: [{ name: "models/gemini-test-text" }, { name: "models/gemini-test-image" }],
            nextPageToken: "next",
          }),
    );
    expect(
      (yield* generation
        .listModels({ id: imageId })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream))).models,
    ).toEqual([
      { id: "gemini-test-image", name: "gemini-test-image" },
      { id: "gemini-nano-banana-fixture", name: "Banana fixture" },
    ]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("reports insufficient balance without retrying or forwarding the provider body", () =>
  Effect.gen(function* () {
    const generation = yield* ImageGeneration.ImageGeneration;
    const upstream = vi.fn<typeof fetch>(async () =>
      Response.json({ error: { message: "upstream private fixture" } }, { status: 402 }),
    );
    const error = yield* generation
      .generate({ threadId, prompt: "Test" })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip);
    expect(error).toMatchObject({ code: "insufficient_balance", model: "gemini-test-image" });
    expect(String(error)).not.toContain("upstream private fixture");
    expect(upstream).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("reports Gemini's 400 invalid-key answer as a rejected credential", () =>
  Effect.gen(function* () {
    const generation = yield* ImageGeneration.ImageGeneration;
    const upstream = vi.fn<typeof fetch>(async () =>
      Response.json(
        { error: { code: 400, message: "API key not valid. Please pass a valid API key." } },
        { status: 400 },
      ),
    );
    const error = yield* generation
      .generate({ threadId, prompt: "Test" })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip);
    expect(error).toMatchObject({ code: "credential_rejected" });
  }).pipe(Effect.provide(testLayer)),
);

it("applies whole-entry settings patches and derives the same default from redacted settings", () => {
  const settings = decodeSettings(initialSettings);
  const redacted = ServerSettingsService.redactServerSettingsForClient(settings, {
    secretReferences: true,
  });
  expect(redacted.imageGenerators[fallbackId]?.apiKey).toBe(SECRET_REDACTED);
  expect(redacted.imageGenerators[imageId]).not.toHaveProperty("apiKey");
  expect(resolveDefaultImageGenerator(redacted)?.id).toBe(imageId);
  const next = applyServerSettingsPatch(redacted, {
    textGenerators: { [textId]: { ...googleSource, enabled: false } },
  });
  expect(resolveDefaultImageGenerator(next)?.id).toBe(fallbackId);
  expect(
    applyServerSettingsPatch(next, { imageGenerators: { [imageId]: null } }).defaultImageGenerator,
  ).toBeNull();
  const changed = applyServerSettingsPatch(settings, {
    imageGenerators: {
      [fallbackId]: {
        ...compatibleConfig,
        baseUrl: "https://other.example.test/v1",
        apiKey: SECRET_REDACTED,
      },
    },
  });
  expect(withoutRedirectedSecrets(settings, changed).imageGenerators[fallbackId]?.apiKey).toBe("");
  expect(() => decodeConfig({ ...compatibleConfig, keyFrom: textId })).toThrow();
});
