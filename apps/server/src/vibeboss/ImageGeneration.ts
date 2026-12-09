// @effect-diagnostics nodeBuiltinImport:off
import * as NodeModule from "node:module";
import {
  ChatAttachmentId,
  ImageGenerationError,
  type ImageGenerationAspectRatio,
  type ImageGenerationSuccess,
  type ImageGeneratorConfig,
  type ImageGeneratorConnection,
  type ImageGeneratorId,
  type ListImageGeneratorModelsInput,
  type ListImageGeneratorModelsResult,
  type ServerSettings,
  type ThreadId,
  type TestImageGeneratorInput,
  type TestImageGeneratorResult,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import {
  resolveDefaultImageGenerator,
  resolveImageGeneratorConnection,
} from "@t3tools/shared/imageGenerators";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpClient } from "effect/http";
import {
  createAttachmentId,
  createPendingAttachmentId,
  resolveAttachmentPath,
  sweepStalePendingAttachments,
} from "../attachmentStore.ts";
import { ServerConfig } from "../config.ts";
import { inferImageExtension } from "../imageMime.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import {
  type GeneratedImage,
  generateProviderImage,
  listProviderImageModels,
} from "./ImageGeneratorProviders.ts";

const TEST_PROMPT = "A single blue circle centered on a white background.";
const MAX_INLINE_PREVIEW_BYTES = 160 * 1024;
const PREVIEW_SWEEP_INTERVAL_MS = 15 * 60 * 1000;

export interface GenerateImageInput {
  readonly threadId: ThreadId;
  readonly prompt: string;
  readonly aspectRatio?: ImageGenerationAspectRatio;
}

export class ImageGeneration extends Context.Service<
  ImageGeneration,
  {
    readonly listModels: (
      input: ListImageGeneratorModelsInput,
    ) => Effect.Effect<ListImageGeneratorModelsResult, ImageGenerationError>;
    readonly test: (
      input: TestImageGeneratorInput,
    ) => Effect.Effect<TestImageGeneratorResult, ImageGenerationError>;
    readonly generate: (input: GenerateImageInput) => Effect.Effect<
      {
        readonly imageGeneration: ImageGenerationSuccess;
        readonly preview?: Uint8Array;
      },
      ImageGenerationError
    >;
  }
>()("t3/vibeboss/ImageGeneration") {}

const failure = (code: ImageGenerationError["code"]) => new ImageGenerationError({ code });

function withTimeout<A, R>(
  effect: Effect.Effect<A, ImageGenerationError, R>,
  duration: "25 seconds" | "2 minutes",
) {
  return effect.pipe(
    Effect.timeoutOrElse({
      duration,
      orElse: () => Effect.fail(failure("timed_out")),
    }),
  );
}

function keepDraftCredential<T extends ImageGeneratorConnection>(
  draft: T,
  saved: ImageGeneratorConfig | undefined,
): T {
  if (draft.keyFrom !== undefined || draft.apiKey !== SECRET_REDACTED) return draft;
  const apiKey =
    saved?.keyFrom === undefined && saved?.kind === draft.kind && saved.baseUrl === draft.baseUrl
      ? saved.apiKey
      : "";
  return { ...draft, apiKey };
}

function readSaved(settings: Pick<ServerSettings, "imageGenerators">, id: ImageGeneratorId) {
  return Object.hasOwn(settings.imageGenerators, id) ? settings.imageGenerators[id] : undefined;
}

// The single-executable server resolves file-backed native packages through require.
const requireSharp = NodeModule.createRequire(import.meta.url);

const makePreview = (image: GeneratedImage) =>
  Effect.tryPromise({
    try: async () => {
      const sharp = requireSharp("sharp") as typeof import("sharp").default;
      const preview = await sharp(image.bytes, { limitInputPixels: 64 * 1024 * 1024 })
        .autoOrient()
        .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 72 })
        .toBuffer();
      return preview.byteLength <= MAX_INLINE_PREVIEW_BYTES ? preview : undefined;
    },
    catch: () => failure("storage_failed"),
  }).pipe(Effect.orElseSucceed(() => undefined));

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig;
  let lastPreviewSweepAt: number | undefined;

  const readSettings = Effect.suspend(() => {
    if (settingsService.managedPolicy?.limits?.providers?.allowedDrivers !== undefined) {
      return Effect.fail(failure("connection_unavailable"));
    }
    return settingsService.getSettings.pipe(
      Effect.mapError(() => failure("connection_unavailable")),
    );
  });
  const connect = Effect.fn("ImageGeneration.connect")(function* (
    settings: Pick<ServerSettings, "textGenerators">,
    connection: ImageGeneratorConnection,
  ) {
    const resolved = resolveImageGeneratorConnection(settings, connection);
    if (resolved.status !== "ready" || resolved.apiKey === SECRET_REDACTED) {
      return yield* failure("connection_unavailable");
    }
    const apiKey = yield* requireSettingsSecret(secrets, resolved.apiKey).pipe(
      Effect.mapError(() => failure("connection_unavailable")),
    );
    if (!apiKey) return yield* failure("connection_unavailable");
    return { baseUrl: resolved.baseUrl, kind: connection.kind, apiKey };
  });

  const listModels = Effect.fn("ImageGeneration.listModels")(function* (
    input: ListImageGeneratorModelsInput,
  ) {
    const settings = yield* readSettings;
    const saved = readSaved(settings, input.id);
    const config = input.config ? keepDraftCredential(input.config, saved) : saved;
    if (config === undefined) return yield* failure("connection_unavailable");
    const connection = yield* connect(settings, config);
    return yield* withTimeout(listProviderImageModels(connection), "25 seconds").pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
  });

  const save = Effect.fn("ImageGeneration.save")(function* (
    image: GeneratedImage,
    threadId: ThreadId | undefined,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (
      threadId === undefined &&
      (lastPreviewSweepAt === undefined || now - lastPreviewSweepAt >= PREVIEW_SWEEP_INTERVAL_MS)
    ) {
      lastPreviewSweepAt = now;
      sweepStalePendingAttachments({ attachmentsDir, nowMs: now });
    }
    const id = threadId === undefined ? createPendingAttachmentId() : createAttachmentId(threadId);
    if (id === null) return yield* failure("storage_failed");
    const name = `image-${DateTime.formatIso(DateTime.makeUnsafe(now)).replaceAll(":", "-")}-${id.slice(-8)}${inferImageExtension({ mimeType: image.mimeType, fileName: "" })}`;
    const attachment = {
      type: "image" as const,
      id: ChatAttachmentId.make(id),
      name,
      mimeType: image.mimeType,
      sizeBytes: image.bytes.byteLength,
    };
    const savedPath = resolveAttachmentPath({ attachment, attachmentsDir });
    if (!savedPath) return yield* failure("storage_failed");
    const temporary = `${savedPath}.part`;
    yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true }).pipe(
      Effect.andThen(fileSystem.writeFile(temporary, image.bytes, { mode: 0o600 })),
      Effect.andThen(fileSystem.rename(temporary, savedPath)),
      Effect.onError(() => fileSystem.remove(temporary, { force: true }).pipe(Effect.ignore)),
      Effect.mapError(() => failure("storage_failed")),
    );
    return { attachment, savedPath };
  });

  const request = Effect.fn("ImageGeneration.request")(function* (
    config: ImageGeneratorConfig,
    settings: Pick<ServerSettings, "textGenerators">,
    input: { readonly prompt: string; readonly aspectRatio?: ImageGenerationAspectRatio },
  ) {
    const connection = yield* connect(settings, config);
    return yield* withTimeout(
      generateProviderImage(connection, { model: config.model, ...input }),
      "2 minutes",
    ).pipe(Effect.provideService(HttpClient.HttpClient, http));
  });

  const test = Effect.fn("ImageGeneration.test")(function* (input: TestImageGeneratorInput) {
    const startedAt = yield* Clock.currentTimeMillis;
    const settings = yield* readSettings;
    const saved = readSaved(settings, input.id);
    const config = input.config ? keepDraftCredential(input.config, saved) : saved;
    if (!config) return yield* failure("connection_unavailable");
    const image = yield* request(config, settings, { prompt: TEST_PROMPT });
    const { attachment } = yield* save(image, undefined);
    return {
      attachment,
      width: image.width,
      height: image.height,
      model: config.model,
      elapsedMs: Math.max(0, (yield* Clock.currentTimeMillis) - startedAt),
    };
  });

  const generate = Effect.fn("ImageGeneration.generate")(function* (input: GenerateImageInput) {
    const startedAt = yield* Clock.currentTimeMillis;
    const settings = yield* readSettings;
    const selected = resolveDefaultImageGenerator(settings);
    if (!selected) return yield* failure("no_available_generator");
    const config = selected.config;
    const generatorLabel = config.label ?? selected.id;
    return yield* Effect.gen(function* () {
      const image = yield* request(config, settings, {
        prompt: input.prompt,
        ...(input.aspectRatio === undefined ? {} : { aspectRatio: input.aspectRatio }),
      });
      const preview = yield* makePreview(image);
      const { attachment, savedPath } = yield* save(image, input.threadId);
      return {
        imageGeneration: {
          status: "succeeded" as const,
          attachment,
          savedPath,
          prompt: input.prompt,
          width: image.width,
          height: image.height,
          model: config.model,
          generatorLabel,
          elapsedMs: Math.max(0, (yield* Clock.currentTimeMillis) - startedAt),
        },
        ...(preview === undefined ? {} : { preview }),
      };
    }).pipe(
      Effect.catch((error) =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) =>
            Effect.fail(
              new ImageGenerationError({
                code: error.code,
                model: config.model,
                generatorLabel,
                elapsedMs: Math.max(0, now - startedAt),
              }),
            ),
          ),
        ),
      ),
    );
  });

  return ImageGeneration.of({ listModels, test, generate });
});

export const layer = Layer.effect(ImageGeneration, make);
