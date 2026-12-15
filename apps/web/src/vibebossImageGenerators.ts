import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type ImageGenerationErrorCode,
  type ImageGeneratorConfig,
  type ImageGeneratorConnection,
  ImageGeneratorId,
  type ImageGeneratorKind,
  type ServerSettings,
  type TestImageGeneratorResult,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { m, type MessageResolver } from "./i18n/messages";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { formatEnvironmentQueryError } from "./state/query";
import { serverEnvironment } from "./state/server";

const ERROR_COPY: Record<ImageGenerationErrorCode, string> = {
  no_available_generator: msg(
    "No image generator is available. Add one or turn one on in image generator settings.",
  ),
  connection_unavailable: msg(
    "The image generator can't connect. Check its key and endpoint in settings.",
  ),
  credential_rejected: msg("The service rejected the API key. Check or replace it in settings."),
  insufficient_balance: msg("Insufficient balance. Top up in the service's console and try again."),
  rate_limited: msg("Too many requests. Wait a moment and try again."),
  content_blocked: msg("The service blocked this prompt. Rephrase it and try again."),
  timed_out: msg("Generating the image timed out. Try again later."),
  no_image: msg("The model returned no image. Try another prompt or model."),
  unsupported_aspect_ratio: msg(
    "This model doesn't support that aspect ratio. Try another aspect ratio.",
  ),
  upstream_unavailable: msg("The service is unavailable right now. Try again later."),
  storage_failed: msg("The image couldn't be saved. Check free disk space and try again."),
};

export function imageGenerationErrorMessage(
  code: ImageGenerationErrorCode,
  resolve: MessageResolver = m,
): string {
  return resolve(ERROR_COPY[code]);
}

function failureMessage(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "ImageGenerationError" &&
    "code" in error &&
    typeof error.code === "string" &&
    Object.hasOwn(ERROR_COPY, error.code)
  ) {
    return imageGenerationErrorMessage(error.code as ImageGenerationErrorCode);
  }
  return formatEnvironmentQueryError(cause, m);
}

type ImageGeneratorModel = { readonly id: string; readonly name: string };

const imageGeneratorModelsAtom = Atom.family((key: string) => {
  const [environmentId, id, config] = JSON.parse(key) as [
    EnvironmentId,
    ImageGeneratorId,
    ImageGeneratorConnection,
  ];
  return Atom.make((get) =>
    serverEnvironment.listImageGeneratorModels
      .run(get.registry, { environmentId, input: { id, config } })
      .pipe(
        Effect.map((result) => result.models),
        Effect.catchCause((cause) => Effect.fail(failureMessage(cause))),
      ),
  ).pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`image-generator-models:${key}`));
});

const NO_MODELS = Atom.make(AsyncResult.initial<ReadonlyArray<ImageGeneratorModel>, string>()).pipe(
  Atom.withLabel("image-generator-models:none"),
);

/** The models a draft connection reaches; nothing is asked until it is complete. */
export function useImageGeneratorModels(
  environmentId: EnvironmentId,
  id: ImageGeneratorId,
  config: ImageGeneratorConnection | null,
): AsyncResult.AsyncResult<ReadonlyArray<ImageGeneratorModel>, string> {
  return useAtomValue(
    config === null
      ? NO_MODELS
      : imageGeneratorModelsAtom(JSON.stringify([environmentId, id, config])),
  );
}

/** Generates one real image, billed like any other; a draft config tests unsaved changes. */
export async function testImageGenerator(
  environmentId: EnvironmentId,
  id: ImageGeneratorId,
  config?: ImageGeneratorConfig,
): Promise<TestImageGeneratorResult | { readonly error: string }> {
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.testImageGenerator,
    { environmentId, input: config === undefined ? { id } : { id, config } },
    { reportFailure: false },
  );
  return result._tag === "Success" ? result.value : { error: failureMessage(result.cause) };
}

const ID_BASE: Record<ImageGeneratorKind, string> = {
  google: "google",
  openai: "openai",
  openaiCompatible: "custom",
};

export function nextImageGeneratorId(
  kind: ImageGeneratorKind,
  settings: Pick<ServerSettings, "imageGenerators">,
): ImageGeneratorId {
  const base = ID_BASE[kind];
  let id = base;
  for (let suffix = 2; Object.hasOwn(settings.imageGenerators, id); suffix += 1) {
    id = `${base}-${suffix}`;
  }
  return ImageGeneratorId.make(id);
}

export function imageGeneratorDisplayName(config: Pick<ImageGeneratorConfig, "label" | "model">) {
  return config.label ?? config.model;
}

export function formatElapsed(elapsedMs: number): string {
  return (elapsedMs / 1000).toFixed(1);
}
