import {
  GENERATE_IMAGE_TOOL_NAME,
  ImageGenerationError,
  ImageGenerationSuccess,
  OrchestratorMcpFailure,
  type ImageGenerationErrorCode,
  type ImageGenerationFailure,
} from "@t3tools/contracts";
import { resolveDefaultImageGenerator } from "@t3tools/shared/imageGenerators";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AiError, McpSchema, Tool } from "effect/ai";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../McpInvocationContext.ts";
import { GenerateImageTool } from "./tools.ts";

export function imageToolVisible(name: string, scope: McpInvocationScope | undefined): boolean {
  return (
    name !== GENERATE_IMAGE_TOOL_NAME ||
    (scope?.thread !== undefined && scope.imageGenerationAvailable === true)
  );
}

export function currentImageToolVisibility(name: string): boolean {
  const fiber = Fiber.getCurrent();
  return imageToolVisible(
    name,
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext),
  );
}

export const watchImageToolAvailability = Effect.fn("ImageToolkit.watchAvailability")(function* (
  notifyListChanged: () => Effect.Effect<void>,
) {
  const settings = yield* ServerSettingsService;
  const changes = yield* settings.subscribeChanges;
  let last = yield* settings.getSettings.pipe(
    Effect.map((value) => resolveDefaultImageGenerator(value) !== undefined),
    Effect.orElseSucceed(() => false),
  );
  yield* changes.pipe(
    Stream.runForEach((value) =>
      Effect.suspend(() => {
        const next = resolveDefaultImageGenerator(value) !== undefined;
        if (last === next) return Effect.void;
        last = next;
        return notifyListChanged();
      }),
    ),
    Effect.forkScoped,
  );
});

const errorMessages: Record<ImageGenerationErrorCode, string> = {
  no_available_generator: "Turn on a usable image generator in Settings → Providers.",
  connection_unavailable:
    "Check the image generator and its API connection in Settings → Providers.",
  credential_rejected: "The image provider rejected the credential or denied access.",
  insufficient_balance: "The image provider reported insufficient balance or quota.",
  rate_limited: "The image provider is rate-limiting requests.",
  content_blocked: "The image provider blocked the prompt or image.",
  timed_out: "The image provider did not respond in time.",
  no_image: "The image provider did not return a supported image.",
  unsupported_aspect_ratio: "The selected image model does not support that aspect ratio.",
  upstream_unavailable: "The image provider is unavailable or returned an unexpected response.",
  storage_failed: "KevinHarness could not save the generated image.",
};

const encodeMcpText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isGenerationError = Schema.is(ImageGenerationError);
const isToolAccessError = Schema.is(OrchestratorMcpFailure);
const decodeSuccess = Schema.decodeUnknownEffect(
  Schema.Struct({
    imageGeneration: ImageGenerationSuccess,
    preview: Schema.optionalKey(Schema.Uint8ArrayFromBase64),
    previewMimeType: Schema.optionalKey(Schema.String),
  }),
);

export const generateImageRegistration = <E, R>(
  handle: (payload: Schema.Json) => Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
) => ({
  tool: new McpSchema.Tool({
    name: GENERATE_IMAGE_TOOL_NAME,
    description: Tool.getDescription(GenerateImageTool),
    inputSchema: advertisedJsonSchema(GenerateImageTool),
    annotations: {
      title: "Generate image",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  }),
  annotations: GenerateImageTool.annotations,
  handle: (payload: Schema.Json) =>
    handle(payload).pipe(
      Effect.matchCauseEffect({
        onFailure: Effect.fnUntraced(function* (cause: Cause.Cause<E>) {
          if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
            return yield* Effect.failCause(cause).pipe(Effect.orDie);
          }
          const error = cause.reasons.find(Cause.isFailReason)?.error;
          if (AiError.isAiError(error) && error.reason._tag === "ToolParameterValidationError") {
            return yield* new McpSchema.InvalidParams({ message: error.reason.message });
          }
          if (isToolAccessError(error)) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: error.message }],
            });
          }
          const imageGeneration: ImageGenerationFailure = isGenerationError(error)
            ? {
                status: "failed",
                code: error.code,
                ...(error.model === undefined ? {} : { model: error.model }),
                ...(error.generatorLabel === undefined
                  ? {}
                  : { generatorLabel: error.generatorLabel }),
                ...(error.elapsedMs === undefined ? {} : { elapsedMs: error.elapsedMs }),
              }
            : { status: "failed", code: "upstream_unavailable" };
          const structuredContent = { imageGeneration };
          return new McpSchema.CallToolResult({
            isError: true,
            structuredContent,
            content: [
              {
                type: "text",
                text: encodeMcpText({
                  ...structuredContent,
                  message: errorMessages[imageGeneration.code],
                }),
              },
            ],
          });
        }),
        onSuccess: ({ encodedResult }) =>
          decodeSuccess(encodedResult).pipe(
            Effect.map(({ imageGeneration, preview, previewMimeType }) => {
              const structuredContent = { imageGeneration };
              return new McpSchema.CallToolResult({
                isError: false,
                structuredContent,
                content: [
                  {
                    type: "text",
                    text: encodeMcpText({
                      ...structuredContent,
                      message: "The image is already shown in the conversation.",
                    }),
                  },
                  ...(preview === undefined
                    ? []
                    : [
                        {
                          type: "image" as const,
                          data: preview,
                          mimeType: previewMimeType ?? "image/png",
                        },
                      ]),
                ],
              });
            }),
            Effect.orDie,
          ),
      }),
    ),
});
