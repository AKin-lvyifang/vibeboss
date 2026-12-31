import type { AgentFeedbackMode } from "@t3tools/contracts/settings";
import type { V2AdditionalContextEntry } from "effect-codex-app-server/schema";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";

import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  t3CodeOrchestrationSections,
} from "@t3tools/provider-core/server/orchestrationInstructions";

/** Codex silently truncates additionalContext values over 1,000 tokens, counted as UTF-8 bytes / 4. */
export const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;

// Codex emits entries in key order. Preserve that order even for long, user-edited rules.
function numberedSections(
  prefix: string,
  sections: readonly string[],
): Record<string, V2AdditionalContextEntry> {
  const width = Math.max(2, String(sections.length).length);
  return Object.fromEntries(
    sections.map((value, index) => [
      `${prefix}_${String(index + 1).padStart(width, "0")}`,
      { kind: "application" as const, value },
    ]),
  );
}

export function codexLeadContext(text: string) {
  const encoder = new TextEncoder();
  const buffer = new Uint8Array(CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES);
  const sections: string[] = [];
  while (text.length > 0) {
    // encodeInto never splits a code point. Prefer a line boundary between member declarations.
    const { read } = encoder.encodeInto(text, buffer);
    const newline = read === text.length ? -1 : text.lastIndexOf("\n", read - 1);
    const end = newline < 0 ? read : newline + 1;
    sections.push(text.slice(0, end));
    text = text.slice(end);
  }
  return numberedSections("vibeboss_lead", sections);
}

export interface T3CodeToolAvailability {
  readonly browser: boolean;
  readonly device: boolean;
  readonly nativeSubagents?: boolean;
  readonly homeWidgets?: boolean;
  readonly proactiveVisuals?: boolean;
}

const normalizeAvailability = (
  availability: boolean | T3CodeToolAvailability,
): T3CodeToolAvailability =>
  typeof availability === "boolean" ? { browser: availability, device: false } : availability;

/** Instructions for unavailable tools would steer the model away from its remaining automation. */
const toolInstructions = (tools: T3CodeToolAvailability): string =>
  [
    tools.browser ? T3_CODE_BROWSER_TOOL_INSTRUCTIONS : "",
    tools.device ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS : "",
  ]
    .filter(Boolean)
    .join("\n\n");

export interface CodexRuntimeInfo {
  readonly agentFeedback?: AgentFeedbackMode;
  readonly model: string;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
}

/** Keep this outside collaboration mode; model-catalog mode text overrides client developer_instructions. */
export function buildCodexAdditionalContext(
  runtime: CodexRuntimeInfo,
  toolsAvailable: boolean | T3CodeToolAvailability = true,
): Record<string, V2AdditionalContextEntry> {
  const availability = normalizeAvailability(toolsAvailable);
  const tools = toolInstructions(availability);
  // Split values to fit per-entry caps; number keys because Codex emits them in key order.
  return {
    ...numberedSections(
      "t3_code_orchestration",
      t3CodeOrchestrationSections(availability.nativeSubagents, {
        themeRouting: true,
        proactiveVisuals: availability.proactiveVisuals ?? true,
        widgetRouting: availability.homeWidgets === true,
      }),
    ),
    t3_code_runtime: {
      kind: "application",
      value: buildRuntimeInstructions({ harness: "Codex", ...runtime }),
    },
    ...(tools ? { t3_code_tools: { kind: "application", value: tools } } : {}),
  };
}
