import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { isSuperAgent, isSuperAgentFollowUp } from "@t3tools/contracts/vibebossSuperAgent";
import {
  projectThreadAwarenessV2,
  subagentUserWait,
  turnItemCanChangeUserWait,
} from "@t3tools/shared/agentAwareness";
import { turnItemUpdateCanEndBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { makeForegroundWorkTracker } from "../../orchestration-v2/foregroundWork.ts";
import type { AgentAwarenessThread } from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as WebPush from "./WebPush.ts";

function suppressed(thread: AgentAwarenessThread, now: number) {
  return (
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.latestRunQuiet ||
    thread.latestRunStopRequested ||
    (thread.snoozedUntil != null && thread.snoozedUntil.epochMilliseconds > now)
  );
}

function waitForUser(thread: AgentAwarenessThread) {
  const child = !isListedThreadLineage(thread.lineage);
  const wait = child ? subagentUserWait(thread) : null;
  if (child && !wait) return null;
  const request = thread.pendingRuntimeRequest;
  if (request && request.kind !== "auth_refresh" && (!child || request.id === wait?.id)) {
    return {
      id: request.id,
      at: request.createdAt.epochMilliseconds,
      waitsForInput: request.kind === "user_input",
    };
  }
  const task = thread.pendingBackgroundTasks
    ?.filter((task) => task.needsUserAction && task.needsUserActionAt)
    .sort(
      (a, b) =>
        (b.needsUserActionAt ?? "").localeCompare(a.needsUserActionAt ?? "") ||
        b.taskId.localeCompare(a.taskId),
    )[0];
  if (!task?.needsUserActionAt) return null;
  return {
    id: wait?.id ?? `background:${task.taskId}@${task.needsUserActionAt}`,
    at: Date.parse(task.needsUserActionAt),
    waitsForInput: true,
  };
}

type Source = Pick<
  ThreadManagement.ThreadManagementServiceShape,
  "streamDomainEvents" | "getAgentAwarenessSnapshot" | "getThreadShell"
>;
type Sink = Pick<WebPush.WebPush["Service"], "hasSubscriptions" | "notify">;

export const listen = Effect.fn("WebPushWorker.listen")(function* (
  threads: Source,
  environmentId: EnvironmentId,
  push: Sink,
) {
  const scope = yield* Effect.scope;
  const started = yield* Clock.currentTimeMillis;
  const foreground = makeForegroundWorkTracker();
  const seen = new Set<string>();
  const pending = new Set<string>();
  const waitingChildren = new Map<ThreadId, ThreadId>();
  const read = (id: ThreadId) =>
    threads.getAgentAwarenessSnapshot(id).pipe(Effect.map((snapshot) => snapshot.threads[0]));
  const failed = () => Effect.logWarning("Web push event processing failed");

  // Per-event snapshot reads already have spans in ThreadManagement.
  const project = Effect.fnUntraced(function* (id: ThreadId) {
    const source = yield* read(id);
    const now = yield* Clock.currentTimeMillis;
    waitingChildren.delete(id);
    if (!source || suppressed(source, now)) return;
    const wait = waitForUser(source);
    let thread: AgentAwarenessThread = source;
    const visited = new Set<ThreadId>([id]);
    while (!isListedThreadLineage(thread.lineage)) {
      const parentId = thread.lineage.parentThreadId;
      if (!wait || !parentId || visited.has(parentId)) return;
      visited.add(parentId);
      const parent = yield* read(parentId);
      if (!parent || suppressed(parent, now)) return;
      thread = parent;
    }
    const child = thread.id !== source.id;
    if (child) waitingChildren.set(source.id, thread.id);
    const state = projectThreadAwarenessV2({
      environmentId,
      thread,
      project: { title: "" },
      pendingSubagentRequest:
        child && wait
          ? { requestId: wait.id, updatedAt: source.updatedAt, waitsForInput: wait.waitsForInput }
          : null,
    });
    if (!state) return;
    const base = { environmentId, threadId: thread.id, body: thread.title };
    if (state.phase === "waiting_for_approval" || state.phase === "waiting_for_input") {
      if (!wait || wait.at < started) return;
      const kind = wait.waitsForInput ? "input" : "approval";
      return {
        key: `wait:${thread.id.length}:${thread.id}:${wait.id}`,
        alert: { ...base, kind, at: wait.at },
      } as const;
    }
    if (state.phase !== "completed" && state.phase !== "failed") return;
    const at = thread.latestRunCompletedAt?.epochMilliseconds;
    if (!thread.latestRunId || at == null || at < started) return;
    if (state.phase === "completed") {
      if (isSuperAgent({ threadId: thread.id })) {
        const shell = yield* threads.getThreadShell(thread.id);
        if (shell && isSuperAgentFollowUp(shell)) return;
      }
      // A child can resolve while there are no subscriptions and its events are skipped.
      for (const [childId, parentId] of waitingChildren) {
        if (parentId !== id) continue;
        const current = yield* read(childId);
        if (current && !suppressed(current, now) && subagentUserWait(current)) return;
        waitingChildren.delete(childId);
      }
    }
    return {
      key: `run:${id.length}:${id}:${thread.latestRunId}`,
      alert: { ...base, kind: state.phase, at },
    } as const;
  });

  const send = (id: ThreadId, key: string, alert: WebPush.Alert) =>
    Effect.suspend(() => {
      if (seen.has(key)) return Effect.void;
      seen.add(key);
      if (seen.size > 4096) seen.delete(seen.values().next().value!);
      const stillNeeded = project(id).pipe(
        Effect.map((latest) => latest?.key === key),
        Effect.catch(() => failed().pipe(Effect.as(false))),
      );
      return push.notify(alert, stillNeeded).pipe(Effect.forkIn(scope), Effect.asVoid);
    });
  const process = Effect.fnUntraced(function* (id: ThreadId) {
    const result = yield* project(id);
    if (!result || seen.has(result.key)) return;
    const { key, alert } = result;
    if (alert.kind !== "completed") return yield* send(id, key, alert);
    if (pending.has(key)) return;
    pending.add(key);
    yield* Effect.gen(function* () {
      yield* Effect.sleep("5 seconds");
      if (!push.hasSubscriptions()) return;
      const latest = yield* project(id);
      if (latest?.key === key && latest.alert.kind === "completed")
        yield* send(id, key, latest.alert);
    }).pipe(
      Effect.catch(failed),
      Effect.ensuring(Effect.sync(() => pending.delete(key))),
      Effect.forkIn(scope),
    );
  });

  yield* forkParked(
    Stream.runForEach(threads.streamDomainEvents, (event) => {
      if (event.cleanup || !push.hasSubscriptions()) return Effect.void;
      const running = foreground(event);
      switch (event.type) {
        case "thread.deleted":
        case "thread.archived":
        case "thread.settled":
          waitingChildren.delete(event.threadId);
          return Effect.void;
        case "turn-item.updated":
          if (
            !turnItemCanChangeUserWait(event.payload) &&
            (running || !turnItemUpdateCanEndBackgroundWork(event.payload))
          )
            return Effect.void;
          break;
        case "run.created":
        case "run.updated":
        case "runtime-request.updated":
        case "subagent.updated":
        case "provider-thread.updated":
          break;
        default:
          return Effect.void;
      }
      return process(event.threadId).pipe(Effect.catch(failed));
    }).pipe(Effect.catch(failed)),
  );
});

export const start = Effect.fn("WebPushWorker.start")(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  yield* listen(threads, yield* environment.getEnvironmentId, yield* WebPush.WebPush);
});
