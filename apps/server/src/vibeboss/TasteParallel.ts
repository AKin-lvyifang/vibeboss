import type { OrchestrationV2Run } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { FetchHttpClient } from "effect/http";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { readTurnContext } from "./TasteContext.ts";
import * as Recall from "./TasteRecall.ts";
import * as TurnMemory from "./TurnMemory.ts";

function makeAttempt() {
  let pending: Fiber.Fiber<Recall.EarlyScores | null> | undefined;
  let earlyStop: Deferred.Deferred<void> | undefined;
  let calls = 0;
  let accepted = false;
  let closed = false;
  let ended = false;
  let release: Effect.Effect<void> | undefined;
  const close = Effect.gen(function* () {
    if (closed) return;
    closed = true;
    if (release) yield* release;
    if (pending) yield* Fiber.interrupt(pending);
    // The effect returned by start can outlive withAttempt's span. Give these
    // counters their own live span, including on interruption and startup failure.
    if (calls)
      yield* Effect.void.pipe(
        Effect.withSpan("TasteParallel.requests", {
          attributes: {
            "tasteRecall.earlyRequests": calls,
            "tasteRecall.unusedRequests": accepted ? 0 : calls,
          },
        }),
      );
  }).pipe(Effect.uninterruptible);
  const begin = Effect.fn("TasteParallel.begin")(function* (input: TurnMemory.Input) {
    const { root, store, projection, run, message, boundary, sink } = input;
    const skip = TurnMemory.skip(input);
    const state = Recall.active(root);
    if (!skip && state?.settings.judgeModel && Recall.enabled(root)) {
      earlyStop = state.stop;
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
            TurnMemory.stopped(input, cursor, true).pipe(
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
      target: TurnMemory.ContextArgs[4],
      nativeInputs: TurnMemory.ContextArgs[5],
      sequence: number,
      remainingChars?: number,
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
          { early, remainingChars },
        );
        const result = select ? yield* select : null;
        yield* Effect.annotateCurrentSpan(
          "tasteRecall.waitMs",
          (yield* DateTime.now).epochMilliseconds - started,
        );
        if (!result?.recheck) return result;
        return {
          ...result,
          // A stop while the final relation read is in flight must cancel the
          // send, not turn it into a prompt without preferences.
          recheck: result.recheck.pipe(
            Effect.raceFirst(
              TurnMemory.stopped(input, sequence, false).pipe(Effect.andThen(Effect.interrupt)),
            ),
          ),
        };
      }).pipe(
        Effect.raceFirst(TurnMemory.stopped(input, sequence, false)),
        Effect.orElseSucceed(() => null),
      );
    };
  });
  return {
    begin,
    close,
    onClose: (cancel: Effect.Effect<void>) => {
      release = cancel;
    },
    accepted: () => {
      // Acceptance of other context cannot consume requests from a disabled
      // cycle, even if the user has since re-enabled taste memory.
      accepted = earlyStop !== undefined && !Deferred.isDoneUnsafe(earlyStop);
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
