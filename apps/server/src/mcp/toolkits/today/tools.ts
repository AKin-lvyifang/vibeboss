// VibeBoss: any agent reads and rewrites the user's goals and principles on the Today page when
// the user tells it to. The Lark agent ranks to-dos by this text.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  FileSystem.FileSystem,
  Path.Path,
  ServerConfig.ServerConfig,
  ServerSettings.ServerSettingsService,
];

const TodayGoalsTool = Tool.make("today_goals", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
  description:
    "The user's goals and principles on the Today page: plain prose under `## ` headings (current focus, long-term direction, how they judge what matters); to-dos are ranked by it. Call without `text` to read it. Only when the user asks for a change, send the whole rewritten `text`: change the affected sentences in place (replace ones the change contradicts instead of adding rules) and keep the headings.",
  parameters: Schema.Struct({ text: Schema.optional(Schema.String) }),
  success: Schema.Struct({ text: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const TodayToolkit = Toolkit.make(TodayGoalsTool);
