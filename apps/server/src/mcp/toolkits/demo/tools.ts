// VibeBoss: the Demo panel. Agents hand in design demos through these tools; only what comes in
// here shows in the panel. Opening a slot is also what makes the app open the panel.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    ProviderRegistry.ProviderRegistry,
    SqlClient.SqlClient,
    FileSystem.FileSystem,
    Path.Path,
  ],
};

const Slot = Schema.Number.annotate({ description: "The reserved or opened slot number." });

const DemoOpenTool = Tool.make("demo_open", {
  ...shared,
  description:
    "Open a Demo slot unless you have one reserved. Write index.html at `page` with a short <title>. Prefer one HTML file. Use relative URLs for assets and extra pages in that folder or its subfolders. Parents use `newRound: true` per request (3 slots, previous round archived). Set `agent` only to reserve for another provider by instance ID, driver or display name. Set `waiting: true` to wait for other demos.",
  parameters: Schema.Struct({
    agent: Schema.optionalKey(Schema.String),
    waiting: Schema.optionalKey(Schema.Boolean),
    newRound: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ slot: Schema.Number, page: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DemoProgressTool = Tool.make("demo_progress", {
  ...shared,
  description:
    "Report progress (0-99) at each real step. After submitting a reserved slot, you cannot lower progress. Edit the files and call demo_submit again.",
  parameters: Schema.Struct({ slot: Slot, progress: Schema.Number }),
  success: Schema.Struct({ slot: Schema.Number, progress: Schema.Number }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DemoSubmitTool = Tool.make("demo_submit", {
  ...shared,
  description:
    "Submit a demo and keep its author. With a reserved slot, you submit the whole folder and cannot lower progress afterward. After edits, call demo_submit again. Task completion will not resubmit.",
  parameters: Schema.Struct({ slot: Slot }),
  success: Schema.Struct({ slot: Schema.Number, page: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const DemoToolkit = Toolkit.make(DemoOpenTool, DemoProgressTool, DemoSubmitTool);
