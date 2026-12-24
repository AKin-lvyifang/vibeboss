// Shared by turn-time memory selectors. Activity, permissions and persistence
// belong to each selector, never to the other selector's feature switch.
import type { RunAttemptId } from "@t3tools/contracts/baseSchemas";
import {
  isDeliveredProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { EventSinkV2Shape } from "../orchestration-v2/EventSink.ts";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import { isReceipt, readTurnContext } from "./TasteContext.ts";
import { NOTE_BUDGET } from "./TastePicks.ts";

export type ContextArgs = Parameters<typeof readTurnContext>;
export type Input = {
  root: string;
  readContext: ReturnType<typeof makeContextReader>;
  projection: ContextArgs[1];
  run: OrchestrationV2Run;
  message: ContextArgs[3];
  boundary: number;
  attemptId: RunAttemptId;
  sink: Pick<EventSinkV2Shape, "stream" | "latestSequence">;
  starting: Effect.Effect<boolean, ProjectionStoreV2Error>;
  skip: boolean;
};

// Opening a turn normally uses a bounded projection. Only a memory selector that
// reads history needs the omitted runs, shared with the upstream handoff budget.
export function makeContextReader(
  store: ContextArgs[0],
  projection: ContextArgs[1],
  records: Effect.Effect<
    Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
    ProjectionStoreV2Error
  >,
  message: ContextArgs[3],
  boundary: number,
  readCompaction?: ContextArgs[7],
) {
  return Effect.fn("TurnMemory.readContext")(function* (
    run: OrchestrationV2Run,
    target: ContextArgs[4],
  ) {
    const { runs, attempts, providerTurns } = yield* records;
    const nativeId = target?.nativeThreadRef?.nativeId;
    const nativeInputs = new Set<OrchestrationV2Run["id"]>();
    if (target && nativeId !== undefined) {
      const delivered = new Set(
        providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
      );
      for (const attempt of attempts) {
        if (
          attempt.providerThreadId === target.id &&
          attempt.nativeThreadId === nativeId &&
          delivered.has(attempt.id)
        )
          nativeInputs.add(attempt.runId);
      }
    }
    return yield* readTurnContext(
      store,
      { ...projection, runs, attempts },
      run,
      message,
      target,
      nativeInputs,
      boundary,
      readCompaction,
    );
  });
}

export function stopped({ sink, run, attemptId }: Input, afterSequence: number, starting: boolean) {
  return sink.stream({ threadId: run.threadId, afterSequence, eventType: "run.updated" }).pipe(
    Stream.filter(
      ({ event }) =>
        event.type === "run.updated" &&
        event.payload.id === run.id &&
        (event.payload.activeAttemptId !== attemptId ||
          (event.payload.status !== "running" &&
            !(starting && event.payload.status === "starting"))),
    ),
    Stream.runHead,
    Effect.as(null),
  );
}

// The caller marks commands, compaction, native resumes and restart continuations.
// A delegated return can have no text. Only its original task and result are input.
export function skip({ skip, projection, message }: Input) {
  return (
    skip ||
    !!projection.thread.delegatedFrom ||
    isReceipt(message) ||
    (!message.text.trim() && !message.delegatedCompletion)
  );
}

export type Selection = {
  current: () => boolean;
  note: string;
  accepted: Effect.Effect<void>;
  pending?: (attempt: RunAttemptId) => Effect.Effect<void>;
  dropped: Effect.Effect<void>;
};

const KNOWLEDGE_BUDGET = 1_600;
const separator = "\n\n";

// Handoff room is in UTF-8 bytes. The turn and user text have already been
// reserved. Allow for the inline prompt envelope and both surrounding blocks.
export function availableBytes(total: number, injected: number, parts: string[]) {
  const overhead = parts.filter(Boolean).join(separator);
  return Math.max(
    0,
    total - injected - new TextEncoder().encode(overhead + "\n\nUser message:\n\n\n").length,
  );
}

// Pack whole entries in each selector. The final check rejects an oversized
// block together with its callbacks: clipping could drop an exception or source.
export function budget(remainingChars = NOTE_BUDGET + KNOWLEDGE_BUDGET) {
  const available = Number.isFinite(remainingChars)
    ? Math.max(0, Math.min(NOTE_BUDGET + KNOWLEDGE_BUDGET, Math.floor(remainingChars)))
    : 0;
  const taste = Math.min(NOTE_BUDGET, available);
  const knowledge = (tasteNote: string) =>
    Math.min(
      KNOWLEDGE_BUDGET,
      Math.max(0, available - (tasteNote ? tasteNote.length + separator.length : 0)),
    );
  // Resolve immediately before sending, under the final target, once per attempt.
  // An empty taste note may still hold a valid no-hit or tool-candidate record.
  function finalize(preferences: Selection | null, points: Selection | null) {
    const kept: Selection[] = [];
    if (preferences && preferences.note.length <= taste && preferences.current())
      kept.push(preferences);
    if (points && points.note.length <= knowledge(kept[0]?.note ?? "") && points.current())
      kept.push(points);
    if (!kept.length) return null;
    const record = (phase: "accepted" | "dropped") =>
      Effect.forEach(
        kept,
        (item) =>
          item[phase].pipe(
            Effect.catchCause(() =>
              Effect.logWarning("Could not record turn memory delivery", { phase }),
            ),
          ),
        { discard: true },
      );
    return {
      note: kept
        .map((item) => item.note)
        .filter(Boolean)
        .join(separator),
      accepted: record("accepted"),
      pending: (attempt: RunAttemptId) =>
        Effect.forEach(kept, (item) => item.pending?.(attempt) ?? Effect.void, { discard: true }),
      dropped: record("dropped"),
    };
  }
  return { taste, knowledge, finalize };
}
