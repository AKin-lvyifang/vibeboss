import {
  GENERATE_IMAGE_TOOL_NAME,
  type ImageGenerationResult,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { imageGenerationFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";

/** `startedAtMs` is when the tool call began on the host's clock, so the wait counts from the call. */
export type GeneratedImageState =
  | { readonly status: "pending"; readonly startedAtMs?: number }
  | ImageGenerationResult;

export interface GeneratedImageEntry {
  readonly id: string;
  readonly state: GeneratedImageState;
}

/** `generate_image` calls in a tool group, shown as cards while the group is collapsed. */
export function workEntriesGeneratedImages(
  entries: ReadonlyArray<{
    readonly id: string;
    readonly toolLifecycleStatus?: string;
    readonly structuredPayload?: OrchestrationV2TurnItem;
  }>,
): GeneratedImageEntry[] {
  const images: GeneratedImageEntry[] = [];
  for (const entry of entries) {
    const item = entry.structuredPayload;
    if (item?.type !== "dynamic_tool") continue;
    if (resolveT3McpToolId(item.toolName) !== GENERATE_IMAGE_TOOL_NAME) continue;
    if (entry.toolLifecycleStatus === "inProgress") {
      images.push({
        id: entry.id,
        state:
          item.startedAt === null
            ? { status: "pending" }
            : { status: "pending", startedAtMs: DateTime.toEpochMillis(item.startedAt) },
      });
      continue;
    }
    const result = imageGenerationFromToolItem(item);
    if (result !== undefined) images.push({ id: entry.id, state: result });
  }
  return images;
}

export function generatedImageKey(entry: GeneratedImageEntry): string {
  const { state } = entry;
  return `${entry.id}:${state.status}:${
    state.status === "succeeded"
      ? state.attachment.id
      : state.status === "failed"
        ? state.code
        : (state.startedAtMs ?? "")
  }`;
}
