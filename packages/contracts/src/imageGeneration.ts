import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ChatImageAttachment } from "./chatAttachment.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

export const ImageGeneratorId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9_-]*$/),
).pipe(Schema.brand("ImageGeneratorId"));
export type ImageGeneratorId = typeof ImageGeneratorId.Type;

export const ImageGeneratorKind = Schema.Literals(["google", "openai", "openaiCompatible"]);
export type ImageGeneratorKind = typeof ImageGeneratorKind.Type;

const ImageGeneratorBaseUrl = TrimmedNonEmptyString.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  }),
);

const connectionFields = {
  kind: ImageGeneratorKind,
  baseUrl: ImageGeneratorBaseUrl,
  apiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true, settingsSecretReference: true }),
  ),
  keyFrom: Schema.optionalKey(Schema.Never),
};
const referenceFields = {
  kind: ImageGeneratorKind,
  keyFrom: ProviderInstanceId,
  baseUrl: Schema.optionalKey(Schema.Never),
  apiKey: Schema.optionalKey(Schema.Never),
};

export const DirectImageGeneratorConnection = Schema.Struct(connectionFields);
export const ImageGeneratorConnection = Schema.Union([
  Schema.Struct(referenceFields),
  DirectImageGeneratorConnection,
]);
export type ImageGeneratorConnection = typeof ImageGeneratorConnection.Type;

const configFields = {
  label: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  model: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
};

export const ImageGeneratorConfig = Schema.Union([
  Schema.Struct({ ...referenceFields, ...configFields }),
  Schema.Struct({ ...connectionFields, ...configFields }),
]);
export type ImageGeneratorConfig = typeof ImageGeneratorConfig.Type;

export const ListImageGeneratorModelsInput = Schema.Struct({
  id: ImageGeneratorId,
  config: Schema.optionalKey(ImageGeneratorConnection),
});
export type ListImageGeneratorModelsInput = typeof ListImageGeneratorModelsInput.Type;

export const ListImageGeneratorModelsResult = Schema.Struct({
  models: Schema.Array(Schema.Struct({ id: TrimmedNonEmptyString, name: TrimmedNonEmptyString })),
});
export type ListImageGeneratorModelsResult = typeof ListImageGeneratorModelsResult.Type;

export const TestImageGeneratorInput = Schema.Struct({
  id: ImageGeneratorId,
  config: Schema.optionalKey(ImageGeneratorConfig),
});
export type TestImageGeneratorInput = typeof TestImageGeneratorInput.Type;

export const ImageGenerationErrorCode = Schema.Literals([
  "no_available_generator",
  "connection_unavailable",
  "credential_rejected",
  "insufficient_balance",
  "rate_limited",
  "content_blocked",
  "timed_out",
  "no_image",
  "unsupported_aspect_ratio",
  "upstream_unavailable",
  "storage_failed",
]);
export type ImageGenerationErrorCode = typeof ImageGenerationErrorCode.Type;

export class ImageGenerationError extends Schema.TaggedError<ImageGenerationError>()(
  "ImageGenerationError",
  {
    code: ImageGenerationErrorCode,
    model: Schema.optionalKey(Schema.String),
    generatorLabel: Schema.optionalKey(Schema.String),
    elapsedMs: Schema.optionalKey(Schema.Int),
  },
) {
  override get message(): string {
    return this.code;
  }
}

const imageFields = {
  attachment: ChatImageAttachment,
  width: Schema.Int.check(Schema.isGreaterThan(0)),
  height: Schema.Int.check(Schema.isGreaterThan(0)),
  model: Schema.String,
  elapsedMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
};

export const TestImageGeneratorResult = Schema.Struct(imageFields);
export type TestImageGeneratorResult = typeof TestImageGeneratorResult.Type;

export const ImageGenerationPrompt = TrimmedNonEmptyString.check(Schema.isMaxLength(8192));
export const ImageGenerationAspectRatio = Schema.Literals(["1:1", "16:9", "9:16", "3:2", "2:3"]);
export type ImageGenerationAspectRatio = typeof ImageGenerationAspectRatio.Type;

export const ImageGenerationSuccess = Schema.Struct({
  status: Schema.Literal("succeeded"),
  ...imageFields,
  prompt: ImageGenerationPrompt,
  generatorLabel: Schema.String,
  savedPath: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
});
export type ImageGenerationSuccess = typeof ImageGenerationSuccess.Type;

export const ImageGenerationFailure = Schema.Struct({
  status: Schema.Literal("failed"),
  code: ImageGenerationErrorCode,
  model: Schema.optionalKey(Schema.String),
  generatorLabel: Schema.optionalKey(Schema.String),
  elapsedMs: Schema.optionalKey(Schema.Int),
});
export type ImageGenerationFailure = typeof ImageGenerationFailure.Type;

export const ImageGenerationResult = Schema.Union([ImageGenerationSuccess, ImageGenerationFailure]);
export type ImageGenerationResult = typeof ImageGenerationResult.Type;

export const GENERATE_IMAGE_TOOL_NAME = "generate_image";
