import type { OrchestrationV2DomainEvent, RunAttemptId, RunId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

// Subscribe before the guarded transition to running. A database read can
// complete with an older snapshot, and a stream subscriber can be scheduled
// after dispatch. Invalidate synchronously on the writer, before publication.
export function makeDispatchGuards() {
  const active = new Map<RunId, Set<{ attempt: RunAttemptId; valid: boolean }>>();
  function watch(run: RunId, attempt: RunAttemptId) {
    return Effect.acquireRelease(
      Effect.sync(() => {
        const guard = { attempt, valid: true };
        const guards = active.get(run) ?? new Set<typeof guard>();
        active.set(run, guards);
        guards.add(guard);
        return guard;
      }),
      (guard) =>
        Effect.sync(() => {
          const guards = active.get(run);
          if (guards?.delete(guard) && !guards.size) active.delete(run);
        }),
    ).pipe(Effect.map((guard) => () => guard.valid));
  }
  function update(event: OrchestrationV2DomainEvent) {
    // Stop can precede the provider's interrupted terminal by a whole round trip.
    if (event.type === "turn-item.updated" && event.payload.type === "run_interrupt_request") {
      const id = event.payload.runId;
      if (id) for (const guard of active.get(id) ?? []) guard.valid = false;
      return;
    }
    if (event.type !== "run.updated") return;
    const run = event.payload;
    const guards = active.get(run.id);
    if (!guards) return;
    for (const guard of guards)
      if (run.activeAttemptId !== guard.attempt || run.status !== "running") guard.valid = false;
  }
  return { watch, update };
}
