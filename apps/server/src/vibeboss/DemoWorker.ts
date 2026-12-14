import { isDemoReady, type NodeId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as Slots from "./DemoSlots.ts";

export const settle = Effect.fn("DemoWorker.settle")(function* (
  db: SqlClient.SqlClient,
  b: Slots.Binding,
  status: string,
  cwd: string | null,
) {
  const panel = Slots.panelAt(
    b.root,
    b.parent_id,
    b.agent,
    yield* FileSystem.FileSystem,
    yield* Path.Path,
  );
  yield* Slots.locked(
    panel.folder,
    Effect.gen(function* () {
      if (!b.slot && status === "absent") {
        yield* db`DELETE FROM vibeboss_demo_reservations WHERE task_id=${b.task_id}`;
        return;
      }
      const current = yield* Slots.readStatus(panel, b.slot);
      if (current?.taskId !== b.task_id || current.roundId !== b.round_id) {
        yield* db`UPDATE vibeboss_demo_reservations SET state='superseded' WHERE task_id=${b.task_id}`;
        return;
      }
      if (status === "absent") {
        yield* Slots.releaseSlot(panel, b.slot, current);
        yield* db`DELETE FROM vibeboss_demo_reservations WHERE task_id=${b.task_id}`;
        return;
      }
      if (!["completed", "failed", "interrupted", "cancelled"].includes(status)) return;
      let submitted = isDemoReady(current);
      let keepDraft = false;
      if (!submitted && status === "completed" && cwd) {
        submitted =
          (yield* Effect.result(
            Slots.submit(panel, b.slot, { cwd, file: Slots.outputFile(b.task_id, panel.path.sep) }),
          ))._tag === "Success";
        // Record a failed handoff in the task table without rewriting an existing draft's status.
        if (!submitted) keepDraft = yield* panel.fs.exists(Slots.pageFile(panel, b.slot));
      }
      if (!submitted && !keepDraft)
        yield* Slots.writeStatus(panel, b.slot, {
          ...current,
          progress: 0,
          waiting: false,
          failed: true,
        });
      // Only a completed task whose first handoff failed can retry an empty slot.
      const retryable = status === "completed" && cwd && !keepDraft;
      const state = submitted ? "submitted" : retryable ? "submit_failed" : "failed";
      yield* db`UPDATE vibeboss_demo_reservations SET state=${state} WHERE task_id=${b.task_id}`;
    }),
  );
});
export const start = Effect.fn("DemoWorker.start")(function* () {
  const db = yield* SqlClient.SqlClient,
    orchestrator = yield* Orchestrator.OrchestratorV2;
  const reconcile = Effect.fn("DemoWorker.reconcile")(function* (id?: NodeId) {
    const rows = yield* db<
      Slots.Binding & { taskstatus: string | null; cwd: string | null }
    >`SELECT b.*,s.status AS taskstatus,coalesce(json_extract(t.payload_json,'$.worktreePath'),b.root) AS cwd FROM vibeboss_demo_reservations b LEFT JOIN orchestration_v2_projection_subagents s ON s.subagent_id=b.task_id LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=b.child_id WHERE b.state='reserved' ${id ? db`AND b.task_id=${id}` : db``}`;
    for (const b of rows)
      yield* settle(db, b, b.taskstatus ?? "absent", b.cwd).pipe(
        Effect.catchCause(() => Effect.logWarning("Could not reconcile demo slot")),
      );
  });
  // The event stream only carries events after it subscribes, so a periodic sweep picks up
  // tasks that finished between the startup scan and the subscription.
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      event.type === "subagent.updated" &&
      ["completed", "failed", "interrupted", "cancelled"].includes(event.payload.status)
        ? reconcile(event.payload.id)
        : Effect.void,
    ),
  );
  yield* forkParked(reconcile().pipe(Effect.repeat(Schedule.spaced("1 minute"))));
});
