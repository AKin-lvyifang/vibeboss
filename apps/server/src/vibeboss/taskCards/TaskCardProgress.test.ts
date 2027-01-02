import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { EnvironmentId, ProjectId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import { hostHere } from "../superAgent/CardNotices.testkit.ts";
import { COMPLETION_REMINDER } from "../superAgent/SuperAgentText.ts";
import * as Actions from "./TaskCardActions.ts";
import * as Tools from "./TaskCardTools.ts";
import * as Store from "./TaskCardStore.ts";
import * as Model from "./TaskCardModel.ts";
import * as Progress from "./TaskCardProgress.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { layerMemory } from "../../persistence/Sqlite.ts";
import * as Stats from "./TaskCardStats.ts";
const db = NodeSqliteClient.layer({ filename: ":memory:" });
const threadId = ThreadId.make("lead"),
  projectId = ProjectId.make("project"),
  runId = RunId.make("run1");
const caller = { threadId, projectId, runId, role: "lead" as const, title: "Build" };
const fixture = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const store = yield* Store.make;
  const sent: Actions.Message[] = [];
  const versions: { threadId: ThreadId; versionId: string; label: string }[] = [];
  const io: Actions.Ports = {
    versions: () => Effect.succeed(versions),
    environmentId: EnvironmentId.make("local"),
    projects: Effect.succeed([]),
    origin: () => Effect.succeed({ messages: [] }),
    prepare: () => Effect.succeed({ threadId, create: Effect.void }),
    record: () => Effect.void,
    stop: () => Effect.void,
    send: (m) =>
      Effect.sync(() => {
        sent.push(m);
      }),
  };
  const ops = yield* Actions.make(store, io);
  yield* hostHere(store, io, ops);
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
  const event = (type: string, payload: object, target = threadId) =>
    flow.observe({ type, threadId: target, payload } as OrchestrationV2DomainEvent);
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
    versions,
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
it.effect("keeps the latest assignment per step on the card and counts every delegation", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    const child = ThreadId.make("dev");
    const name = "@backend：开发 · 网络出口统一";
    const bind = (taskId: string, brief: string) =>
      f.api.attach(
        caller,
        { step: "s1" },
        { taskId, threadId: child, brief, ...(taskId === "a1" ? { name } : {}) },
      );
    const card = f.read.pipe(Effect.map(Model.toCard));
    yield* bind("a1", "统一出口");
    expect((yield* card).roles).toMatchObject([
      { name: "backend", brief: "统一出口", state: "running" },
    ]);
    const agent = { driver: "codex", providerInstanceId: "dev-profile", model: "actual" };
    const update = f.event("subagent.updated", {
      id: "a1",
      origin: "app_owned",
      status: "running",
      ...agent,
      model: "requested",
      executedModel: "actual",
    });
    yield* update;
    const assigned = yield* card;
    expect(assigned.roles).toMatchObject([{ ...agent, name: "backend", brief: "统一出口" }]);
    const plan = (steps: string[]) =>
      f.event(
        "plan.updated",
        { kind: "todo_list", steps: steps.map((status) => ({ status })) },
        child,
      );
    yield* update;
    yield* plan([]);
    expect((yield* card).revision).toBe(assigned.revision);
    const list = ["completed", "running", "pending", "pending"];
    yield* plan(["running", "pending", "pending", "pending"]);
    expect((yield* card).roles[0]).toMatchObject({ planDone: 0, planTotal: 4 });
    yield* plan(list);
    const row = { ...agent, name: "backend", planDone: 1, planTotal: 4 };
    const planned = yield* card;
    expect(planned.roles).toMatchObject([{ ...row, brief: "统一出口" }]);
    yield* plan(list);
    expect((yield* card).revision).toBe(planned.revision);
    yield* bind("a2", "核查两条线路");
    const follow = yield* card;
    expect(follow.roles).toMatchObject([
      { ...agent, name: "backend", brief: "核查两条线路", taskId: "a2", state: "running" },
    ]);
    expect([follow.roles[0]?.planDone, follow.roles[0]?.planTotal]).toEqual([undefined, undefined]);
    expect(Model.summary(follow).working.filter((w) => !w.lead)).toEqual([
      { name: "backend", doing: "核查两条线路" },
    ]);
    yield* f.task("a1", "completed");
    expect((yield* card).roles[0]?.state).toBe("running");
    yield* f.task("a2", "completed");
    expect((yield* card).roles).toMatchObject([
      { ...agent, name: "backend", brief: "核查两条线路", state: "done" },
    ]);
    expect(Model.summary(yield* card).working.some((w) => w.name === "backend")).toBe(false);
    yield* f.api.attach(caller, { step: "s1" }, { name: "联调: 复查", taskId: "b" });
    expect((yield* card).roles[1]).toMatchObject({ name: "联调: 复查", brief: "复查" });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_subagents
      (subagent_id,thread_id,parent_node_id,provider,driver,child_thread_id,origin,status,started_at,updated_at,payload_json)
      SELECT task_id,'lead','node','codex','codex',thread_id,'app_owned','completed',created_at,created_at,
        json_object('title',CASE WHEN task_id='b' THEN '联调: 复查' ELSE ${name} END)
      FROM vibeboss_task_card_threads WHERE role!='lead'`;
    const stats = yield* Stats.make;
    expect((yield* stats({ days: 7, utcOffsetMinutes: 480 })).roles).toMatchObject([
      { name: "backend", assigned: 2, threads: 1 },
      { name: "other", assigned: 1 },
    ]);
  }).pipe(Effect.provide(layerMemory)),
);
it.effect("tracks a remote agent's actual model even when its state is unchanged", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    const child = ThreadId.make("peer-child");
    yield* f.api.attach(
      caller,
      { step: "s1" },
      {
        taskId: "remote",
        threadId: child,
        environmentId: EnvironmentId.make("peer"),
        name: "@QA：两块屏各展开 3 次",
      },
    );
    const agent = { driver: "codex", providerInstanceId: "peer-profile", model: "model" };
    yield* f.event("subagent.updated", {
      id: "remote",
      origin: "app_owned",
      status: "running",
      remoteChild: { threadId: child },
      ...agent,
    });
    const c = Model.toCard(yield* f.read);
    expect(c.roles).toMatchObject([{ ...agent, name: "QA", brief: "两块屏各展开 3 次" }]);
    expect(c.working).toContainEqual({ name: "QA", doing: "两块屏各展开 3 次" });
    yield* f.event("subagent.updated", {
      id: "remote",
      origin: "app_owned",
      status: "completed",
      ...agent,
      executedModel: "actual",
    });
    expect((yield* f.read).roles[0]).toMatchObject({ model: "actual", state: "done" });
  }).pipe(Effect.provide(db)),
);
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
        yield* f.api.attach(caller, { step: "s1" }, { taskId: id, name: "@QA：验收" });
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
        ask: {
          question: null,
          cause: { kind: "noResult", who: "QA" },
          detail: "测试中断",
          options: [{ id: "retry" }, { id: "stop" }],
        },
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
      const failed = Model.toCard(yield* f.read);
      expect(failed).toMatchObject({ status: "error", ask: { question: null, detail: "出错了" } });
      expect(failed.ask?.cause).toEqual({ kind: "noResult" });
    }).pipe(Effect.provide(db)),
);
it.effect(
  "numbers missing designs within a round, then asks the lead to pick only returned drafts",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.setup;
      yield* f.store.saveSettings({ kind: "retries", retries: 0 });
      const assign = (taskId: string, run = runId) =>
        f.api.attach(
          { ...caller, runId: run },
          { step: "s1" },
          { taskId, role: "design", name: "@" + taskId, threadId: ThreadId.make(taskId) },
        );
      yield* assign("old", RunId.make("old-round"));
      yield* f.task("old", "completed");
      for (const id of ["one", "two"]) {
        yield* assign(id);
        f.versions.push({ threadId, versionId: id, label: id });
        yield* f.task(id, "completed");
      }
      yield* assign("three");
      yield* f.task("three", "failed");
      const { ask } = yield* f.read;
      expect(ask).toMatchObject({
        question: null,
        detail: "测试中断",
        cause: { kind: "draftMissing", draft: 3 },
        demoVersions: f.versions,
        options: [
          { id: "retry", role: "primary" },
          { id: "useReturned", role: "secondary" },
        ],
      });
      yield* f.ops.card({
        kind: "answer",
        cardId: "a",
        requestId: "choose",
        input: { askId: ask?.id, optionId: "useReturned" },
      });
      expect(yield* f.read).toMatchObject({ ask: null, picks: [], stage: "active" });
      expect(f.sent.at(-1)?.text).toBe("#1 只用已交回的稿子，请发起选稿");
    }).pipe(Effect.provide(db)),
);
it.effect("offers to stop when no other designer has returned a draft", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.setup;
    yield* f.store.saveSettings({ kind: "retries", retries: 0 });
    yield* f.api.attach(
      caller,
      { step: "s1" },
      { taskId: "one", role: "design", name: "@A: first" },
    );
    yield* f.task("one", "failed");
    expect((yield* f.read).ask).toMatchObject({
      cause: { kind: "noResult", who: "A" },
      options: [{ id: "retry" }, { id: "stop" }],
    });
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

it.effect.each(["ends its turn", "starts another turn"] as const)(
  "a card the user made later asks its lead for the steps once when it %s",
  (when) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.store.choose(threadId, "asking");
      yield* f.store.choose(threadId, Model.requested("a", projectId, "Test", "周刊"));
      f.live.active = true;
      yield* f.flow.check(threadId);
      expect(f.sent).toHaveLength(0);
      if (when === "ends its turn") {
        f.live.active = false;
        yield* f.end();
        expect(f.sent).toMatchObject([{ threadId, text: expect.stringContaining("做完的") }]);
        expect(yield* f.note("next")).toBe("");
      } else {
        expect(yield* f.note("next")).toContain("做完的");
        f.live.active = false;
        yield* f.end();
        expect(f.sent).toHaveLength(0);
      }
      yield* f.end("run2");
      expect(f.sent.length).toBe(when === "ends its turn" ? 1 : 0);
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
    yield* f.api.update(caller, {
      finish,
      report,
      qa: { planVersion: 1, verdict: "passed", selfChecked: true },
    });
    expect(yield* f.read).toMatchObject({
      stage: "done",
      finishedAt: expect.any(String),
      unread: true,
    });
    expect(f.sent.map((m) => m.text)).toEqual([
      "任务有变化：Mac #1 Build 已完成" + COMPLETION_REMINDER,
    ]);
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
    expect(f.sent.map((m) => m.text)).toEqual([
      "任务有变化：Mac #1 Build 已完成" + COMPLETION_REMINDER,
    ]);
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
