import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { VibeBossMember } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The lead's guided rule-writing tools, which the timeline shows as cards instead of tool rows. */
export type RulesGuideTool = "read" | "propose" | "write" | "append" | "memory";

const TOOL_NAME =
  /(?:^|__|[.:/])(?:vibeboss_rules_(read|propose|restore|write|append)|personal_memory_(update|confirm))$/;

export function rulesGuideToolOf(toolName: string | null | undefined): RulesGuideTool | null {
  const match = toolName == null ? null : TOOL_NAME.exec(resolveT3McpToolId(toolName) ?? "");
  if (match?.[1] === "restore") return "propose";
  if (match?.[2]) return "memory";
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
  if (record.isError === true || record.is_error === true || record.error != null) return undefined;
  if (record.structuredContent !== undefined)
    return resultData(record.structuredContent, depth + 1);
  if (record.result !== undefined) return resultData(record.result, depth + 1);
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

const draftChange = Schema.decodeUnknownOption(
  Schema.Struct({ draftId: Schema.NonEmptyString, changes: Schema.String }),
);
const legacyProposal = Schema.decodeUnknownOption(
  Schema.Struct({ draftId: Schema.NonEmptyString, ...RulesDraft.fields }),
);
const memoryPending = Schema.decodeUnknownOption(
  Schema.Struct({
    status: Schema.Literal("pending"),
    draftId: Schema.NonEmptyString,
    changes: Schema.String,
  }),
);
const memorySaved = Schema.decodeUnknownOption(
  Schema.Struct({ status: Schema.optionalKey(Schema.Literal("saved")), characters: Schema.Number }),
);
export function readChangeDraft(tool: RulesGuideTool, output: unknown) {
  const data = resultData(output);
  if (tool === "propose") {
    const current = Option.getOrNull(draftChange(data));
    if (current) return current;
    // Previously displayed guide cards stored the full proposal without a diff.
    const legacy = Option.getOrNull(legacyProposal(data));
    if (!legacy) return null;
    const members = legacy.members.map((m) =>
      ["@" + m.name, m.providerInstanceId, m.model, m.effort, m.speed, m.note]
        .filter(Boolean)
        .join(" · "),
    );
    return { draftId: legacy.draftId, changes: [...members, legacy.leadRules].join("\n") };
  }
  return tool === "memory" ? Option.getOrNull(memoryPending(data)) : null;
}
export function isMemorySaved(output: unknown) {
  return Option.isSome(memorySaved(resultData(output)));
}
export { rulesDraftConfirmation as confirmationText } from "@t3tools/contracts";
