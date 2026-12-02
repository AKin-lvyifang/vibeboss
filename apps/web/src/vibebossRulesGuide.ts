import { VibeBossMember } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The lead's guided rule-writing tools, which the timeline shows as cards instead of tool rows. */
export type RulesGuideTool = "read" | "propose" | "write";

const TOOL_NAME = /(?:^|__|[.:/])vibeboss_rules_(read|propose|write)$/;

export function rulesGuideToolOf(toolName: string | null | undefined): RulesGuideTool | null {
  const match = toolName == null ? null : TOOL_NAME.exec(toolName.trim());
  return (match?.[1] as RulesGuideTool | undefined) ?? null;
}

const RulesRead = Schema.Struct({
  memberCount: Schema.Number,
  detectedProviders: Schema.Array(Schema.Struct({ id: Schema.String })),
});
const RulesDraft = Schema.Struct({
  members: Schema.Array(VibeBossMember),
  leadRules: Schema.String,
});
const RulesWritten = Schema.Struct({
  version: Schema.String,
  pendingFiles: Schema.Array(Schema.String),
});

const MAX_DEPTH = 4;

/** A tool's own result inside the MCP envelope a provider stored: structured content or JSON text. */
function resultData(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return undefined;
  if (typeof value === "string") {
    try {
      return resultData(JSON.parse(value), depth + 1);
    } catch {
      return undefined;
    }
  }
  if (Array.isArray(value)) {
    for (const block of value) {
      const text = typeof block === "object" && block !== null ? block.text : undefined;
      const data = resultData(text, depth + 1);
      if (data !== undefined) return data;
    }
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record.isError === true) return undefined;
  if (record.structuredContent !== undefined)
    return resultData(record.structuredContent, depth + 1);
  if (record.content !== undefined) return resultData(record.content, depth + 1);
  return value;
}

const decodeRead = Schema.decodeUnknownOption(RulesRead);
const decodeDraft = Schema.decodeUnknownOption(RulesDraft);
const decodeWritten = Schema.decodeUnknownOption(RulesWritten);

export const readRulesRead = (output: unknown) => Option.getOrNull(decodeRead(resultData(output)));
export const readRulesDraft = (output: unknown) =>
  Option.getOrNull(decodeDraft(resultData(output)));
export const readRulesWritten = (output: unknown) =>
  Option.getOrNull(decodeWritten(resultData(output)));
