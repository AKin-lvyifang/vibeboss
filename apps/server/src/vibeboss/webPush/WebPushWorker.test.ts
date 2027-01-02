import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { superAgentThreadId } from "@t3tools/contracts/vibebossSuperAgent";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { AgentAwarenessThread } from "../../orchestration-v2/ProjectionStore.ts";
import type { Alert } from "./WebPush.ts";
import * as WebPushWorker from "./WebPushWorker.ts";

const parent = ThreadId.make("parent");
const child = ThreadId.make("child");
const env = EnvironmentId.make("local");
const now = DateTime.makeUnsafe(0);
const initial: AgentAwarenessThread = {
  id: parent,
  title: "行程规划",
  projectId: ProjectId.make("project"),
  creationSource: "web",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
  lineage: { rootThreadId: parent, parentThreadId: null, relationshipToParent: null },
  status: "running",
  activityRunStatus: null,
  activeRunId: null,
  latestRunId: RunId.make("first"),
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: [],
  latestRunCompletedAt: null,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  snoozedUntil: null,
  snoozedAt: null,
  hasActionableProposedPlan: false,
};

const harness = Effect.gen(function* () {
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const pulls = yield* Queue.unbounded<void>();
  const alerts: Alert[] = [];
  const stillNeeded: Array<Effect.Effect<boolean>> = [];
  let enabled = true;
  let reads = 0;
  let superAgentShell: OrchestrationV2ThreadShell | null = null;
  const threads = new Map<ThreadId, AgentAwarenessThread>([[parent, initial]]);
  yield* WebPushWorker.listen(
    {
      streamDomainEvents: Stream.fromEffectRepeat(
        Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
      ),
      getAgentAwarenessSnapshot: (id) =>
        Effect.sync(() => {
          reads++;
          const thread = id && threads.get(id);
          return { threads: thread ? [thread] : [] };
        }),
      getThreadShell: () => Effect.sync(() => superAgentShell),
    },
    env,
    {
      hasSubscriptions: () => enabled,
      notify: (alert, needed) =>
        Effect.sync(() => {
          alerts.push(alert);
          if (needed) stillNeeded.push(needed);
        }),
    },
  );
  yield* Queue.take(pulls);
  const emit = Effect.fn(function* (patch: Partial<AgentAwarenessThread>) {
    const threadId = patch.id ?? parent;
    threads.set(threadId, { ...initial, ...patch });
    const occurredAt = yield* DateTime.now;
    yield* Queue.offer(events, {
      id: EventId.make("event-" + reads),
      type: "runtime-request.updated",
      threadId,
      occurredAt,
      payload: {
        id: patch.pendingRuntimeRequest?.id ?? RuntimeRequestId.make("resolved"),
        kind: "command",
        nodeId: NodeId.make("node"),
        providerTurnId: null,
        nativeRequestRef: null,
        status: patch.pendingRuntimeRequest ? "pending" : "resolved",
        responseCapability: { type: "message" },
        createdAt: occurredAt,
        resolvedAt: null,
      },
    });
    yield* Queue.take(pulls);
    yield* Effect.yieldNow;
  });
  return {
    emit,
    alerts,
    stillNeeded,
    threads,
    reads: () => reads,
    askSuperAgent: (
      latestUserAuthoredMessageAt: DateTime.Utc,
      latestRunRequestedAt: DateTime.Utc,
    ) => {
      superAgentShell = {
        id: superAgentThreadId,
        latestUserAuthoredMessageAt,
        latestRunRequestedAt,
      } as OrchestrationV2ThreadShell;
    },
    enable: (value: boolean) => {
      enabled = value;
    },
  };
});

const completed = { status: "completed", latestRunCompletedAt: now } as const;
const approval = {
  id: RuntimeRequestId.make("approval"),
  kind: "command",
  createdAt: now,
} as const;
it.effect(
  "without relay sends distinct waits and failures immediately and confirms completion after five seconds",
  () =>
    Effect.gen(function* () {
      const { emit, alerts } = yield* harness;
      yield* emit({ pendingRuntimeRequest: approval });
      yield* emit({ pendingRuntimeRequest: approval, title: "renamed" });
      yield* emit({ pendingRuntimeRequest: { ...approval, id: RuntimeRequestId.make("second") } });
      yield* emit({
        pendingRuntimeRequest: {
          ...approval,
          id: RuntimeRequestId.make("input"),
          kind: "user_input",
        },
      });
      const failure = {
        ...completed,
        status: "failed" as const,
        latestRunId: RunId.make("failed"),
      };
      yield* emit(failure);
      yield* emit(failure);
      yield* emit(completed);
      yield* emit(completed);
      yield* TestClock.adjust("4999 millis");
      expect(alerts.map((a) => a.kind)).toEqual(["approval", "approval", "input", "failed"]);
      yield* TestClock.adjust("1 millis");
      yield* emit(completed);
      yield* TestClock.adjust("5 seconds");
      expect(alerts.map((a) => a.kind)).toEqual([
        "approval",
        "approval",
        "input",
        "failed",
        "completed",
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "routes nested child waits to the listed thread and distinguishes re-marked background tasks",
  () =>
    Effect.gen(function* () {
      const { emit, alerts, threads } = yield* harness;
      const middle = ThreadId.make("middle");
      threads.set(middle, {
        ...initial,
        id: middle,
        lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent: "subagent" },
      });
      const sub = {
        id: child,
        title: "private child title",
        creationSource: "mcp",
        activityRunStatus: "running",
        lineage: { rootThreadId: parent, parentThreadId: middle, relationshipToParent: "subagent" },
      } as const;
      yield* emit({ ...sub, pendingRuntimeRequest: approval });
      yield* emit({ ...sub, pendingRuntimeRequest: approval });
      const task = {
        taskId: "login",
        kind: "command",
        needsUserAction: true,
        needsUserActionAt: "1970-01-01T00:00:00.000Z",
      } as const;
      yield* emit({ ...sub, pendingBackgroundTasks: [task] });
      yield* emit({ ...sub, pendingBackgroundTasks: [task] });
      yield* emit({
        ...sub,
        pendingBackgroundTasks: [{ ...task, needsUserActionAt: "1970-01-01T00:00:01.000Z" }],
      });
      expect(alerts.map((a) => a.kind)).toEqual(["approval", "input", "input"]);
      for (const alert of alerts)
        expect(alert).toMatchObject({ threadId: parent, environmentId: env, body: initial.title });
    }).pipe(Effect.scoped),
);

it.effect(
  "skips empty subscriptions, historical results on restart, stopped, quiet, closed, snoozed and resumed work",
  () =>
    Effect.gen(function* () {
      yield* TestClock.adjust("10 seconds");
      const { emit, alerts, enable, reads } = yield* harness;
      enable(false);
      yield* emit(completed);
      expect(reads()).toBe(0);
      enable(true);
      yield* emit(completed);
      yield* emit({ pendingRuntimeRequest: approval });
      yield* TestClock.adjust("5 seconds");
      expect(alerts).toEqual([]);
      const current = { ...completed, latestRunCompletedAt: yield* DateTime.now };
      for (const extra of [
        { latestRunStopRequested: true },
        { latestRunQuiet: true },
        { settledOverride: "settled" as const },
        { archivedAt: now },
        { snoozedUntil: DateTime.makeUnsafe(100000) },
      ]) {
        yield* emit({ ...current, ...extra });
        yield* TestClock.adjust("5 seconds");
      }
      yield* emit(current);
      yield* emit({ status: "running" });
      yield* TestClock.adjust("5 seconds");
      expect(alerts).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("stops needing a retry once the request is answered or a new run starts", () =>
  Effect.gen(function* () {
    const { emit, stillNeeded } = yield* harness;
    yield* emit({ pendingRuntimeRequest: approval });
    expect(yield* stillNeeded[0]!).toBe(true);
    yield* emit({ status: "running" });
    expect(yield* stillNeeded[0]!).toBe(false);
    yield* emit(completed);
    yield* TestClock.adjust("5 seconds");
    expect(yield* stillNeeded[1]!).toBe(true);
    yield* emit({ status: "running", latestRunId: RunId.make("next") });
    expect(yield* stillNeeded[1]!).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("pushes a Super Agent reply to the user, not one to a task card notice", () =>
  Effect.gen(function* () {
    const { emit, alerts, askSuperAgent } = yield* harness;
    const reply = Effect.fn(function* (run: string, asked: DateTime.Utc, started: DateTime.Utc) {
      askSuperAgent(asked, started);
      yield* emit({
        ...completed,
        id: superAgentThreadId,
        latestRunId: RunId.make(run),
        latestRunCompletedAt: yield* DateTime.now,
      });
      yield* TestClock.adjust("5 seconds");
    });
    yield* reply("notice", now, DateTime.makeUnsafe(1));
    expect(alerts).toEqual([]);
    yield* reply("question", now, now);
    expect(alerts).toMatchObject([{ kind: "completed", threadId: superAgentThreadId }]);
  }).pipe(Effect.scoped),
);
