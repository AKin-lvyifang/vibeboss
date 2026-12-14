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
    "Open a Demo panel slot before writing. Use its `page` for index.html, a short <title> and relative assets beside it. The parent starts each new request with `newRound: true` (3 slots, previous round archived). Only pass `agent` to reserve a slot for another provider by instance ID, driver or display name. Use `waiting: true` to wait for other demos. Members with a reserved slot use it directly.",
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
    "Report how far a demo is, 0 to 99, so its slot in the Demo panel shows it. Report at each real step (structure, styles, interactions), not on a timer. Reporting a lower number restarts the slot, e.g. when reworking a demo after feedback.",
  parameters: Schema.Struct({ slot: Slot, progress: Schema.Number }),
  success: Schema.Struct({ slot: Schema.Number, progress: Schema.Number }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DemoSubmitTool = Tool.make("demo_submit", {
  ...shared,
  description:
    "Submit a finished demo. Reserved tasks include the files beside index.html and below it. The slot keeps its original author.",
  parameters: Schema.Struct({ slot: Slot }),
  success: Schema.Struct({ slot: Schema.Number, page: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const DemoToolkit = Toolkit.make(DemoOpenTool, DemoProgressTool, DemoSubmitTool);
