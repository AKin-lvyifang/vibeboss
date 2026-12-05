import {
  TurnItemId,
  VibeBossError,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";

export const projectionEvent = Effect.fn("MemoryProposal.projectionEvent")(function* (
  store: ProjectionStoreV2Shape,
  command: Extract<OrchestrationV2InternalCommand, { type: "memory_proposal.record" }>,
) {
  const { threadId, runId, nodeId, proposal } = command,
    id = TurnItemId.make(proposal.proposalId);
  const old = yield* store.getTurnItem({ threadId, itemId: id });
  if (old && (old.type !== "memory_proposal" || old.runId !== runId))
    return yield* new VibeBossError({ detail: "提案条目归属不匹配。" });
  if (old?.type === "memory_proposal" && old.proposal.revision >= proposal.revision) return;
  const records = yield* store.getRunProviderRecords(threadId, runId, nodeId),
    run = records.runs.find((r) => r.id === runId);
  if (!run || proposal.threadId !== threadId)
    return yield* new VibeBossError({ detail: "找不到发起提议的回合。" });
  const now = yield* DateTime.now;
  return {
    type: "turn-item.updated",
    threadId,
    runId,
    nodeId,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
    payload: {
      type: "memory_proposal",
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
      title: "记忆",
      startedAt: old?.startedAt ?? now,
      completedAt: old?.completedAt ?? now,
      updatedAt: now,
      proposal,
    },
  } satisfies Omit<Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>, "id">;
});
