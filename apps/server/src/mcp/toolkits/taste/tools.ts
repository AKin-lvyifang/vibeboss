import {
  OrchestratorMcpFailure,
  RulesSaved,
  RulesHistory,
  RulesRestore,
  TasteFields,
  TasteRemove,
  TasteUpdate,
  VibeBossMember,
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
  description:
    "Read the current team, available agents and the rules guide before interviewing the user.",
  success: Schema.Struct({
    version: Schema.String,
    leadRules: Schema.String,
    members: Schema.Array(VibeBossMember),
    personalSummary: Schema.String,
    memberCount: Schema.Number,
    detectedProviders: Schema.Array(
      Schema.Struct({ id: Schema.String, models: Schema.Array(Schema.String) }),
    ),
    instructions: Schema.String,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const propose = Tool.make("vibeboss_rules_propose", {
  ...base,
  description:
    "Display the proposed team and rules in a draft card. Wait for explicit user confirmation before applying the draft.",
  parameters: DraftFields,
  success: Proposed,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const write = Tool.make("vibeboss_rules_write", {
  ...base,
  description:
    "Apply the last displayed draft in this guide after the user explicitly confirms it with 就这样.",
  parameters: Schema.Struct({ draftId: Schema.NonEmptyString }),
  success: RulesSaved,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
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
    "Restore the previous rules only when the user explicitly asks to restore the previous version. Use the first version returned by vibeboss_rules_history.",
  parameters: RulesRestore,
  success: RulesSaved,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients);
const search = Tool.make("taste_memory_search", {
  ...base,
  description:
    "Find active personal taste preferences relevant to a task. Search results contain preferences only.",
  parameters: Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    scene: Schema.optionalKey(Schema.String),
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
    "Apply an explicit user edit to personal taste memory. Supply the current version for update or remove.",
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
export const TasteToolkit = Toolkit.make(read, propose, write, history, restore, search, update);
