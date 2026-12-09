import * as Effect from "effect/Effect";
import { ImageGeneration } from "../../../vibeboss/ImageGeneration.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ImageToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ImageToolkit, {
  generate_image: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "generate_image");
      const generation = yield* ImageGeneration;
      return yield* generation.generate({
        threadId: thread.threadId,
        prompt: input.prompt,
        ...(input.aspect_ratio === undefined ? {} : { aspectRatio: input.aspect_ratio }),
      });
    }),
  ),
});
