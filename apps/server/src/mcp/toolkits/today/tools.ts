// VibeBoss: any agent reads and rewrites the user's goals and principles on the Today page when
// the user tells it to. The Lark agent ranks to-dos by this text.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  FileSystem.FileSystem,
  Path.Path,
  ServerConfig.ServerConfig,
];

const TodayGoalsReadTool = Tool.make("today_goals_read", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
  description:
    "Read the user's goals and principles from the Today page: plain prose under `## ` headings (current focus, long-term direction, how they judge what matters). To-dos are ranked by it.",
  parameters: Schema.Struct({}),
  success: Schema.Struct({ text: Schema.String }),
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const TodayGoalsWriteTool = Tool.make("today_goals_write", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
  description:
    "Rewrite the user's goals and principles on the Today page, only when the user asks for a change. Read it first, change the affected sentences in place (replace ones the change contradicts instead of adding rules), keep the `## ` headings, and send the whole text.",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.Struct({ characters: Schema.Number }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const TodayToolkit = Toolkit.make(TodayGoalsReadTool, TodayGoalsWriteTool);
