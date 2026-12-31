import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2InternalCommand,
} from "@t3tools/contracts/orchestrationV2";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { ProjectionStoreV2Shape } from "../../orchestration-v2/ProjectionStore.ts";

export const projectionEvent = Effect.fn("TaskCard.projectionEvent")(function* (
  store: ProjectionStoreV2Shape,
  command: Extract<OrchestrationV2InternalCommand, { type: "task_card.record" }>,
) {
  const { threadId, runId, nodeId, record } = command,
    id = TurnItemId.make(record.recordId);
  const old = yield* store.getTurnItem({ threadId, itemId: id });
  if (old && (old.type !== "task_card" || old.runId !== runId || old.nodeId !== nodeId))
    return yield* new VibeBossError({ detail: "任务卡条目归属不匹配。" });
  if (old?.type === "task_card" && old.record.revision >= record.revision) return;
  const records = yield* store.getRunProviderRecords(threadId, runId, nodeId),
    run = records.runs.find((r) => r.id === runId);
  if (
    !run ||
    !records.nodes.some((n) => n.id === nodeId && n.runId === runId) ||
    record.threadId !== threadId
  )
    return yield* new VibeBossError({ detail: "找不到任务卡所属的回合。" });
  const now = yield* DateTime.now;
  return {
    type: "turn-item.updated",
    threadId,
    runId,
    nodeId,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: {
      type: "task_card",
      id,
      threadId,
      runId,
      nodeId,
      providerThreadId: run.providerThreadId,
      providerTurnId:
        old?.providerTurnId ?? records.providerTurns.find((t) => t.nodeId === nodeId)?.id ?? null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: old?.ordinal ?? (yield* store.getNextTurnItemOrdinal(threadId)),
      status: "completed",
      title: null,
      startedAt: old?.startedAt ?? now,
      completedAt: old?.completedAt ?? now,
      updatedAt: now,
      record,
    },
  } satisfies Omit<Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>, "id">;
});
