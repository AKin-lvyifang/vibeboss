import {
  OrchestratorMcpFailure,
  RulesSaved,
  RulesHistory,
  RulesRestore,
  TasteFields,
  TasteScene,
  TasteRemove,
  TasteUpdate,
  VibeBossMember,
  VibeBossWriteMode,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Config from "../../../config.ts";
import * as Threads from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Providers from "../../../provider/ProviderRegistry.ts";
import { DraftFields, Proposed } from "../../../vibeboss/RulesGuide.ts";
import * as Invocation from "../../McpInvocationContext.ts";
const base = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    Invocation.McpInvocationContext,
    Threads.ThreadManagementService,
    Providers.ProviderRegistry,
    Config.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
    SqlClient.SqlClient,
  ],
};
const read = Tool.make("vibeboss_rules_read", {
  ...base,
  description: "Read rules, team and append mode before proposing changes.",
  success: Schema.Struct({
    version: Schema.String,
    leadRules: Schema.String,
    members: Schema.Array(VibeBossMember),
    personalSummary: Schema.String,
    memberCount: Schema.Number,
    detectedProviders: Schema.Array(
      Schema.Struct({ id: Schema.String, models: Schema.Array(Schema.String) }),
    ),
    instructions: Schema.optionalKey(Schema.String),
    leadRulesWriteMode: VibeBossWriteMode,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const propose = Tool.make("vibeboss_rules_propose", {
  ...base,
  description: "Show a rules draft. Omit members to keep the team. Wait for its confirmation.",
  parameters: DraftFields,
  success: Proposed,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const write = Tool.make("vibeboss_rules_write", {
  ...base,
  description: "Pending drafts can only be saved by the user on the draft card.",
  parameters: Schema.Struct({ draftId: Schema.NonEmptyString }),
  success: RulesSaved,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
// Keep extra keys through the MCP JSON decoder so a mixed edit cannot silently become an append.
const AppendText = Schema.StructWithRest(
  Schema.Struct({ text: Schema.NonEmptyString.check(Schema.isMaxLength(60000)) }),
  [Schema.Record(Schema.String, Schema.Unknown)],
).check(
  Schema.makeFilter(
    (input) =>
      Object.keys(input).length === 1 ||
      "Only text can be appended. Use vibeboss_rules_propose for edits or team changes.",
  ),
);
const append = Tool.make("vibeboss_rules_append", {
  ...base,
  description:
    "Auto mode only: append new global rule text. For edits, deletions or team changes use vibeboss_rules_propose.",
  parameters: AppendText,
  success: RulesSaved,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const history = Tool.make("vibeboss_rules_history", {
  ...base,
  description: "Read the saved rule versions before restoring the previous version.",
  success: RulesHistory,
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const restore = Tool.make("vibeboss_rules_restore", {
  ...base,
  description:
    "On request, show the previous rules as a draft. Read rules and history first. Ask the user to confirm on the card.",
  parameters: RulesRestore,
  success: Proposed,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const search = Tool.make("taste_memory_search", {
  ...base,
  description: "Find style preferences for deliverables. Optionally filter by output type.",
  parameters: Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    scene: Schema.optionalKey(TasteScene),
  }),
  success: Schema.Struct({
    entries: Schema.Array(
      Schema.Struct({ id: Schema.String, version: Schema.Number, ...TasteFields.fields }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const update = Tool.make("taste_memory_update", {
  ...base,
  description:
    "Apply an explicit user edit to a deliverable style preference. Choose one output type. Supply the current version for update or remove.",
  parameters: Schema.Struct({
    change: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("add"), fields: TasteFields }),
      Schema.Struct({ kind: Schema.Literal("update"), ...TasteUpdate.fields }),
      Schema.Struct({ kind: Schema.Literal("remove"), ...TasteRemove.fields }),
    ]),
  }),
  success: Schema.Struct({ id: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
export const TasteToolkit = Toolkit.make(
  read,
  propose,
  write,
  append,
  history,
  restore,
  search,
  update,
);
