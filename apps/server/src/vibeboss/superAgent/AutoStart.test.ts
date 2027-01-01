import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  SUPER_AGENT_METHODS as M,
  DEFAULT_SUPER_AGENT_AUTO_START as defaults,
  type SuperAgentAutoStart,
} from "@t3tools/contracts/vibebossSuperAgent";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as TestClock from "effect/testing/TestClock";
import * as Stream from "effect/Stream";
import * as Fiber from "effect/Fiber";
import * as DateTime from "effect/DateTime";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Actions from "../taskCards/TaskCardActions.ts";
import * as Model from "../taskCards/TaskCardModel.ts";
import * as Store from "../taskCards/TaskCardStore.ts";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AutoStart from "./AutoStart.ts";
import * as Agent from "./SuperAgent.ts";

const env = EnvironmentId.make("A");
const other = EnvironmentId.make("B");
const db = NodeSqliteClient.layer({ filename: ":memory:" });
const at = (time: string) => TestClock.setTime(Date.parse("2027-01-" + time));
const sleeps = TestClock.testClockWith((clock) =>
  Effect.sync(() => clock.stateUnsafe().sleeps.length),
);
const step = {
  id: "merge",
  title: "合并",
  state: "todo" as const,
  gate: "merge" as const,
  ask: true,
  askPinned: true as const,
};
const fixture = Effect.fn("night")(function* (options: Partial<SuperAgentAutoStart> = {}) {
  yield* at("01T22:59:00");
  yield* ensureVibeBossSchema();
  const store = yield* Store.make;
  const agent = yield* Agent.make(store);
  const config = { ...defaults, enabled: true, ...options };
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* agent.update((s) => ({
    ...s,
    host: { environmentId: env, label: "A", epoch: 1, claimedAt: now },
    autoStart: config,
  }));
  const sent: Actions.Message[] = [],
    attempts: string[] = [];
  const refreshed: string[] = [];
  const checkedAt = new Map<string, string>();
  const quota = new Map<string, number[]>();
  const fail = new Set<string>();
  const failedMessages = new Set<string>();
  const io: Actions.Ports = {
    environmentId: env,
    prepare: (c, id, _provider, automatic) =>
      Effect.gen(function* () {
        if (automatic) refreshed.push(c.id);
        return {
          threadId: ThreadId.make("lead-" + id),
          lead: { running: true, providerInstanceId: ProviderInstanceId.make(c.id) },
          usageLimits: {
            checkedAt: checkedAt.get(c.id) ?? (yield* Actions.now),
            ...(c.id === "first" ? { zeroSpendCap: true } : {}),
            windows: (quota.get(c.id) ?? [10]).map((usedPercent, i) => ({
              id: String(i),
              label: String(i),
              kind: "weekly" as const,
              usedPercent,
            })),
          },
          create: Effect.sync(() => {
            attempts.push(c.id);
          }).pipe(
            Effect.andThen(() =>
              fail.has(c.id) ? Effect.fail(Actions.error("failed", "项目不可用")) : Effect.void,
            ),
          ),
        };
      }),
    send: (m) =>
      failedMessages.has(m.threadId)
        ? Effect.fail(Actions.error("unreachable", "无法发送"))
        : Effect.sync(() => {
            sent.push(m);
          }),
    record: () => Effect.void,
    stop: () => Effect.void,
    origin: () => Effect.succeed({ messages: [] }),
    projects: Effect.succeed([]),
    superThread: Effect.succeed(null),
  };
  const executor = yield* Actions.make(store, io);
  const host = {
    agent,
    store,
    local: { environmentId: env },
    admission: (yield* Semaphore.make(1)).withPermits(1),
  };
  const change = (
    id: string,
    f: (c: Model.State, at: string) => Model.State | ReturnType<typeof Model.invalid>,
  ) => store.change({ kind: "test", input: { id } }, f);
  const move = (id: string, to: Model.Move) => change(id, (c, t) => Model.move(c, to, t));
  const add = Effect.fn("add")(function* (
    id: string,
    priority: "high" | "medium" | "low" = "medium",
    later = true,
  ) {
    const c = yield* store.create({
      id,
      title: id,
      description: "核对文档",
      kind: "feature",
      size: "medium",
      origin: "superAgent",
      stage: "idea",
      projectId: ProjectId.make(id),
      projectTitle: "Docs",
      idea: { priority, priorityPinned: true, findings: [], mentionedAt: now },
    });
    return later ? yield* move(id, "later") : c;
  });
  const ask = (id: string) =>
    change(id, (c, t) => ({
      ...c,
      stage: "active",
      waiting: null,
      ask: { id, gate: "question", question: "继续吗", options: [], askedAt: t },
    }));
  const tick = AutoStart.tick(host, executor);
  const start = AutoStart.start(host, executor).pipe(Effect.asVoid);
  return {
    agent,
    config,
    host,
    store,
    io,
    executor,
    change,
    add,
    move,
    ask,
    sent,
    quota,
    refreshed,
    checkedAt,
    fail,
    failedMessages,
    attempts,
    start,
    tick,
  };
});

it.effect("S5c 1: off has no timer over a day, turning it off cancels the next wake-up", () =>
  Effect.gen(function* () {
    const f = yield* fixture({ enabled: false });
    yield* f.add("later");
    yield* f.start;
    yield* TestClock.adjust("24 hours");
    expect(yield* sleeps).toBe(0);
    expect(f.sent).toHaveLength(0);
    yield* f.agent.handlers[M.vibebossSuperAgentConfigure]({
      autoStart: { ...f.config, enabled: true },
    });
    yield* TestClock.adjust("1 second");
    expect(yield* sleeps).toBe(1);
    yield* f.agent.handlers[M.vibebossSuperAgentConfigure]({ autoStart: f.config });
    yield* TestClock.adjust("1 second");
    expect(yield* sleeps).toBe(0);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "S5c 2: local 23:00 to 07:00, priority then time in queue, top up only available slots",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.add("low", "low");
      yield* f.add("older", "high");
      yield* TestClock.adjust("1 second");
      yield* f.add("newer", "high");
      yield* f.change("older", (c) => ({ ...c, steps: [step] }));
      f.quota.set("newer", []);
      f.quota.set("low", []);
      yield* f.start;
      yield* TestClock.adjust("58 seconds");
      expect(f.sent).toHaveLength(0);
      yield* TestClock.adjust("1 second");
      expect(f.attempts).toEqual(["older"]);
      expect(f.sent[0]?.text).toContain("核对文档");
      expect(f.sent[0]?.text.endsWith("23:00 自动开始，之前确认过要做。")).toBe(true);
      expect(Model.toCard(yield* f.store.get("older"))).toMatchObject({
        autoStarted: true,
        steps: [step],
        grants: [],
      });
      f.quota.clear();
      yield* TestClock.adjust("1 hour");
      expect(f.attempts).toEqual(["older", "newer"]);
      yield* TestClock.adjust("6 hours");
      expect(f.attempts).toHaveLength(2);
      yield* f.move("older", "later");
      yield* TestClock.adjust("1 hour");
      expect(f.attempts).toHaveLength(2);
    }).pipe(Effect.provide(db)),
);

it.effect(
  "S5c 2b: step reports clear the badge only, questions count, waiting frees a slot, resume reclaims it",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({ maxAtOnce: 1 });
      yield* f.add("one", "high");
      yield* f.add("two", "low");
      yield* at("01T23:10:00");
      yield* f.tick;
      yield* f.change("one", (c) => ({ ...c, steps: [step] }));
      expect((yield* f.store.get("one")).autoStarted).toBeUndefined();
      yield* f.ask("one");
      yield* at("02T00:00:00");
      yield* f.tick;
      expect(f.attempts).toEqual(["one"]);
      yield* f.move("one", "later");
      yield* at("02T01:00:00");
      yield* f.tick;
      expect(f.attempts).toEqual(["one", "two"]);
      yield* f.change("two", (c) => ({ ...c, steps: [{ ...step, state: "doing" }] }));
      expect((yield* f.store.get("two")).autoStarted).toBeUndefined();
      yield* f.move("two", "later");
      yield* f.move("one", "resume");
      yield* f.add("three");
      yield* at("02T02:00:00");
      yield* f.tick;
      expect(f.attempts).toEqual(["one", "two"]);
      for (const reason of ["hold", "time", "user", "paused"] as const) {
        yield* f.change("one", (c) => ({
          ...c,
          stage: "waiting",
          waiting: { reason, autoStart: false },
        }));
        expect(AutoStart.summary(yield* f.store.list(undefined)).running).toBe(0);
      }
    }).pipe(Effect.provide(db)),
);

it.effect("S5c 3: pause above the configured count and allow exactly that many next hour", () =>
  Effect.gen(function* () {
    const f = yield* fixture({ pauseWhenWaitingForUser: 3 });
    for (const id of ["a", "b", "c", "d"]) {
      yield* f.add(id);
      yield* f.ask(id);
    }
    yield* f.add("queued");
    yield* at("01T23:00:00");
    yield* f.tick;
    expect(f.sent).toHaveLength(0);
    yield* f.change("a", (c) => ({ ...c, ask: null }));
    yield* at("02T00:00:00");
    yield* f.tick;
    expect(f.attempts).toEqual(["queued"]);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "S5c 4: a 19% window or missing quota skips that lead, another with exactly 20% can start",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.quota.set("low", [10, 81]);
      f.quota.set("unknown", []);
      f.quota.set("ok", [80, 5]);
      yield* f.add("low", "high");
      yield* f.add("unknown", "high");
      yield* f.add("ok", "low");
      yield* at("01T23:10:00");
      yield* f.tick;
      expect(f.attempts).toEqual(["ok"]);
      expect(f.sent[0]?.text).toContain("23:10 自动开始");
      expect((yield* f.store.get("low")).waiting?.autoStart).toBe(true);
    }).pipe(Effect.provide(db)),
);

it.effect("S5c 5: restart in the same hour reuses the durable per-card request", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* f.add("once");
    yield* at("01T23:00:00");
    yield* f.tick;
    const store = yield* Store.make;
    const agent = yield* Agent.make(store);
    const executor = yield* Actions.make(store, f.io);
    yield* f.move("once", "recall");
    yield* f.move("once", "later");
    yield* at("01T23:59:00");
    yield* AutoStart.tick({ ...f.host, agent, store }, executor);
    expect(f.sent).toHaveLength(1);
    expect((yield* store.get("once")).stage).toBe("waiting");
  }).pipe(Effect.provide(db)),
);

it.effect("S5c 6: only the current certain host runs, including after a handover", () =>
  Effect.gen(function* () {
    const f = yield* fixture();
    yield* f.add("before");
    yield* at("01T23:00:00");
    yield* f.agent.update((s) => ({ ...s, hostUncertain: true }));
    yield* f.tick;
    expect(f.sent).toHaveLength(0);
    yield* f.agent.update((s) => ({ ...s, hostUncertain: false }));
    yield* f.tick;
    expect(f.sent).toHaveLength(1);
    yield* f.add("after");
    yield* f.agent.update((s) => ({
      ...s,
      host: { ...s.host!, environmentId: other, epoch: 2 },
      hostUncertain: true,
    }));
    const newer = AutoStart.tick({ ...f.host, local: { environmentId: other } }, f.executor);
    yield* at("02T00:00:00");
    yield* f.tick;
    yield* newer;
    expect(f.sent).toHaveLength(1);
    yield* f.agent.update((s) => ({ ...s, hostUncertain: false }));
    yield* f.tick;
    expect(f.sent).toHaveLength(1);
    yield* newer;
    expect(f.attempts).toEqual(["before", "after"]);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "S5c 8: prepare or send failure remains waiting with a reason, no replay until next night",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.add("bad");
      yield* f.add("no-send");
      f.fail.add("bad");
      f.failedMessages.add("lead-card:no-send:1");
      yield* at("01T23:00:00");
      yield* f.tick;
      for (const id of ["bad", "no-send"]) {
        expect(yield* f.store.get(id)).toMatchObject({
          stage: "waiting",
          waiting: { autoStart: true, note: id === "bad" ? "项目不可用" : "无法发送" },
        });
      }
      expect((yield* f.store.recover()).deliveries).toHaveLength(0);
      f.fail.clear();
      f.failedMessages.clear();
      yield* at("02T06:00:00");
      yield* f.tick;
      expect(f.attempts).toHaveLength(2);
      expect(f.sent).toHaveLength(0);
      yield* at("02T23:00:00");
      yield* f.tick;
      expect(f.sent).toHaveLength(2);
      expect(f.attempts).toHaveLength(3);
    }).pipe(Effect.provide(db)),
);

it.effect(
  "S5c 9: only explicit later is eligible, never idea, pause, hold, timed or restored cards",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({ maxAtOnce: 3 });
      yield* f.add("idea", "high", false);
      yield* f.add("paused");
      yield* f.change("paused", (c) => ({ ...c, stage: "active", waiting: null }));
      yield* f.move("paused", "later");
      for (const reason of ["hold", "time"] as const) {
        yield* f.add(reason);
        yield* f.change(reason, (c) => ({ ...c, waiting: { reason, autoStart: false } }));
      }
      yield* f.add("restored");
      yield* f.move("restored", "drop");
      yield* f.move("restored", "restore");
      yield* f.add("yes", "low");
      yield* at("01T23:00:00");
      yield* f.tick;
      expect(f.attempts).toEqual(["yes"]);
    }).pipe(Effect.provide(db)),
);

it.effect(
  "S5c 10: settings configure persists and the scheduled-task subscription follows both changes",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({ enabled: false });
      const follow = yield* f.agent.handlers[M.vibebossSuperAgentSubscribe]().pipe(
        Stream.map((s) => s.autoStart),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* TestClock.adjust("1 second");
      const next = { ...f.config, enabled: true, fromHour: 1, toHour: 3, maxAtOnce: 3 as const };
      yield* f.agent.handlers[M.vibebossSuperAgentConfigure]({ autoStart: next });
      expect((yield* (yield* Agent.make(f.store)).state).autoStart).toEqual(next);
      yield* TestClock.adjust("1 second");
      yield* f.agent.handlers[M.vibebossSuperAgentConfigure]({ autoStart: f.config });
      expect(yield* Fiber.join(follow)).toEqual([f.config, next, f.config]);
    }).pipe(Effect.provide(db)),
);

it.effect(
  "S5c 2c: one check fills all slots, manual tasks and zero extra-spend caps do not consume them",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const manual = yield* f.add("manual");
      yield* f.executor.dispatch(manual, "by-user");
      expect(f.sent[0]?.text).not.toContain("自动开始");
      yield* f.add("low", "low");
      yield* f.add("mid", "medium");
      yield* f.add("first", "high");
      yield* at("01T23:00:00");
      yield* f.tick;
      expect(f.attempts).toEqual(["manual", "first", "mid"]);
      yield* f.change("first", (c, t) => ({ ...c, stage: "done", finishedAt: t }));
      yield* at("02T00:00:00");
      yield* f.tick;
      expect(f.attempts).toEqual(["manual", "first", "mid", "low"]);
    }).pipe(Effect.provide(db)),
);

it.effect(
  "R41 7: skip yesterday and 301s-old snapshots, allow 300s, refresh only queued leads",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({ maxAtOnce: 1 });
      yield* f.executor.dispatch(yield* f.add("manual"), "by-user");
      yield* at("01T23:00:00");
      yield* f.tick;
      expect(f.refreshed).toEqual([]);
      yield* f.add("yesterday", "high");
      yield* f.add("tooOld", "high");
      yield* f.add("exact", "medium");
      yield* f.add("later", "low");
      yield* at("02T00:00:00");
      f.checkedAt.set("yesterday", "2026-12-31T12:00:00");
      f.checkedAt.set("tooOld", "2027-01-01T23:54:59");
      f.checkedAt.set("exact", "2027-01-01T23:55:00");
      yield* f.tick;
      expect(f.attempts).toEqual(["manual", "exact"]);
      expect(f.refreshed.toSorted()).toEqual(["exact", "tooOld", "yesterday"]);
      expect((yield* f.store.get("yesterday")).waiting?.autoStart).toBe(true);
    }).pipe(Effect.provide(db)),
);

it.effect(
  "R41 7: one round asks a provider for its usage once, however many tasks wait on it",
  () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const refresh = AutoStart.refreshUsageOnce((id: string) =>
        Effect.sync(() => {
          asked.push(id);
        }),
      );
      yield* at("01T23:00:00");
      for (const id of ["cursor", "cursor", "claude", "cursor"]) yield* refresh(id);
      expect(asked).toEqual(["cursor", "claude"]);
      yield* at("02T00:00:00");
      yield* refresh("cursor");
      expect(asked).toEqual(["cursor", "claude", "cursor"]);
    }),
);
