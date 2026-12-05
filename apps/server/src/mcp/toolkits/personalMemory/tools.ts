// VibeBoss: the main agent keeps the user's personal memory current through this tool, so each
// change is checked, logged and synced into every agent's rule file. Members get a refusal.
import { MemoryProposePending, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as Projects from "../../../project/ProjectService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const base = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProviderRegistry.ProviderRegistry,
    FileSystem.FileSystem,
    Path.Path,
    ServerConfig.ServerConfig,
  ],
};
const saved = Schema.Struct({ status: Schema.Literal("saved"), characters: Schema.Number });
const PersonalMemoryUpdateTool = Tool.make("personal_memory_update", {
  ...base,
  description:
    "Lead only. Record personal facts: name, language, expression, background, habits, hobbies. Skip global-rule duplicates. Project rules and pitfalls belong in their own memories. Manual mode returns a card. Do not ask again; report saved after the receipt. Add under section; remove exact lines.",
  parameters: Schema.Struct({
    section: Schema.optional(Schema.String),
    add: Schema.optional(Schema.Array(Schema.String)),
    remove: Schema.optional(Schema.Array(Schema.String)),
  }),
  dependencies: [
    ...base.dependencies,
    Projects.ProjectService,
    Settings.ServerSettingsService,
    SqlClient.SqlClient,
  ],
  success: Schema.Union([
    Schema.Struct({ ...saved.fields, proposalId: Schema.optionalKey(Schema.String) }),
    MemoryProposePending,
  ]),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const confirm = Tool.make("personal_memory_confirm", {
  ...base,
  description: "Pending drafts can only be saved by the user on the draft card.",
  parameters: Schema.Struct({ draftId: Schema.NonEmptyString }),
  success: saved,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);
export const PersonalMemoryToolkit = Toolkit.make(PersonalMemoryUpdateTool, confirm);
