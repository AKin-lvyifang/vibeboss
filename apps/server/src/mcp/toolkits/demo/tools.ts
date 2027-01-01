// VibeBoss: the Demo panel. Agents hand in design demos through these tools; only what comes in
// here shows in the panel. Opening a slot is also what makes the app open the panel.
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as Config from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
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

const Slot = Schema.NullOr(Schema.Number);
const draftRef = {
  draftId: Schema.optionalKey(Schema.String),
  slot: Schema.optionalKey(Slot),
};
const draftReceipt = {
  slot: Slot,
  draftId: Schema.String,
  page: Schema.String,
  message: Schema.optionalKey(Schema.String),
};

const tasteMemory = Schema.optionalKey(Schema.String);
const DemoOpenTool = Tool.make("demo_open", {
  ...shared,
  description:
    "Open a Demo draft unless assigned one. Write index.html at page with a short <title> and relative assets. Only parents use newRound:true to reset all slots for a NEW request, never for revisions or additions. Use agent to reserve a provider and waiting to wait. Submit even if slot is null.",
  parameters: Schema.Struct({
    agent: Schema.optionalKey(Schema.String),
    waiting: Schema.optionalKey(Schema.Boolean),
    newRound: Schema.optionalKey(Schema.Boolean),
  }),
  dependencies: [...shared.dependencies, Config.ServerConfig],
  success: Schema.Struct({ ...draftReceipt, tasteMemory }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DemoProgressTool = Tool.make("demo_progress", {
  ...shared,
  description:
    "Report real progress (0-99) with draftId or your assigned slot. A null slot means progress is hidden.",
  parameters: Schema.Struct({ ...draftRef, progress: Schema.Number }),
  dependencies: [...shared.dependencies, Config.ServerConfig],
  success: Schema.Struct({ slot: Slot, progress: Schema.Number, tasteMemory }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DemoSubmitTool = Tool.make("demo_submit", {
  ...shared,
  description:
    "Save a version by draftId or assigned slot. Set mobile:true for phone designs. Parents may submit member drafts by ID. If all 10 slots are full, versions still save. Edit draftPage, never the returned page. Copy older files into a draft to revise.",
  parameters: Schema.Struct({ ...draftRef, mobile: Schema.optionalKey(Schema.Boolean) }),
  success: Schema.Struct({
    ...draftReceipt,
    draftPage: Schema.NullOr(Schema.String),
    versionId: Schema.String,
    seq: Schema.Int,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const DemoToolkit = Toolkit.make(DemoOpenTool, DemoProgressTool, DemoSubmitTool);
