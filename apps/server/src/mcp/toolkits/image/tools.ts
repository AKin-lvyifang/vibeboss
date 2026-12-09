import {
  GENERATE_IMAGE_TOOL_NAME,
  ImageGenerationAspectRatio,
  ImageGenerationError,
  ImageGenerationPrompt,
  ImageGenerationSuccess,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { ImageGeneration } from "../../../vibeboss/ImageGeneration.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const GenerateImageTool = Tool.make(GENERATE_IMAGE_TOOL_NAME, {
  description:
    "Generate one image from a text prompt. The image appears in the conversation. Do not repeat its path in your reply.",
  parameters: Schema.Struct({
    prompt: ImageGenerationPrompt.annotate({ description: "Describe the image to generate." }),
    aspect_ratio: Schema.optional(
      ImageGenerationAspectRatio.annotate({ description: "Optional, if the model supports it." }),
    ),
  }),
  success: Schema.Struct({
    imageGeneration: ImageGenerationSuccess,
    preview: Schema.optionalKey(Schema.Uint8ArrayFromBase64),
    previewMimeType: Schema.optionalKey(Schema.String),
  }),
  failure: Schema.Union([ImageGenerationError, OrchestratorMcpFailure]),
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService,
    ImageGeneration,
  ],
})
  .annotate(Tool.Title, "Generate image")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ImageToolkit = Toolkit.make(GenerateImageTool);
