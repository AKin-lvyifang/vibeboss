import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { VibeBossMember, VibeBossWriteMode } from "@t3tools/contracts/vibeboss";
import { MemoryPropose, MemoryProposePending } from "@t3tools/contracts/vibebossMemoryProposal";
import {
  RulesHistory,
  RulesRestore,
  RulesSaved,
  TasteFields,
  TasteRemove,
  TasteScene,
  TasteUpdate,
} from "@t3tools/contracts/vibebossTaste";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../../../config.ts";
import * as Threads from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Projects from "../../../project/ProjectService.ts";
import * as Providers from "../../../provider/ProviderRegistry.ts";
import * as Settings from "../../../serverSettings.ts";
import { DraftFields } from "../../../vibeboss/RulesGuide.ts";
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
const proposalDeps = [
  ...base.dependencies,
  Projects.ProjectService,
  Settings.ServerSettingsService,
];
const memoryPropose = Tool.make("memory_propose", {
  ...base,
  dependencies: proposalDeps,
  description:
    "Propose lasting facts, rules, or lessons that need the user's decision. In a main conversation select a destination defined by the project or skill. For a file use its exact registered path. Only the configured lead may propose lead rules. The card returns immediately. Continue your task without asking again. Report saved only after the receipt.",
  parameters: MemoryPropose,
  success: MemoryProposePending,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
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
  .annotate(McpSchema.EnabledWhen, Invocation.leadRuleTools);
const propose = Tool.make("vibeboss_rules_propose", {
  ...base,
  description:
    "Propose rules and member changes on one card. Omit members to keep the team. Continue after proposing. Report saved only after the receipt.",
  parameters: DraftFields,
  dependencies: proposalDeps,
  success: MemoryProposePending,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, Invocation.leadRuleTools);
const write = Tool.make("vibeboss_rules_write", {
  ...base,
  description: "Pending drafts can only be saved by the user on the draft card.",
  parameters: Schema.Struct({ draftId: Schema.NonEmptyString }),
  success: RulesSaved,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, Invocation.leadRuleTools);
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
  .annotate(McpSchema.EnabledWhen, Invocation.leadRuleTools);
const history = Tool.make("vibeboss_rules_history", {
  ...base,
  description: "Read the saved rule versions before restoring the previous version.",
  success: RulesHistory,
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, Invocation.leadRuleTools);
const restore = Tool.make("vibeboss_rules_restore", {
  ...base,
  description:
    "Read rules and history first. Propose restoring the previous rules and team on one card. Wait for the save receipt before reporting success.",
  parameters: RulesRestore,
  dependencies: proposalDeps,
  success: MemoryProposePending,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, Invocation.leadRuleTools);
const search = Tool.make("taste_memory_search", {
  ...base,
  description: "Find pitfall memory entries about deliverables. Optionally filter by output type.",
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
    "Record an explicit user correction in pitfall memory, leaving an undoable trace. Choose one output type. Supply the current version for update or remove.",
  dependencies: [...base.dependencies, Settings.ServerSettingsService],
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
  memoryPropose,
  propose,
  write,
  append,
  history,
  restore,
  search,
  update,
);
