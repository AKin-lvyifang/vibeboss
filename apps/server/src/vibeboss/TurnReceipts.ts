import type { OrchestrationV2Run, RunAttemptId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import { countDelivery } from "./TasteDelivery.ts";

type Run = Pick<OrchestrationV2Run, "id" | "threadId" | "activeAttemptId" | "status">;

// Called in the same writer transaction as the run update. A new attempt
// retires its predecessor's pending rows, never its confirmed history.
export const settle = Effect.fn("TurnReceipts.settle")(function* (
  db: SqlClient.SqlClient,
  run: Run,
) {
  const { threadId, id, status, activeAttemptId: attempt } = run;
  const [pending] = yield* db`SELECT 1 WHERE EXISTS (
    SELECT 1 FROM vibeboss_kb_deliveries WHERE thread_id=${threadId} AND run_id=${id} AND delivered=0
  ) OR EXISTS (
    SELECT 1 FROM vibeboss_taste_runs WHERE thread_id=${threadId} AND run_id=${id} AND pending_attempt IS NOT NULL
  )`;
  if (!pending) return;
  if (status === "completed" && attempt !== null) {
    yield* db`UPDATE vibeboss_kb_deliveries SET delivered=1
      WHERE thread_id=${threadId} AND run_id=${id} AND delivered=0 AND attempt_id=${attempt}`;
    const [row] = yield* db<{ matched: string; selected: string; at: string }>`
      UPDATE vibeboss_taste_runs SET delivered=1,pending_attempt=NULL
      WHERE thread_id=${threadId} AND run_id=${id} AND pending_attempt=${attempt}
      RETURNING matched,selected,at`;
    if (row)
      yield* countDelivery(db, row, 1).pipe(
        Effect.catch(() => Effect.logWarning("Could not count completed taste delivery")),
      );
  }
  const keep =
    status === "running" || status === "waiting" || status === "starting" ? attempt : null;
  yield* db`DELETE FROM vibeboss_kb_deliveries WHERE thread_id=${threadId} AND run_id=${id}
    AND delivered=0 AND attempt_id IS NOT ${keep}`;
  yield* db`DELETE FROM vibeboss_taste_runs WHERE thread_id=${threadId} AND run_id=${id}
    AND pending_attempt IS NOT NULL AND pending_attempt IS NOT ${keep}`;
});

// A terminal event can win the race with provider acceptance. Serialize the
// live read and both pending writes with the event writer, in either order.
export const makeRecorder = Effect.gen(function* () {
  const db = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  return (
    attempt: RunAttemptId,
    read: Effect.Effect<Run | undefined, ProjectionStoreV2Error>,
    pending: (attempt: RunAttemptId) => Effect.Effect<void>,
  ) =>
    db
      ? db
          .withTransaction(
            Effect.gen(function* () {
              const run = yield* read;
              if (
                !run ||
                run.activeAttemptId !== attempt ||
                (run.status !== "running" && run.status !== "waiting" && run.status !== "completed")
              )
                return;
              yield* pending(attempt);
              if (run.status === "completed") yield* settle(db, run);
            }),
          )
          .pipe(Effect.catchCause(() => Effect.logWarning("Could not stage memory receipts")))
      : Effect.void;
});
