import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { EnvironmentId, ProjectId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Actions from "./TaskCardActions.ts";
import * as Tools from "./TaskCardTools.ts";
import * as Store from "./TaskCardStore.ts";
import * as Model from "./TaskCardModel.ts";
import * as Progress from "./TaskCardProgress.ts";
const db = NodeSqliteClient.layer({ filename: ":memory:" });
const threadId = ThreadId.make("lead"),
  projectId = ProjectId.make("project"),
  runId = RunId.make("run1");
const caller = { threadId, projectId, runId, role: "lead" as const, title: "Build" };
const fixture = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const store = yield* Store.make;
  const sent: Actions.Message[] = [];
  const io: Actions.Ports = {
    environmentId: EnvironmentId.make("local"),
    projects: Effect.succeed([]),
    origin: () => Effect.succeed({ messages: [] }),
    superThread: Effect.succeed(ThreadId.make("host")),
    prepare: () => Effect.succeed({ threadId, create: Effect.void }),
    record: () => Effect.void,
    stop: () => Effect.void,
    send: (m) =>
      Effect.sync(() => {
        sent.push(m);
      }),
  };
  const ops = yield* Actions.make(store, io);
  const api = Tools.make(store, ops, io);
  const live: Progress.Activity = {};
  const flow = Progress.make(store, ops, () => Effect.succeed(live));
  const setup = Effect.gen(function* () {
    const c = yield* store.create({
      id: "a",
      title: "Build",
      description: "Build",
      leadThreadId: threadId,
      stage: "active",
      origin: "lead",
      followed: false,
      projectId,
      projectTitle: "Test",
      size: "small",
      kind: "feature",
    });
    yield* api.update(caller, {
      steps: [{ title: "开发" }, { title: "测试" }],
      expectedRevision: c.revision,
      size: "small",
    });
  });
  const event = (type: string, payload: object) =>
    flow.observe({ type, threadId, payload } as OrchestrationV2DomainEvent);
  const commit = (id = "c", exitCode = 0) =>
    event("turn-item.updated", {
      id,
      type: "command_execution",
      status: "completed",
      runId,
      input: "git commit -m '修复上传'",
      exitCode,
    });
  const end = (id = "run1", status = "completed", message = "user") =>
    event("run.updated", { id, status, userMessageId: message });
  const task = (id: string, status: string) =>
    event("subagent.updated", { id, status, threadId, origin: "app_owned", result: "测试中断" });
  const bind = (taskId: string) => api.attach(caller, { step: "s1" }, { taskId });
  const stop = (message = "Stopped by user") =>
    event("turn-item.updated", { id: "s", type: "run_interrupt_request", message });
  const note = (id: string, user = true, taskIds: readonly string[] = []) =>
    flow.note(threadId, id, user, taskIds);
  return {
    setup,
    live,
    flow,
    api,
    ops,
    store,
    sent,
    event,
    commit,
    end,
    task,
    bind,
    stop,
    note,
    read: store.get("a"),
  };
});
it.effect("batches successful commits, waits for turn end and stops asking after a finish", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    yield* f.commit("bad", 1);
    expect((yield* f.read).unrecorded).toBeUndefined();
    yield* f.commit();
    yield* f.commit("second");
    expect(f.sent).toHaveLength(0);
    expect((yield* f.read).unrecorded).toContain("修复上传");
    yield* f.end();
    yield* f.end();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]?.text).toMatch(/#1.*第1步.*修复上传.*finish.*progress.*notThisCard/u);
    yield* f.api.update(caller, { finish: [{ step: "s1" }] });
    yield* f.end("next");
    expect((yield* f.read).unrecorded).toBeUndefined();
    expect(f.sent).toHaveLength(1);
  }).pipe(Effect.provide(db)),
);
it.effect(
  "rechecks on task settlement, queue and question changes and never chases its own reminder",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup;
      yield* f.bind("one");
      yield* f.commit();
      yield* f.end();
      expect(f.sent).toHaveLength(0);
      yield* f.task("one", "completed");
      expect(f.sent).toHaveLength(1);
      yield* f.end("probe", "completed", f.sent[0]!.id);
      expect(yield* f.note("background", false)).toBe("");
      expect(yield* f.note("owner")).toContain("#1");
      expect(yield* f.note("owner2")).toBe("");
      yield* f.api.update(caller, { progress: { state: "working", note: "一半" } });
      expect((yield* f.read).unrecorded).toBeUndefined();
      yield* f.flow.work(threadId, "pr:3", "新建 PR #3", runId);
      f.live.queued = true;
      yield* f.end();
      expect(f.sent).toHaveLength(1);
      f.live.queued = false;
      f.live.question = true;
      yield* f.end("queued", "cancelled");
      expect(f.sent).toHaveLength(1);
      f.live.question = false;
      yield* f.event("runtime-request.updated", { status: "answered" });
      expect(f.sent).toHaveLength(2);
      yield* f.api.update(caller, { progress: { state: "notThisCard", note: "另一件事" } });
      expect((yield* f.read).unrecorded).toBeUndefined();
    }).pipe(Effect.provide(db)),
);
it.effect("ticks only a successful commit for one unambiguous ordinary remaining step", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    yield* f.commit();
    yield* f.api.update(caller, { finish: [{ step: "s1" }] });
    yield* f.end();
    expect(f.sent).toHaveLength(0);
    yield* f.commit("bad", 1);
    expect(Model.currentStep((yield* f.read).steps)?.id).toBe("s2");
    yield* f.api.update(caller, { reason: "正在测试" });
    yield* f.commit("ok");
    yield* f.commit("ok");
    expect((yield* f.read).reason).toBeUndefined();
    yield* f.end();
    expect(Model.toCard(yield* f.read).stepsDone).toBe(2);
    expect(f.sent[0]?.text).toContain("report");
    for (const provisional of [true, false]) {
      yield* f.store.change({ kind: "seed", input: { id: "a" } }, (s) => ({
        ...s,
        provisional,
        steps: [
          {
            id: "s3",
            state: "todo",
            title: "合并",
            ask: false,
            ...(!provisional ? { gate: "merge" as const } : {}),
          },
        ],
      }));
      yield* f.commit("guard" + provisional);
      expect(Model.currentStep((yield* f.read).steps)?.id).toBe("s3");
    }
  }).pipe(Effect.provide(db)),
);
it.effect(
  "pauses only on a user stop and resumes as the user, including a stop after an idle lead turn",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup;
      yield* f.end();
      yield* f.stop("Stopped for task card #2");
      expect((yield* f.read).stage).toBe("active");
      yield* f.api.update(caller, { reason: "等待回复" });
      yield* f.stop();
      expect(yield* f.read).toMatchObject({
        stage: "waiting",
        waiting: { reason: "paused", note: "等待回复" },
      });
      yield* f.note("next");
      expect((yield* f.read).stage).toBe("waiting");
      yield* f.ops.card({ kind: "resume", requestId: "go", cardId: "a", input: { to: "resume" } });
      expect((yield* f.read).stage).toBe("active");
      expect(f.sent[0]).toMatchObject({ user: true, releaseQueue: true });
      yield* f.stop("Force stopped by user");
      yield* f.bind("other");
      expect((yield* f.read).stage).toBe("active");
      yield* f.stop();
      yield* f.api.update(caller, { start: ["s1"] });
      expect((yield* f.read).stage).toBe("active");
      yield* f.api.update(caller, { ask: { question: "同意吗" } });
      yield* f.stop();
      expect((yield* f.read).ask?.question).toBe("同意吗");
      expect((yield* f.read).stage).toBe("active");
    }).pipe(Effect.provide(db)),
);
it.effect(
  "reminds once on a stopped assignment or three owner turns, skipping intervening deliveries",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup;
      yield* f.bind("one");
      yield* f.task("one", "cancelled");
      expect((yield* f.read).stage).toBe("active");
      expect(yield* f.note("one")).toMatch(/#1.*第1步/u);
      expect(yield* f.note("delivery", false)).toBe("");
      expect(yield* f.note("two")).toBe("");
      expect(yield* f.note("three")).toContain("#1");
      expect(yield* f.note("four")).toBe("");
      yield* f.api.update(caller, { start: ["s1"] });
      expect(yield* f.note("five")).toBe("");
      yield* f.bind("two");
      yield* f.task("two", "cancelled");
      yield* f.api.update(caller, { progress: { state: "working", note: "改了" } });
      expect(yield* f.note("six")).toBe("");
    }).pipe(Effect.provide(db)),
);
it.effect.each([0, 1, 2] as const)(
  "shares a bounded retry count for one step with retries=%i",
  (retries) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup;
      yield* f.store.saveSettings({ kind: "retries", retries });
      for (let i = 0; i <= retries; i++) {
        const id = "t" + i;
        yield* f.bind(id);
        yield* f.task(id, "failed");
        yield* f.task(id, "failed");
        if (i < retries) {
          expect(yield* f.note("failure" + i, false, [id])).toContain(
            "还剩 " + (retries - i) + " 次",
          );
          expect((yield* f.read).ask).toBeNull();
        }
      }
      expect(Model.toCard(yield* f.read)).toMatchObject({
        status: "error",
        ask: { options: [{ id: "retry" }, { id: "stop" }] },
      });
      expect(f.sent).toHaveLength(0);
    }).pipe(Effect.provide(db)),
);
it.effect(
  "uses the same budget for lead failures, resets at step completion and defers to quota recovery",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup;
      f.live.quota = true;
      yield* f.end("quota", "failed");
      expect(f.sent).toHaveLength(0);
      f.live.quota = false;
      f.live.error = "出错了";
      yield* f.end("f1", "failed");
      yield* f.end("f1", "failed");
      expect(f.sent).toHaveLength(1);
      expect(f.sent[0]?.text).toContain("上一轮中断了，接着做");
      yield* f.api.update(caller, { finish: [{ step: "s1" }] });
      yield* f.end("f2", "failed");
      expect(f.sent).toHaveLength(2);
      yield* f.end("f3", "failed");
      expect(Model.toCard(yield* f.read)).toMatchObject({ status: "error", statusLine: "出错了" });
    }).pipe(Effect.provide(db)),
);
it.effect("leaves uncarded threads untouched and keeps the original idea number on dispatch", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.store.choose(threadId, "declined");
    yield* f.commit();
    yield* f.end("r", "failed");
    yield* f.task("none", "cancelled");
    yield* f.stop();
    expect(yield* f.note("next")).toBe("");
    expect(f.sent).toHaveLength(0);
    expect(yield* f.store.list(threadId)).toHaveLength(0);
    const idea = yield* f.store.create({
      id: "idea",
      origin: "superAgent",
      stage: "idea",
      title: "做",
      description: "做",
      projectTitle: "Test",
      projectId,
      kind: "feature",
      size: "small",
    });
    const card = yield* f.ops.dispatch(idea, "dispatch");
    expect(card.id).toBe(idea.id);
    expect(card.number).toBe(idea.number);
  }).pipe(Effect.provide(db)),
);

it.effect("separate steps keep independent retry budgets and replanning resets them", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    yield* f.bind("first");
    yield* f.task("first", "failed");
    yield* f.api.attach(caller, { step: "s2" }, { taskId: "second" });
    yield* f.task("second", "failed");
    expect((yield* f.read).ask).toBeNull();
    yield* f.bind("again");
    yield* f.task("again", "failed");
    const failed = yield* f.read;
    expect(failed.ask?.gate).toBe("error");
    yield* f.api.update(caller, {
      expectedRevision: failed.revision,
      size: "small",
      steps: [
        { id: "s1", title: "开发" },
        { id: "s2", title: "测试" },
      ],
    });
    yield* f.bind("retry");
    yield* f.task("retry", "failed");
    expect((yield* f.read).ask).toBeNull();
  }).pipe(Effect.provide(db)),
);

it.effect("delivers the next step once when a merge arrives during another turn", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    f.live.active = true;
    yield* f.store.change({ kind: "prSync", input: { id: "a" } }, (c) => ({
      ...c,
      meta: {
        ...c.meta,
        wake: {
          kind: "merge",
          eventId: "1",
          text: "#1 的 PR #48 已合并，请接着做下一步「部署」。",
        },
      },
    }));
    yield* f.flow.check(threadId);
    expect(f.sent).toHaveLength(0);
    f.live.active = false;
    yield* f.end();
    yield* f.end();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]?.text).toContain("部署");
  }).pipe(Effect.provide(db)),
);

const report = { outcome: "已交付", done: "完成文档", verified: "已检查" };
const finish = [{ step: "s1" }, { step: "s2" }];
it.effect("closes reported work without state done and sends one notification", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    yield* f.store.change({ kind: "follow", input: { id: "a" } }, (s) => ({
      ...s,
      followed: true,
    }));
    yield* f.api.update(caller, { finish, report, qa: { verdict: "passed", selfChecked: true } });
    expect(yield* f.read).toMatchObject({
      stage: "done",
      finishedAt: expect.any(String),
      unread: true,
    });
    expect(f.sent.map((m) => m.text)).toEqual(["任务有变化：#1 已完成"]);
  }).pipe(Effect.provide(db)),
);
it.effect("waits for the last running assignment and accepts a report without QA", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    yield* f.bind("last");
    yield* f.store.change({ kind: "follow", input: { id: "a" } }, (s) => ({
      ...s,
      followed: true,
    }));
    yield* f.api.update(caller, { finish, report });
    expect((yield* f.read).stage).toBe("active");
    yield* f.task("last", "completed");
    yield* f.task("last", "completed");
    expect((yield* f.read).stage).toBe("done");
    expect(f.sent.map((m) => m.text)).toEqual(["任务有变化：#1 已完成"]);
  }).pipe(Effect.provide(db)),
);
it.effect(
  "asks once for a missing report, lets the lead ask and never marks it done on its own",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup;
      yield* f.api.update(caller, { finish });
      expect(f.sent).toHaveLength(0);
      yield* f.end();
      yield* f.end();
      expect(f.sent.map((m) => m.text)).toEqual([
        "#1 步骤都做完了，确实做完就填 report，还要用户决定就用 ask。",
      ]);
      yield* f.end("probe", "completed", f.sent[0]!.id);
      yield* f.end("later");
      expect((yield* f.read).stage).toBe("active");
      expect(f.sent).toHaveLength(1);
      yield* f.api.update(caller, { ask: { question: "需要发版吗" }, report });
      expect((yield* f.read).stage).toBe("active");
    }).pipe(Effect.provide(db)),
);
it.effect(
  "numbers the initial plan even if the lead supplies IDs, rejecting foreign IDs on edits",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const c = yield* f.store.create({
        id: "a",
        title: "Build",
        description: "Build",
        leadThreadId: threadId,
        stage: "active",
        origin: "lead",
        projectId,
        projectTitle: "Test",
        size: "small",
        kind: "feature",
      });
      const draft = {
        steps: [{ id: "s8", title: "阶段", children: [{ id: "s7", title: "开发" }] }],
        size: "small" as const,
      };
      yield* f.api.update(caller, { ...draft, expectedRevision: c.revision });
      const card = yield* f.read;
      expect(card.steps).toMatchObject([{ id: "s1", children: [{ id: "s2" }] }]);
      expect(
        (yield* Effect.flip(f.api.update(caller, { ...draft, expectedRevision: card.revision })))
          .code,
      ).toBe("invalid_action");
    }).pipe(Effect.provide(db)),
);
it.effect("finish wins when both start and finish name one step", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    yield* f.api.update(caller, { start: ["s1"], finish: [{ step: "s1" }] });
    expect((yield* f.read).steps[0]?.state).toBe("done");
  }).pipe(Effect.provide(db)),
);
it.effect.each(["question", "report"] as const)("resumes after Stop on only a %s", (what) =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    yield* f.store.change({ kind: "follow", input: { id: "a" } }, (s) => ({
      ...s,
      followed: true,
    }));
    if (what === "report") yield* f.api.update(caller, { finish });
    yield* f.api.update(caller, { reason: "已准备" });
    yield* f.stop();
    expect((yield* f.read).stage).toBe("waiting");
    yield* f.api.update(
      caller,
      what === "report" ? { report } : { ask: { question: "需要调整吗" } },
    );
    const c = yield* f.read;
    expect(Model.toCard(c).status).toBe(what === "report" ? "done" : "confirm");
    expect(c.waiting).toBeNull();
    if (what === "question") expect(c.reason).toBe("已准备");
    expect(f.sent.at(-1)?.text).toContain(what === "report" ? "已完成" : "等用户确认");
  }).pipe(Effect.provide(db)),
);
