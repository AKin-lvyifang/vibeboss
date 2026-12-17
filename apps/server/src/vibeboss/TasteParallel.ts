import type { OrchestrationV2Run, RunAttemptId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { FetchHttpClient } from "effect/http";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import type { EventSinkV2Shape } from "../orchestration-v2/EventSink.ts";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import { isReceipt, readTurnContext } from "./TasteContext.ts";
import * as Recall from "./TasteRecall.ts";

type ContextArgs = Parameters<typeof readTurnContext>;
type Input = {
  root: string;
  store: ContextArgs[0];
  projection: ContextArgs[1];
  run: OrchestrationV2Run;
  message: ContextArgs[3];
  boundary: number;
  attemptId: RunAttemptId;
  sink: Pick<EventSinkV2Shape, "stream" | "latestSequence">;
  starting: Effect.Effect<boolean, ProjectionStoreV2Error>;
  skip: boolean;
};

function stopped({ sink, run, attemptId }: Input, afterSequence: number, starting: boolean) {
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

function makeAttempt() {
  let pending: Fiber.Fiber<Recall.EarlyScores | null> | undefined;
  let calls = 0;
  let accepted = false;
  let closed = false;
  let ended = false;
  const close = Effect.gen(function* () {
    if (closed) return;
    closed = true;
    if (pending) yield* Fiber.interrupt(pending);
    if (calls)
      yield* Effect.annotateCurrentSpan({
        "tasteRecall.earlyRequests": calls,
        "tasteRecall.unusedRequests": accepted ? 0 : calls,
      });
  });
  const begin = Effect.fn("TasteParallel.begin")(function* (input: Input) {
    const { root, store, projection, run, message, boundary, sink } = input;
    const skip =
      input.skip ||
      !!projection.thread.delegatedFrom ||
      isReceipt(message) ||
      (!message.text.trim() && !message.delegatedCompletion);
    const state = Recall.active(root);
    if (!skip && state?.settings.judgeModel && Recall.enabled(root)) {
      // Obtain the cursor before checking eligibility. A Stop arriving while the
      // request starts is replayed, including before the running write.
      const speculative = Effect.gen(function* () {
        const cursor = yield* sink.latestSequence({ threadId: run.threadId });
        if (!(yield* input.starting) || Deferred.isDoneUnsafe(state.stop)) return null;
        return yield* Recall.prefetch(
          state,
          message.delegatedCompletion ? "" : message.text,
          readTurnContext(store, projection, run, message, null, new Set(), boundary),
        ).pipe(
          Effect.updateService(FetchHttpClient.Fetch, (send) => (url, init) => {
            calls++;
            return send(url, init);
          }),
          Effect.raceFirst(
            stopped(input, cursor, true).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  ended = true;
                }),
              ),
            ),
          ),
          Effect.raceFirst(Deferred.await(state.stop).pipe(Effect.as(null))),
        );
      }).pipe(Effect.orElseSucceed(() => null));
      pending = yield* speculative.pipe(Effect.forkScoped({ startImmediately: true }));
    }
    // A recovered native session may call this again. Only the score snapshot
    // survives. Final task, delivery boundary, links and budget are read anew.
    return (
      running: OrchestrationV2Run,
      target: ContextArgs[4],
      nativeInputs: ContextArgs[5],
      sequence: number,
    ) => {
      if (skip || !Recall.enabled(root)) return null;
      return Effect.gen(function* () {
        const started = (yield* DateTime.now).epochMilliseconds;
        const early = pending && state === Recall.active(root) ? yield* Fiber.join(pending) : null;
        // A terminal replay is not a cache miss. Never start a second request
        // while the final status check is still catching up.
        if (ended) return null;
        const select = Recall.prepareTurn(
          root,
          run.threadId,
          run.id,
          () => ({
            text: message.text,
            delegatedReturn: !!message.delegatedCompletion,
            context: readTurnContext(
              store,
              projection,
              running,
              message,
              target,
              nativeInputs,
              boundary,
            ),
          }),
          early,
        );
        const result = select ? yield* select : null;
        yield* Effect.annotateCurrentSpan(
          "tasteRecall.waitMs",
          (yield* DateTime.now).epochMilliseconds - started,
        );
        return result;
      }).pipe(
        Effect.raceFirst(stopped(input, sequence, false)),
        Effect.orElseSucceed(() => null),
      );
    };
  });
  return {
    begin,
    close,
    accepted: () => {
      accepted = true;
    },
  };
}
export type Attempt = ReturnType<typeof makeAttempt>;

// start() returns the actual provider effect to run outside the workspace lease.
// Keep its early request alive across that handoff, but release it before any
// retry (including a background compaction switch) in the same outer scope.
export const withAttempt = Effect.fn("TasteParallel.withAttempt")(function* <A, E, R>(
  start: (attempt: Attempt) => Effect.Effect<A, E, R>,
) {
  const attempt = makeAttempt();
  yield* Effect.addFinalizer(() => attempt.close);
  return yield* start(attempt).pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit) && Effect.isEffect(exit.value) ? Effect.void : attempt.close,
    ),
  );
});
