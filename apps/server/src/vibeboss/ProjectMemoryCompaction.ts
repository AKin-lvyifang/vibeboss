import type {
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as ServerConfig from "../config.ts";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import * as Memory from "./ProjectMemory.ts";

export function prepare(input: {
  readonly root: Effect.Effect<string | undefined>;
  readonly threadId: ThreadId;
  readonly role: Memory.MemoryRole;
  readonly target: {
    readonly providerThreadId: ProviderThreadId;
    readonly nativeThreadId: string | null;
    readonly resetRunId: string | null;
    readonly runId: RunId;
    readonly attemptId: RunAttemptId;
  };
  readonly providerSessionId: ProviderSessionId;
  readonly store: Pick<ProjectionStoreV2Shape, "getThreadRecords">;
  readonly dispatchCurrent: () => boolean;
  readonly withMemoryServices: <A>(
    effect: Effect.Effect<A, never, FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig>,
  ) => Effect.Effect<A>;
}) {
  const { threadId, target, dispatchCurrent } = input;
  const { runId, attemptId, providerThreadId, nativeThreadId } = target;
  const current = Effect.gen(function* () {
    if (!dispatchCurrent()) return false;
    const { thread, runs, providerThreads } = yield* input.store.getThreadRecords(
      threadId,
      ["runs", "providerThreads"],
      { runIds: [runId], providerThreadIds: [providerThreadId] },
    );
    const run = runs.find((r) => r.id === runId);
    const provider = providerThreads.find((p) => p.id === providerThreadId);
    return (
      thread.activeProviderThreadId === providerThreadId &&
      run?.status === "running" &&
      run.activeAttemptId === attemptId &&
      run.providerThreadId === providerThreadId &&
      provider?.providerSessionId === input.providerSessionId &&
      provider.nativeThreadRef?.nativeId === nativeThreadId &&
      dispatchCurrent()
    );
  }).pipe(Effect.orElseSucceed(() => false));

  return Effect.fn("ProjectMemory.prepareCompaction")(function* (nativeId: string) {
    if (nativeId !== nativeThreadId || !dispatchCurrent()) return null;
    const delivery = yield* input.withMemoryServices(
      Memory.promptNote({
        root: yield* input.root,
        role: input.role,
        threadId,
        first: false,
        source: "",
        afterCompaction: true,
        target: { ...target, compactionId: null },
      }),
    );
    if (!delivery.note || delivery.note.length > 10_000 || !(yield* current)) return null;
    return {
      text: delivery.note,
      accepted: Effect.fn("ProjectMemory.confirmCompaction")(function* (
        id: string,
        live: () => boolean,
      ) {
        if (live() && (yield* current))
          yield* delivery.compacted(id, () => live() && dispatchCurrent());
      }),
    };
  });
}
