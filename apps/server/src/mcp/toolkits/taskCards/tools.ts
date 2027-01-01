import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  TaskCardToolResult,
  TaskCardOpenInput,
  TaskCardReadInput,
  TaskCardUpdateInput,
} from "@t3tools/contracts/vibebossTaskCards";

import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as McpSchema from "effect/ai/McpSchema";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Invocation from "../../McpInvocationContext.ts";

const common = {
  dependencies: [Invocation.McpInvocationContext, ThreadManagementService],
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  success: TaskCardToolResult,
};
export const toolkit = Toolkit.make(
  Tool.make("task_card_open", {
    ...common,
    parameters: TaskCardOpenInput,
    description:
      "Create a task card. Super Agent: set environmentId and project to dispatch on a linked computer, or save idea / confirmFirst. Lead: track this thread. similar: true means no card was made: check those cards, then retry with notSameAs if this is another task.",
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("task_card_update", {
    ...common,
    parameters: TaskCardUpdateInput,
    description:
      "Update progress, steps, QA, ask or report. Send size and expectedRevision with steps. qa.commits: SHAs actually tested per QA report, not current PR tips. Super Agent: tell, answer, follow, allow, revoke or send. Quote the user verbatim. For a remote card use its environmentId and id. Retry an uncertain result with the same clientRequestId. Add rework: true to tell only to request changes to completed work. With custom plan, check or ship options, set agree to the exact approval label.",
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("task_card_read", {
    ...common,
    parameters: TaskCardReadInput,
    description:
      "Find tasks, plans, progress or ideas. Remote summaries include environmentId. Pass it with card to fetch details. Show cards, confirmMany or choose in chat. For choose, put the message to forward in tell. Omit tell to only report the choice to the Super Agent.",
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
);
