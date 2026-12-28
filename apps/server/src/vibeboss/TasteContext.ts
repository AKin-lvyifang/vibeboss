import type { RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage as Message,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { isScheduledFreshRun } from "../orchestration-v2/contextBoundary.ts";
import { isSlashCommandMessage } from "../orchestration-v2/ContextHandoffDelivery.ts";
import type {
  ProjectionStoreV2Error,
  ProjectionStoreV2Shape,
} from "../orchestration-v2/ProjectionStore.ts";

export type TurnContext = {
  previousUser: string | null;
  previousAssistant: string | null;
  delegatedTasks: readonly { prompt: string; status: string; result: string | null }[];
  currentEvent: string;
  designAssignment?: { parentId: string; taskId?: string };
  target?: {
    providerThreadId: string;
    nativeThreadId: string | null;
    attemptId: string;
    compactionId: string | null;
    resetRunId: string | null;
  };
  priorAttempts?: Readonly<Record<string, string>>;
};

export function isReceipt(message: Pick<Message, "notification" | "id">) {
  return (
    message.notification?.source.kind === "system" &&
    message.notification.outcome === "completed" &&
    /^memory-(?:auto-)?[a-f0-9-]+-\d+-receipt$/u.test(message.id)
  );
}

type Projection = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "runs" | "turnItems" | "attempts"
>;

export const compactionIds = Effect.fn("TasteContext.compactionIds")(function* (
  store: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
  thread: OrchestrationV2ThreadProjection["thread"]["id"],
  providerThreadId: OrchestrationV2ProviderThread["id"],
  includeAttempts = false,
) {
  const compact = (yield* store.getThreadRecords(thread, ["turnItems"], {
    turnItemTypes: ["compaction"],
    ...(includeAttempts ? {} : { turnItemStatuses: ["completed"] as const }),
  })).turnItems
    .filter((i) => i.type === "compaction" && i.providerThreadId === providerThreadId)
    .sort(
      (a, b) =>
        b.updatedAt.epochMilliseconds - a.updatedAt.epochMilliseconds || b.id.localeCompare(a.id),
    );
  const completed = compact.find((i) => i.status === "completed")?.id ?? null;
  // Only project memory retries on a stopped or failed Claude compaction.
  return { completed, project: includeAttempts ? (compact[0]?.id ?? null) : completed };
});

// Only the taste path reads history. The start projection itself contains mostly deferred commands.
export const readTurnContext = Effect.fn("TasteContext.read")(function* (
  store: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
  projection: Projection,
  run: OrchestrationV2Run,
  message: Message,
  target: OrchestrationV2ProviderThread | null,
  nativeInputRunIds: ReadonlySet<RunId>,
  boundary: number,
  readCompaction?: Effect.Effect<string | null, ProjectionStoreV2Error>,
): Effect.fn.Return<TurnContext, ProjectionStoreV2Error> {
  const thread = projection.thread.id;
  const source = message.notification?.source;
  const question = source?.kind === "delegated_task";
  const taskIds = message.delegatedCompletion?.taskIds ?? (question ? source.taskIds : []);
  const tasks = taskIds.length
    ? (yield* store.getThreadRecords(thread, ["subagents"], { subagentIds: taskIds })).subagents
    : [];
  const asOf = run.startedAt?.epochMilliseconds ?? (yield* DateTime.now).epochMilliseconds;
  const delegatedTasks = taskIds.flatMap((id) => {
    const task = tasks.find((t) => t.id === id);
    if (!task || (task.startedAt && task.startedAt.epochMilliseconds > asOf)) return [];
    const done = !question && task.completedAt && task.completedAt.epochMilliseconds <= asOf;
    return [
      {
        prompt: task.prompt,
        status: done ? task.status : question ? "waiting" : "running",
        result: done ? task.result : null,
      },
    ];
  });
  const failed = delegatedTasks.some((t) =>
    ["failed", "cancelled", "interrupted"].includes(t.status),
  );
  const currentEvent = message.delegatedCompletion
    ? failed
      ? "failed_return"
      : "return"
    : question
      ? "question"
      : (source?.kind ??
        (projection.thread.lineage?.relationshipToParent === "subagent" ? "assignment" : "user"));
  const prior = projection.runs
    .filter(
      (r) =>
        r.ordinal < run.ordinal &&
        r.ordinal >= boundary &&
        !run.freshContext &&
        !isScheduledFreshRun(r, projection.turnItems),
    )
    .sort((a, b) => b.ordinal - a.ordinal);
  const completed = prior.filter(
    (r) => r.status === "completed" && r.completedAt && r.completedAt.epochMilliseconds <= asOf,
  );
  let previousUser: string | null = null,
    previousAssistant: string | null = null;
  // Paginate past command and receipt runs. They contribute neither half of a real
  // exchange and must not consume the eight eligible turns of history.
  let eligible = 0;
  for (let offset = 0; offset < completed.length && eligible < 8 && !previousAssistant;) {
    const recentIds = completed.slice(offset, offset + (offset ? 32 : 8)).map((r) => r.id);
    offset += recentIds.length;
    const { messages, turnItems } = yield* store.getThreadRecords(
      thread,
      ["messages", "turnItems"],
      {
        messageRunIds: recentIds,
        messageRoles: ["user"],
        turnItemRunIds: recentIds,
        turnItemTypes: ["assistant_message"],
        turnItemStatuses: ["completed"],
      },
    );
    for (const runId of recentIds) {
      const user = messages.findLast(
        (m) =>
          m.runId === runId &&
          m.role === "user" &&
          !m.streaming &&
          m.text.trim() &&
          m.updatedAt.epochMilliseconds <= asOf &&
          !m.notification &&
          !m.delegatedCompletion &&
          !isSlashCommandMessage(m),
      );
      if (!user) continue;
      eligible++;
      previousUser ??= user.text;
      // A provider can publish a final item without a separate assistant message.
      const final = turnItems.findLast(
        (item) =>
          item.runId === runId &&
          item.type === "assistant_message" &&
          item.status === "completed" &&
          !item.streaming &&
          item.text.trim() &&
          item.phase !== "commentary" &&
          item.phase !== "partial_answer" &&
          item.updatedAt.epochMilliseconds <= asOf,
      );
      if (final?.type === "assistant_message") previousAssistant = final.text;
      if (previousAssistant || eligible === 8) break;
    }
  }

  // Speculative scoring needs only the task. The destination can still change
  // during startup, so it cannot make delivery or deduplication decisions.
  if (!target) return { previousUser, previousAssistant, delegatedTasks, currentEvent };
  // A run id alone does not establish delivery after recovery, rollback or a provider switch.
  const nativeThreadId = target.nativeThreadRef?.nativeId ?? null;
  const priorAttempts: Record<string, string> = {};
  if (nativeThreadId) {
    const attempts = new Map(projection.attempts.map((a) => [a.id, a]));
    for (const r of prior) {
      if (r.status === "rolled_back" || r.providerThreadId !== target.id) break;
      // A terminal interruption does not retract input the provider already accepted.
      if (!r.activeAttemptId || !nativeInputRunIds.has(r.id)) continue;
      const attempt = attempts.get(r.activeAttemptId);
      if (attempt?.nativeThreadId === nativeThreadId && attempt.providerThreadId === target.id)
        priorAttempts[r.id] = attempt.id;
    }
  }
  const compactionId = nativeThreadId
    ? yield* (
        readCompaction ??
        compactionIds(store, thread, target.id).pipe(Effect.map((ids) => ids.completed))
      )
    : null;
  return {
    previousUser,
    previousAssistant,
    delegatedTasks,
    currentEvent,
    ...(run.ordinal === 1 &&
    !projection.thread.delegatedFrom &&
    projection.thread.lineage?.relationshipToParent === "subagent" &&
    projection.thread.lineage.parentThreadId
      ? {
          designAssignment: {
            parentId: projection.thread.lineage.parentThreadId,
            ...(run.delegatedTaskId ? { taskId: run.delegatedTaskId } : {}),
          },
        }
      : {}),
    priorAttempts,
    target: {
      providerThreadId: target.id,
      nativeThreadId,
      attemptId: run.activeAttemptId!,
      compactionId,
      resetRunId: target.nativeMetadata?.claudeConversationResetRunId ?? null,
    },
  } satisfies TurnContext;
});
