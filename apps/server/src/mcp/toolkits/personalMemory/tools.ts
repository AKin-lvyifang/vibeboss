// VibeBoss: the main agent keeps the user's personal memory current through this tool, so each
// change is checked, logged and synced into every agent's rule file. Members get a refusal.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PersonalMemoryUpdateTool = Tool.make("personal_memory_update", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProviderRegistry.ProviderRegistry,
    FileSystem.FileSystem,
    Path.Path,
    ServerConfig.ServerConfig,
  ],
  description:
    "Lead only. Record personal facts: name, language, expression, background, habits, hobbies. Skip global-rule duplicates. Suggest lead rules for collaboration; project facts and design taste belong in their own memories. Never use this for design when taste is off. Add under section; remove exact lines.",
  parameters: Schema.Struct({
    section: Schema.optional(Schema.String),
    add: Schema.optional(Schema.Array(Schema.String)),
    remove: Schema.optional(Schema.Array(Schema.String)),
  }),
  success: Schema.Struct({ characters: Schema.Number }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const PersonalMemoryToolkit = Toolkit.make(PersonalMemoryUpdateTool);
