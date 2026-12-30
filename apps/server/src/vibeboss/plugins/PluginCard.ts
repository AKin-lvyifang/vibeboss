import {
  CommandId,
  TurnItemId,
  type ThreadId,
  type RunId,
  type NodeId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2InternalCommand,
} from "@t3tools/contracts/orchestrationV2";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import type { PluginListing, PluginOutput } from "@t3tools/contracts/vibebossPlugins";
import { MCP_APP_MIME_TYPE, MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Config from "../../config.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import type { ProjectionStoreV2Shape } from "../../orchestration-v2/ProjectionStore.ts";

export const record = Effect.fn("Plugins.card.record")(function* (
  threadId: ThreadId,
  runId: RunId,
  nodeId: NodeId,
  call: { jobId: string; plugin: PluginListing; output: PluginOutput },
) {
  const { snapshotMcpApp } = yield* Effect.promise(() => import("../../mcpApps/McpAppSnapshot.ts"));
  const itemId = TurnItemId.make("vb-plugin-" + call.jobId);
  const resourceUri =
    "ui://vibeboss-plugins/" + call.plugin.id + "/" + call.plugin.digest + "/" + itemId;
  // Store no executable plugin code in history. Reopening resolves the currently authorised installation.
  const app = yield* snapshotMcpApp({
    attachmentsDir: (yield* Config.ServerConfig).attachmentsDir,
    threadId,
    server: "vibeboss_plugins",
    tool: "render",
    resourceUri,
    contents: [
      {
        uri: resourceUri,
        mimeType: MCP_APP_MIME_TYPE,
        text: "<!doctype html><title>VibeBoss</title>",
      },
    ],
  });
  if (!app) return yield* new VibeBossError({ detail: "无法保存插件卡片。" });
  yield* (yield* Orchestrator.OrchestratorV2).dispatch({
    type: "vibeboss.pluginCard.record",
    threadId,
    runId,
    nodeId,
    itemId,
    commandId: CommandId.make(itemId),
    title: call.plugin.name.zh,
    output: {
      [MCP_APP_OUTPUT_KEY]: app,
      result: {
        content: [{ type: "text", text: call.output.text }],
        structuredContent: call.output,
      },
    },
  });
  return itemId;
});

export const projectionEvent = Effect.fn("Plugins.card.project")(function* (
  store: ProjectionStoreV2Shape,
  command: Extract<OrchestrationV2InternalCommand, { type: "vibeboss.pluginCard.record" }>,
) {
  const { threadId, runId, nodeId, itemId } = command;
  const records = yield* store.getRunProviderRecords(threadId, runId, nodeId);
  const run = records.runs.find((r) => r.id === runId);
  if (!run || run.rootNodeId !== nodeId)
    return yield* new VibeBossError({ detail: "找不到插件调用所在的回合。" });
  if (yield* store.getTurnItem({ threadId, itemId })) return;
  const now = yield* DateTime.now;
  return {
    type: "turn-item.updated",
    threadId,
    runId,
    nodeId,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: {
      type: "dynamic_tool",
      id: itemId,
      threadId,
      runId,
      nodeId,
      providerThreadId: run.providerThreadId,
      providerTurnId: records.providerTurns.find((t) => t.nodeId === nodeId)?.id ?? null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: yield* store.getNextTurnItemOrdinal(threadId),
      status: "completed",
      title: command.title,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      toolName: "vibeboss_plugins.render",
      input: {},
      output: command.output,
    },
  } satisfies Omit<Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>, "id">;
});
