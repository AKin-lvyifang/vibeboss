import * as Model from "./TaskCardModel.ts";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  TaskCardError,
  TaskCardRecord,
  TaskCardToolResult,
  standingDecisions,
  TaskCardUpdateInput,
  TASK_CARD_METHODS,
  taskCardRecordText,
} from "@t3tools/contracts/vibebossTaskCards";
import { connection } from "./TaskCards.ts";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import { guard } from "../../mcp/toolkits/taskCards/access.ts";
import { toolkit } from "../../mcp/toolkits/taskCards/tools.ts";
import * as Tool from "effect/ai/Tool";
import type { Runtime } from "./TaskCardRuntime.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import { OrchestrationV2DelegatedFrom } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "./TaskCardStore.ts";
import * as Actions from "./TaskCardActions.ts";
import * as Tools from "./TaskCardTools.ts";

const env = EnvironmentId.make("local"),
  projectId = ProjectId.make("p"),
  lead = ThreadId.make("lead"),
  superId = ThreadId.make("super");
const me = { threadId: superId, projectId, role: "super" as const, title: "Inbox" };
const user = { messageId: MessageId.make("owner"), threadId: superId, environmentId: env };
const seed = {
  title: "Ship",
  description: "Ship docs",
  kind: "feature",
  size: "medium",
  origin: "superAgent",
  stage: "draft",
  projectId,
  projectTitle: "Test",
} as const;
const fixture = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const store = yield* Store.make;
  const sent: Actions.Message[] = [],
    stops: string[] = [],
    starts: string[] = [],
    timeline: TaskCardRecord[] = [];
  const io: Actions.Ports = {
    environmentId: env,
    prepare: (_c, id) =>
      Effect.succeed({
        threadId: lead,
        create: Effect.sync(() => {
          starts.push(id);
        }),
      }),
    send: (m) =>
      Effect.sync(() => {
        sent.push(m);
      }),
    record: (r) =>
      Effect.sync(() => {
        timeline.push(r);
      }),
    stop: (_card, tasks, interrupt) =>
      Effect.sync(() => {
        stops.push(...tasks, ...(interrupt ? ["lead"] : []));
      }),
    origin: () =>
      Effect.succeed({ messages: [{ ...user, text: "做好了，就合并！", attachments: [] }] }),
    projects: Effect.succeed([{ id: projectId, title: "Test" }]),
    superThread: Effect.succeed(null),
  };
  const ops = yield* Actions.make(store, io);
  const api = Tools.make(store, ops, io);
  return { api, store, ops, sent, stops, starts, timeline, io };
});
const decodeOrigin = Schema.decodeEffect(OrchestrationV2DelegatedFrom);
const db = NodeSqliteClient.layer({ filename: ":memory:" });
it.effect(
  "uses real user quotes, confirms similar open work, binds before sending and replays dispatch",
  () =>
    Effect.gen(function* () {
      const { api, store, starts, sent, timeline } = yield* fixture;
      const input = {
        title: "Ship",
        description: "Ship docs",
        project: "Test",
        kind: "feature" as const,
        size: "medium" as const,
        clientRequestId: "open",
      };
      const allow = [{ gate: "merge" as const, quote: "做好了就合并", standing: true }];
      expect(
        (yield* Effect.flip(api.open(me, { ...input, allow: [{ ...allow[0]!, quote: "随便合" }] })))
          .code,
      ).toBe("forbidden");
      const result = yield* api.open(me, { ...input, allow });
      expect(result.cards[0]).toMatchObject({
        number: 1,
        leadThreadId: lead,
        grants: [{ gate: "merge" }],
      });
      yield* api.open(me, { ...input, allow });
      expect(starts).toHaveLength(1);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.text).toContain("owner");
      expect((yield* store.thread(lead)).cardIds).toEqual([result.cards[0]!.id]);
      const similar = yield* api.open(me, { ...input, clientRequestId: "other" });
      expect(similar.similar).toBe(true);
      expect(similar.notice).toContain("还没有建");
      expect(timeline[0]?.body.kind).toBe("cards");
    }).pipe(Effect.provide(db)),
);
it.effect(
  "limits writes to owners, keeps revisions on replans and emits one combined step record",
  () =>
    Effect.gen(function* () {
      const { api, store, timeline } = yield* fixture;
      yield* store.create({ ...seed, stage: "active", id: "a", leadThreadId: lead });
      const owner = { ...me, role: "lead" as const, threadId: lead };
      const plan = {
        card: 1,
        size: "small" as const,
        steps: [{ title: "Build" }, { title: "Check", gate: "check" as const }],
      };
      for (const caller of [
        me,
        { ...owner, role: "member" as const },
        { ...owner, threadId: superId },
      ])
        expect(
          (yield* Effect.flip(api.update(caller, { ...plan, expectedRevision: 1 }))).code,
        ).toBe("forbidden");
      expect((yield* Effect.flip(api.update(owner, plan))).code).toBe("conflict");
      yield* api.update(owner, { ...plan, expectedRevision: 1 });
      yield* api.update(owner, {
        card: 1,
        expectedRevision: 1,
        finish: [{ step: "s1", note: "done" }],
        start: ["s2"],
      });
      expect(timeline.map((r) => r.body.kind)).toEqual(["steps", "steps"]);
      expect(timeline[1]?.body).toMatchObject({ finished: [{ title: "Build", note: "done" }] });
      expect((yield* store.get("a")).steps[1]?.state).toBe("doing");
      expect((yield* api.read(owner, { card: "a" })).cards[0]?.working).toMatchObject([
        { lead: true, doing: "Check" },
      ]);
    }).pipe(Effect.provide(db)),
);
it.effect(
  "binds only successful work, rejects ambiguous ownership and stops only the recalled card",
  () =>
    Effect.gen(function* () {
      const { api, store, ops, stops, sent, starts } = yield* fixture;
      const owner = { ...me, role: "lead" as const, threadId: lead };
      yield* api.attach(owner, {}, { taskId: "read", role: "review" });
      expect((yield* store.thread(lead)).cardIds).toEqual([]);
      yield* api.attach(
        owner,
        {},
        { taskId: "one", role: "implementation", threadId: ThreadId.make("child") },
      );
      const id = (yield* store.thread(lead)).cardIds[0]!;
      yield* store.create({ ...seed, id: "other", stage: "active", leadThreadId: lead });
      expect((yield* Effect.flip(api.resolve(owner, {}))).code).toBe("needs_answer");
      yield* api.attach(owner, { card: "other" }, { taskId: "two", role: "implementation" });
      const run = (kind: string, n: string) =>
        ops.card({ kind, requestId: n, cardId: id, input: { id, to: kind } });
      expect((yield* run("recall", "recall")).status).toBe("idea");
      expect(stops).toEqual(["one"]);
      expect((yield* run("undo", "undo")).status).toBe("running");
      expect(sent.at(-1)?.text).toContain("接着做");
      yield* run("recall", "recall2");
      yield* run("dispatch", "redeliver");
      expect(starts).toEqual([]);
      expect(sent.at(-1)?.threadId).toBe(lead);
    }).pipe(Effect.provide(db)),
);
it.effect(
  "recovers a delayed rework only once, undo cancels delivery and failed sends remain visible",
  () =>
    Effect.gen(function* () {
      const { store, ops, sent, io } = yield* fixture;
      yield* store.create({ ...seed, id: "a", stage: "done", leadThreadId: lead });
      const run = (kind: string, n: string) =>
        ops.card({ kind, requestId: n, cardId: "a", input: { id: "a", text: "again" } });
      yield* run("rework", "one");
      expect(sent).toHaveLength(0);
      yield* run("undo", "undo");
      yield* TestClock.adjust("16 seconds");
      expect(sent).toHaveLength(0);
      yield* run("rework", "two");
      yield* TestClock.adjust("16 seconds");
      expect(sent).toHaveLength(1);
      const broken = yield* Actions.make(store, {
        ...io,
        send: () => Effect.fail(new TaskCardError({ code: "undelivered", detail: "archived" })),
      });
      expect(
        (yield* Effect.flip(
          broken.card({
            kind: "comment",
            requestId: "msg",
            cardId: "a",
            input: { id: "a", text: "new" },
          }),
        )).code,
      ).toBe("undelivered");
      expect((yield* store.get("a")).undelivered).toBeTruthy();
    }).pipe(Effect.provide(db)),
);

it.effect("keeps every follow-up task, including card identity on a linked computer", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    const parent = { ...me, role: "lead" as const, threadId: lead };
    const threadId = ThreadId.make("child");
    const card = yield* api.attach(parent, {}, { taskId: "one", threadId, environmentId: env });
    yield* api.attach(parent, {}, { taskId: "two", threadId, environmentId: env });
    expect(yield* store.owner("one")).toMatchObject({ id: card!.id });
    expect(yield* store.owner("two")).toMatchObject({ id: card!.id });

    const origin = { environmentId: env, threadId: lead, title: "Test", taskCard: card!.number };
    expect(yield* decodeOrigin(origin)).toEqual(origin);
  }).pipe(Effect.provide(db)),
);
it.effect("retains the quota question and answers only the matching native request", () =>
  Effect.gen(function* () {
    const { store, io, sent } = yield* fixture;
    const card = yield* store.create({ ...seed, id: "a" });
    const ops = yield* Actions.make(store, {
      ...io,
      prepare: () =>
        Effect.succeed({ quota: "Claude", alternatives: [{ id: "codex", label: "Codex" }] }),
    });
    expect((yield* Effect.flip(ops.dispatch(card, "one"))).code).toBe("needs_answer");
    expect((yield* store.get("a")).ask?.cause?.kind).toBe("quota");
    yield* store.change({ kind: "bind", input: { id: "a" } }, (s, at) => ({
      ...s,
      leadThreadId: lead,
      meta: { runtime: { requestId: "req", threadId: lead, questionId: "q" } },
      ask: { gate: "question", id: "req", askedAt: at, question: "Which?", options: [] },
    }));
    yield* ops.card({
      kind: "answer",
      cardId: "a",
      requestId: "ans",
      input: { askId: "req", text: "A" },
    });
    expect(sent[0]).toMatchObject({ runtime: { requestId: "req" }, text: "A" });
  }).pipe(Effect.provide(db)),
);

it.effect(
  "checks both local and linked dispatch before running and creates only for a new PR",
  () =>
    Effect.gen(function* () {
      const { api, store } = yield* fixture;
      const runtime = {
        tools: api,
        refresh: () => Effect.void,
        store,
        caller: (id: ThreadId) =>
          Effect.succeed({ ...me, threadId: id, role: id === lead ? "lead" : "super" }),
      } as unknown as Runtime["Service"];
      let calls = 0;
      const run = (name: string, threadId: ThreadId, params: object, result: object) =>
        guard(runtime, name, params, () =>
          Effect.sync(() => {
            calls++;
            return result;
          }),
        ).pipe(
          Effect.provideService(McpInvocationContext, {
            environmentId: env,
            thread: {
              threadId,
              providerInstanceId: ProviderInstanceId.make("p"),
              providerSessionId: "test",
            },
            client: undefined,
            capabilities: new Set(["orchestration"] as const),
            requestNamespace: "t",
            issuedAt: 0,
          }),
        );
      for (const name of [
        "delegate_task",
        "t3_thread_launch",
        "create_threads",
        "vibeboss_rules_restore",
        "memory_propose",
      ]) {
        expect(
          yield* Effect.result(
            run(name, superId, { environmentId: "peer", items: [{ kind: "lead_rules" }] }, {}),
          ),
        ).toMatchObject({ _tag: "Failure", failure: { code: "capability_denied" } });
      }
      expect(calls).toBe(0);
      yield* run("memory_propose", superId, { items: [{ kind: "personal" }] }, {});
      yield* run("pull_request_create", lead, {}, { created: false });
      expect((yield* store.thread(lead)).cardIds).toHaveLength(0);
      yield* run("pull_request_create", lead, {}, { created: true });
      expect((yield* store.thread(lead)).cardIds).toHaveLength(1);
    }).pipe(Effect.provide(db)),
);
it.effect("adds card reminders on cancellation and a completed child's follow-up only", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    const owner = { ...me, role: "lead" as const, threadId: lead };
    const child = ThreadId.make("child");
    const runtime = {
      tools: api,
      store,
      caller: () => Effect.succeed(owner),
    } as unknown as Runtime["Service"];
    const run = (name: string, params: object, result: object) =>
      guard(runtime, name, params, () => Effect.succeed(result)).pipe(
        Effect.provideService(McpInvocationContext, {
          environmentId: env,
          thread: {
            threadId: lead,
            providerInstanceId: ProviderInstanceId.make("p"),
            providerSessionId: "test",
          },
          client: undefined,
          capabilities: new Set(["orchestration"] as const),
          requestNamespace: "t",
          issuedAt: 0,
        }),
      );
    const cancel = { taskId: "a", status: "cancel_requested" };
    expect(yield* run("task_cancel", { taskId: "a" }, cancel)).toEqual(cancel);
    const c = yield* store.create({ ...seed, id: "c", leadThreadId: lead, stage: "active" });
    yield* api.update(owner, {
      steps: [{ title: "开发" }],
      size: "small",
      expectedRevision: c.revision,
    });
    yield* api.attach(owner, { step: "s1" }, { taskId: "a", threadId: child });
    yield* store.create({ ...seed, id: "other", leadThreadId: lead, stage: "active" });
    expect(
      yield* run("t3_thread_send", { threadId: ThreadId.make("unbound") }, { taskId: "sent" }),
    ).toMatchObject({ taskId: "sent", taskCardReminder: expect.stringContaining("未登记") });
    yield* store.change({ kind: "drop", input: { id: "other" } }, (s) => ({
      ...s,
      stage: "dropped",
    }));
    expect(yield* run("task_cancel", { taskId: "a" }, cancel)).toMatchObject({
      taskCardReminder: expect.stringMatching(/#1.*第1步.*改卡/u),
    });
    yield* store.change({ kind: "role", input: { id: c.id } }, (s) => ({
      ...s,
      roles: s.roles.map((r) => ({ ...r, state: "done" })),
    }));
    expect(
      yield* run("task_cancel", { taskId: "a" }, { ...cancel, status: "completed" }),
    ).toMatchObject({ taskCardReminder: expect.stringContaining("先看结果") });
    expect(
      yield* run("t3_thread_send", { threadId: child, brief: "确认旧 PR" }, { taskId: "follow" }),
    ).toMatchObject({
      taskCardReminder: expect.stringContaining("旧 PR"),
    });
    expect(Model.toCard(yield* store.get("c")).roles).toMatchObject([
      { taskId: "follow", brief: "确认旧 PR" },
    ]);
  }).pipe(Effect.provide(db)),
);
it.effect("routes a choice, withdraws a delivered sentence and moves it to another lead", () =>
  Effect.gen(function* () {
    const { store, io, timeline, sent } = yield* fixture;
    const actions = yield* Actions.make(store, {
      ...io,
      readRecord: (_thread, id) => Effect.succeed(timeline.findLast((r) => r.recordId === id)!),
    });
    const a = yield* store.create({ ...seed, stage: "active", id: "a", leadThreadId: lead });
    const b = yield* store.create({
      ...seed,
      stage: "active",
      id: "b",
      leadThreadId: ThreadId.make("b"),
    });
    const act = (recordId: string, kind: string, card?: string) =>
      actions.record({
        kind: "record",
        cardId: null,
        requestId: kind,
        input: {
          recordId,
          threadId: superId,
          action: { kind, ...(card ? { card: { id: card, environmentId: env } } : {}) },
        },
      });
    yield* actions.show(superId, "choose", {
      kind: "choose",
      cards: [actions.recordCard(a), actions.recordCard(b)],
      question: "Details",
      allowNew: true,
      picked: null,
    });
    yield* act("choose", "choose", "a");
    expect(sent[0]).toMatchObject({ threadId: superId });
    expect(sent[0]?.text).toContain("#1");
    yield* actions.show(superId, "t", {
      kind: "forward",
      card: actions.recordCard(a),
      text: "Do it",
      state: "sent",
    });
    yield* act("t", "move", "b");
    expect(sent.at(-1)?.text).toContain("作废");
    expect(sent.at(-2)?.threadId).toBe(b.leadThreadId);
    yield* act("t", "withdraw");
    expect(timeline.at(-1)?.body).toMatchObject({ state: "withdrawn" });
    yield* act("t", "resend");
    expect(sent.at(-1)?.text).toContain("Do it");
  }).pipe(Effect.provide(db)),
);

it.effect("only checks similar work on the first attempt even with six matching cards", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    for (let n = 0; n < 6; n++)
      yield* store.create({ ...seed, id: "c" + n, title: "Common project " + n });
    const input = {
      title: "Common project x",
      kind: seed.kind,
      size: seed.size,
      description: "Other work",
      project: "Test",
      confirmFirst: true,
    };
    expect((yield* api.open(me, input)).cards).toHaveLength(4);
    expect((yield* api.open(me, { ...input, notSameAs: [] })).cards[0]?.number).toBe(7);
  }).pipe(Effect.provide(db)),
);
it.effect("keeps rework visible after a checkmark until the next QA passes", () =>
  Effect.gen(function* () {
    const { api, store, ops } = yield* fixture;
    yield* store.create({ ...seed, id: "a", stage: "done", leadThreadId: lead });
    yield* ops.card({
      kind: "rework",
      requestId: "r",
      cardId: "a",
      input: { text: "One more thing" },
    });
    const owner = { ...me, role: "lead" as const, threadId: lead };
    yield* api.update(owner, {
      steps: [{ title: "One more thing" }],
      expectedRevision: (yield* store.get("a")).revision,
      size: "small",
    });
    yield* api.update(owner, { finish: [{ step: "s1" }] });
    expect((yield* store.get("a")).reworking).toBe(true);
    yield* api.update(owner, { qa: { planVersion: 2, verdict: "passed" } });
    expect((yield* store.get("a")).reworking).toBe(false);
  }).pipe(Effect.provide(db)),
);
it.effect(
  "uses Chinese fixed answers, preserves the native decision and attributes replies to the sender",
  () =>
    Effect.gen(function* () {
      const { store, ops, sent } = yield* fixture;
      yield* store.create({ ...seed, id: "a", stage: "active", leadThreadId: lead });
      yield* store.change({ kind: "ask", input: { id: "a" } }, (s, at) => ({
        ...s,
        ask: {
          id: "q",
          question: null,
          gate: "approve",
          options: [{ id: "approve", role: "primary" }],
          askedAt: at,
        },
        meta: { runtime: { requestId: "q", threadId: lead } },
      }));
      yield* ops.card({
        kind: "answer",
        cardId: "a",
        requestId: "reply",
        input: { askId: "q", optionId: "approve" },
      });
      yield* ops.card({
        kind: "comment",
        cardId: "a",
        requestId: "comment",
        input: { text: "More" },
      });
      yield* ops.card({
        kind: "rework",
        cardId: "a",
        requestId: "again",
        input: { text: "Again" },
      });
      yield* ops.forward(yield* store.get("a"), "note", "Note");
      expect(sent[0]).toMatchObject({ text: "批准", decision: "approve", user: true });
      expect(sent.map((m) => !!m.user)).toEqual([true, true, true, false]);
    }).pipe(Effect.provide(db)),
);
it.effect("a picked task leaves a forward row that can be withdrawn", () =>
  Effect.gen(function* () {
    const { store, io, ops, timeline, sent } = yield* fixture;
    const c = yield* store.create(active);
    io.origin = () => Effect.succeed({ messages: [msg("标题字号再大一点")] });
    io.readRecord = (_thread, id) => Effect.succeed(timeline.findLast((r) => r.recordId === id)!);
    yield* ops.show(superId, "which", {
      kind: "choose",
      cards: [ops.recordCard(c)],
      picked: null,
      allowNew: true,
      question: "标题字号再大一点",
      tell: "标题字号再大一点",
      messageIds: [user.messageId],
    });
    const act = (requestId: string, recordId: string, action: object) =>
      ops.record({
        kind: "record",
        cardId: null,
        requestId,
        input: { threadId: superId, recordId, action },
      });
    yield* act("1", "which", { kind: "choose", card: ops.recordCard(c) });
    const row = timeline.find((r) => r.body.kind === "forward")!;
    expect(row.body).toMatchObject({ card: { id: "a" }, text: "标题字号再大一点", state: "sent" });
    expect(timeline.findLast((r) => r.recordId === "which")?.body).toMatchObject({ picked: "a" });
    expect(sent).toMatchObject([{ threadId: lead, user: true, text: "#1 标题字号再大一点" }]);
    yield* act("2", row.recordId, { kind: "withdraw" });
    expect(timeline.at(-1)?.body).toMatchObject({ kind: "forward", state: "withdrawn" });
    expect(sent.at(-1)?.text).toContain("刚才那句作废：标题字号再大一点");
  }).pipe(Effect.provide(db)),
);
it.effect("an idea made after picking a new one stays out of the conversation", () =>
  Effect.gen(function* () {
    const { api, store, io, timeline } = yield* fixture;
    const said = (text: string, at: string) => ({ ...msg(text), createdAt: at });
    const messages = [said("标题字号再大一点", "1970-01-01T00:00:01.000Z")];
    io.origin = () => Effect.succeed({ messages });
    const idea = (title: string) =>
      api.open(me, { title, description: title, kind: "improve", size: "small", idea: true });
    yield* TestClock.adjust("5 seconds");
    yield* store.begin({
      kind: "record",
      cardId: null,
      requestId: "pick",
      input: { threadId: superId, recordId: "r", action: { kind: "choose", card: null } },
    });
    yield* idea("标题字号加大");
    expect(timeline).toEqual([]);
    messages.push(said("再记一个想法", "1970-01-01T00:00:09.000Z"));
    yield* idea("扉页排版");
    expect(timeline.map((r) => r.body)).toMatchObject([
      { kind: "cards", cards: [{ title: "扉页排版" }] },
    ]);
  }).pipe(Effect.provide(db)),
);
it.effect("the same line says that there is a card after declining it first", () =>
  Effect.gen(function* () {
    const { store, ops, timeline } = yield* fixture;
    yield* store.choose(lead, "asking");
    yield* ops.show(lead, "want:" + lead, { kind: "wantCard", state: "asking" });
    const rpc = connection(
      store,
      {
        canMerge: false,
        lead: () => Effect.succeed({ projectId, title: "周刊" }),
        projectTitle: () => Effect.succeed("Test"),
      },
      ops,
    );
    const choose = (create: boolean) =>
      rpc[TASK_CARD_METHODS.vibebossTaskCardsThreadChoice]({ threadId: lead, create });
    yield* choose(false);
    yield* choose(true);
    yield* choose(true);
    expect(timeline).toMatchObject([
      { revision: 1, body: { state: "asking" } },
      { revision: 2, body: { state: "declined" } },
      { revision: 3, body: { state: "carded", card: { title: "周刊" } } },
    ]);
  }).pipe(Effect.provide(db)),
);
it.effect("delivers a new-task choice in Chinese with the original sentence", () =>
  Effect.gen(function* () {
    const { store, io, sent } = yield* fixture;
    const actions = yield* Actions.make(store, {
      ...io,
      readRecord: () =>
        Effect.succeed({
          threadId: superId,
          recordId: "r",
          revision: 1,
          body: {
            kind: "choose",
            cards: [],
            picked: null,
            allowNew: true,
            question: "订票",
            tell: "订票",
          },
        }),
    });
    yield* actions.record({
      kind: "record",
      cardId: null,
      requestId: "1",
      input: { threadId: superId, recordId: "r", action: { kind: "choose", card: null } },
    });
    expect(sent[0]).toMatchObject({
      system: true,
      text: "用户选了「新的一件」。请按这句建卡，说不清就先记成想法：订票",
    });
  }).pipe(Effect.provide(db)),
);

it.effect(
  "retains the delegation that triggered consent and only alerts the host once per user reply",
  () =>
    Effect.gen(function* () {
      const { api, store, io, sent } = yield* fixture;
      yield* store.saveSettings({ kind: "directCards", directCards: "ask" });
      const p = { ...me, role: "lead" as const, threadId: lead };
      yield* api.attach(
        p,
        {},
        { taskId: "started", role: "implementation", threadId: ThreadId.make("child") },
      );
      expect((yield* store.thread(lead)).choice).toBe("asking");
      yield* store.choose(lead, { ...seed, stage: "active", id: "a" });
      expect(yield* store.owner("started")).toMatchObject({ id: "a" });
      const host = yield* Actions.make(store, { ...io, superThread: Effect.succeed(superId) });
      const done = yield* store.change({ kind: "test", input: { id: "a" } }, (c) => ({
        ...c,
        stage: "done",
        followed: true,
      }));
      yield* host.notify(done);
      yield* host.notify(done);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.text).toBe(
        "任务有变化：#1 已完成\n这件事里有以后都要照做的，就更新「我怎么做事」，没有就不写。卡上定过的事有几条说的是同一件，就用 decided 归并成一条。",
      );
    }).pipe(Effect.provide(db)),
);
it.effect("adoption answers one matching question and retry does not send twice", () =>
  Effect.gen(function* () {
    const { api, ops, store, sent } = yield* fixture;
    yield* store.create({ ...seed, stage: "active", leadThreadId: lead, id: "a" });
    yield* api.update(
      { ...me, role: "lead", threadId: lead },
      { ask: { gate: "pick", question: "Choose a design" } },
    );
    const input = {
      threadId: lead,
      taskCardId: "a",
      adoption: { requestId: "req", versionId: "v1", slot: 2 },
      message: "选第二稿",
    };
    yield* ops.adopt(input);
    yield* ops.adopt(input);
    expect((yield* store.get("a")).ask).toBeNull();
    expect((yield* store.get("a")).picks).toMatchObject([
      { versionId: "v1", question: "Choose a design" },
    ]);
    expect(sent).toHaveLength(1);
  }).pipe(Effect.provide(db)),
);

const owner = { ...me, role: "lead" as const, threadId: lead };
it.effect("pins revoked permissions even during a question", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    yield* store.create({ ...seed, stage: "active", id: "a", size: "small", leadThreadId: lead });
    yield* api.update(owner, {
      card: 1,
      size: "small",
      expectedRevision: 1,
      steps: [{ title: "merge", gate: "merge" }],
      ask: { gate: "plan", question: "ok?" },
    });
    yield* api.update(me, { card: 1, revoke: ["merge"] });
    const c = yield* store.get("a");
    expect(c.ask?.gate).toBe("plan");
    expect(c.steps[0]).toMatchObject({ ask: true, askPinned: true });
    expect(c.gates.find((g) => g.gate === "merge")).toMatchObject({ ask: true, pinned: true });
  }).pipe(Effect.provide(db)),
);
it.effect("requires a real merge request and supplies check choices", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    yield* store.create({ ...seed, stage: "active", id: "a", leadThreadId: lead });
    yield* api.update(owner, { card: 1, ask: { gate: "check", question: "ok?" } });
    expect((yield* store.get("a")).ask?.options.map((o) => o.id)).toEqual(["accept", "rework"]);
    expect(
      (yield* Effect.flip(api.update(owner, { card: 1, ask: { gate: "merge", question: "ok?" } })))
        .detail,
    ).toContain("pull_request_merge");
  }).pipe(Effect.provide(db)),
);

const active = { ...seed, stage: "active", id: "a", leadThreadId: lead } as const;
it.effect(
  "only the Super Agent records decisions, independently of a lead's plan and other undo",
  () =>
    Effect.gen(function* () {
      const { api, store, sent } = yield* fixture;
      const c = yield* store.create(active);
      const blue = { card: c.id, clientRequestId: "blue", decided: [{ text: "蓝色" }] };
      for (const by of [owner, { ...owner, role: "member" as const }])
        expect((yield* Effect.flip(api.update(by, blue))).code).toBe("forbidden");
      yield* api.update(me, blue);
      yield* api.update(me, blue);
      const after = yield* store.get(c.id);
      expect(after).toMatchObject({
        revision: c.revision + 1,
        stage: c.stage,
        unread: c.unread,
        steps: c.steps,
        description: c.description,
        planVersion: c.planVersion,
        decisions: [{ id: "d1", text: "蓝色" }],
      });
      yield* api.update(owner, {
        card: c.id,
        expectedRevision: c.revision,
        steps: [{ title: "Build" }],
        size: "small",
      });
      const paused = yield* store.change({ kind: "move", input: { id: c.id } }, (s, at) =>
        Model.move(s, "later", at),
      );
      const green = {
        card: c.id,
        clientRequestId: "green",
        decided: [{ text: "绿色", replaces: ["d1"] }],
      };
      yield* api.update(me, green);
      yield* api.update(me, green);
      expect(
        (yield* Effect.flip(api.update(me, { ...green, clientRequestId: "stale" }))).code,
      ).toBe("invalid_action");
      expect((yield* store.get(c.id)).waiting).toEqual(paused.waiting);
      const restored = yield* store.change(
        { kind: "undo", input: { id: c.id, expectedRevision: paused.revision } },
        Model.undo,
      );
      expect(standingDecisions(restored.decisions)).toMatchObject([
        { decision: { id: "d2", text: "绿色" }, earlier: [{ id: "d1", text: "蓝色" }] },
      ]);
      yield* store.change({ kind: "finish", input: { id: c.id } }, (s, at) => ({
        ...s,
        stage: "done",
        finishedAt: at,
        unread: false,
        followed: true,
      }));
      const [settled] = yield* store.settle([c.id], true);
      yield* api.update(me, { card: c.id, decided: [{ text: "已确认" }] });
      expect(yield* store.get(c.id)).toMatchObject({
        stage: "done",
        unread: false,
        settledAt: settled!.settledAt,
        finishedAt: settled!.finishedAt,
      });
      expect((yield* store.recent).cards[0]).not.toHaveProperty("decisions");
      expect(sent).toEqual([]);
    }).pipe(Effect.provide(db)),
);

it.effect(
  "moves and retracts the decisions of a forward, leaving both cards' own decisions intact",
  () =>
    Effect.gen(function* () {
      const { store, io, api, timeline, sent } = yield* fixture;
      io.readRecord = (_, id) => Effect.succeed(timeline.findLast((r) => r.recordId === id)!);
      const actions = yield* Actions.make(store, io);
      yield* store.create(active);
      const b = yield* store.create({ ...active, id: "b", leadThreadId: ThreadId.make("other") });
      yield* api.update(me, { card: "a", decided: [{ text: "蓝" }] });
      yield* api.update(me, { card: "b", decided: [{ text: "大号" }] });
      const input = {
        card: "a",
        tell: "改成绿色",
        decided: [{ text: "绿", replaces: ["d1"] }],
        clientRequestId: "forward-green",
      };
      yield* api.update(me, input);
      yield* api.update(me, input);
      expect(sent).toHaveLength(1);
      const current = (id: string) =>
        store
          .get(id)
          .pipe(Effect.map((s) => standingDecisions(s.decisions).map((d) => d.decision.text)));
      expect(yield* current("a")).toEqual(["绿"]);
      const act = (kind: string) =>
        actions.record({
          kind: "record",
          cardId: null,
          requestId: kind,
          input: {
            threadId: superId,
            recordId: input.clientRequestId,
            action: { kind, card: actions.recordCard(b) },
          },
        });
      yield* TestClock.adjust("91 days");
      yield* store.clean;
      expect(yield* store.forwarded(input.clientRequestId)).toBeUndefined();
      yield* act("move");
      expect(yield* current("a")).toEqual(["蓝"]);
      expect(yield* current("b")).toEqual(["绿", "大号"]);
      yield* act("withdraw");
      expect(yield* current("b")).toEqual(["大号"]);
      const after = yield* api.update(me, { card: "a", decided: [{ text: "红" }] });
      expect(after.cards[0]?.decisions?.at(-1)?.id).toBe("d3");
    }).pipe(Effect.provide(db)),
);

it.effect(
  "lists finished work by month and project, including results and historical decisions, newest 60 only",
  () =>
    Effect.gen(function* () {
      const { api, store } = yield* fixture;
      for (let n = 0; n < 62; n++) {
        const id = "c" + n;
        yield* store.create({
          ...active,
          id,
          projectTitle: "EchoInk",
          leadThreadId: ThreadId.make("lead" + n),
        });
        yield* store.change({ kind: "finish", input: { id } }, (s) => ({
          ...s,
          stage: "done",
          finishedAt: n === 0 ? "2026-11-15T00:00:00.000Z" : "2026-12-15T00:00:00.000Z",
          report: { outcome: "修好登录", done: "OK", verified: "OK" },
        }));
      }
      yield* store.settle(["c61"], true);
      yield* api.update(me, { card: "c61", decided: [{ text: "按钮蓝色" }] });
      yield* api.update(me, { card: "c61", decided: [{ text: "按钮绿色", replaces: ["d1"] }] });
      expect((yield* api.read(me, {})).summaries).toEqual([]);
      const page = yield* api.read(me, { month: "2026-12", query: "echoink 登录" });
      expect(page.cards).toEqual([]);
      expect(page.summaries).toHaveLength(60);
      expect(page.notice).toContain("还有 1 张");
      expect(page.summaries?.[0]).toMatchObject({
        id: "c61",
        statusLine: "修好登录",
        finishedAt: "2026-12-15T00:00:00.000Z",
      });
      expect((yield* api.read(me, { query: "蓝色" })).summaries?.map((c) => c.id)).toEqual(["c61"]);
      expect((yield* api.read(me, { card: "c61" })).cards[0]?.decisions).toHaveLength(2);
    }).pipe(Effect.provide(db)),
);

const msg = (text: string, id = "u") => ({
  ...user,
  messageId: MessageId.make(id),
  createdAt: "1970-01-01T00:00:01.000Z",
  text,
  attachments: [],
});
it.effect("requires complete user clauses for grants when creating and updating a card", () =>
  Effect.gen(function* () {
    const { api, store, io } = yield* fixture;
    const allow = (quote: string) => [{ gate: "merge" as const, quote, standing: true }];
    io.origin = () => Effect.succeed({ messages: [msg("不要合并")] });
    const blocked = yield* Effect.flip(
      api.open(me, {
        project: "Test",
        kind: "feature",
        size: "small",
        title: "Ship",
        description: "Ship",
        allow: allow("合并"),
      }),
    );
    expect(blocked.code).toBe("forbidden");
    expect(blocked.detail).toContain("不要合并");
    expect(yield* store.list(lead)).toHaveLength(0);
    yield* store.create(active);
    io.origin = () => Effect.succeed({ messages: [msg("合并吧，标题再大一点")] });
    const partial = yield* Effect.flip(api.update(me, { card: 1, allow: allow("合并") }));
    expect(partial.detail).toContain("合并吧");
    yield* api.update(me, { card: 1, allow: allow("合并吧") });
    expect((yield* store.get("a")).grants[0]?.quote).toBe("合并吧");
    io.origin = () =>
      Effect.succeed({ messages: [msg("标题再大一点\n改完提交，检查通过后合并。其他不动")] });
    yield* api.update(me, { card: 1, allow: allow("改完提交，检查通过后合并") });
    expect((yield* store.get("a")).grants[0]?.quote).toBe("改完提交，检查通过后合并");
  }).pipe(Effect.provide(db)),
);
it.effect.each(["merge", "ship", "approve"] as const)(
  "rejects partial quotes before answering %s",
  (gate) =>
    Effect.gen(function* () {
      const { api, store, io, sent } = yield* fixture;
      yield* store.create(active);
      const before = yield* store.change({ kind: "ask", input: { id: "a" } }, (s, at) => ({
        ...s,
        ask: {
          id: "q",
          gate,
          question: null,
          askedAt: at,
          options: [{ id: gate, role: "primary" }],
        },
      }));
      const quote = gate === "merge" ? "合并" : gate === "ship" ? "上线" : "批准";
      const original = gate === "ship" ? "1 第二稿，2 用 B，4 上线" : "不要" + quote;
      io.origin = () => Effect.succeed({ messages: [msg(original)] });
      const reply = (citation: string) =>
        api.update(me, {
          card: 1,
          answer: { askId: "q", text: quote, option: gate, quote: citation },
        });
      const blocked = yield* Effect.flip(reply(quote));
      expect(blocked.code).toBe("forbidden");
      expect(blocked.detail).toContain(gate === "ship" ? "4 上线" : original);
      expect(yield* store.get("a")).toEqual(before);
      expect(sent).toHaveLength(0);
      if (gate === "ship") {
        yield* reply("4 上线");
        expect((yield* store.get("a")).grants[0]?.gate).toBe("ship");
      }
    }).pipe(Effect.provide(db)),
);
it.effect("permits short ordinary answers but never attributes a fragment to the user", () =>
  Effect.gen(function* () {
    const { api, store, io, sent } = yield* fixture;
    yield* store.create(active);
    io.origin = () => Effect.succeed({ messages: [msg("标题改成蓝色")] });
    yield* api.update(owner, { card: 1, ask: { question: "什么颜色", options: ["蓝色", "红色"] } });
    const askId = (yield* store.get("a")).ask!.id;
    const reworded = { askId, text: "蓝色", quote: "标题蓝色", option: "o0" };
    expect((yield* Effect.flip(api.update(me, { card: 1, answer: reworded }))).detail).toContain(
      "「标题改成蓝色」",
    );
    yield* api.update(me, {
      card: 1,
      answer: { askId, text: "蓝色", quote: "蓝色", option: "o0" },
    });
    expect((yield* Effect.flip(api.update(me, { card: 1, tell: "改成蓝色" }))).detail).toContain(
      "转达要用完整的一句",
    );
    expect(sent).toMatchObject([{ user: true }]);
  }).pipe(Effect.provide(db)),
);
it.effect.each(["不上线", "上线"])(
  "a worded release answer %s holds or releases the card",
  (label) =>
    Effect.gen(function* () {
      const { api, store, ops } = yield* fixture;
      yield* store.create(active);
      yield* api.update(owner, {
        size: "large",
        expectedRevision: 1,
        steps: [{ title: "上线", gate: "ship" }],
        ask: { gate: "ship", question: "上线吗", options: ["上线", "不上线"], agree: "上线" },
      });
      const ask = (yield* store.get("a")).ask!;
      yield* ops.card({
        kind: "answer",
        cardId: "a",
        requestId: "worded",
        input: { askId: ask.id, optionId: ask.options.find((o) => o.label === label)!.id },
      });
      const c = yield* store.get("a");
      expect([c.stage, c.waiting?.reason, c.grants.length]).toEqual(
        label === "上线" ? ["active", undefined, 1] : ["waiting", "hold", 0],
      );
    }).pipe(Effect.provide(db)),
);
it.effect("only the chosen plan approval permits finishing, while text remains quotable", () =>
  Effect.gen(function* () {
    const { api, store, ops } = yield* fixture;
    yield* store.create({ ...active, size: "large" });
    const ask = {
      gate: "plan" as const,
      question: "方案可行吗",
      file: "plan.md",
      options: ["通过", "不行，重做"],
      agree: "通过",
    };
    yield* api.update(owner, {
      card: 1,
      size: "medium",
      steps: [{ title: "方案", gate: "plan" }],
      expectedRevision: 1,
      ask,
    });
    for (const optionId of ["o1", "o0"]) {
      const c = yield* store.get("a");
      expect(c.ask?.file).toBe("plan.md");
      yield* ops.card({
        kind: "answer",
        cardId: "a",
        requestId: optionId,
        input: { askId: c.ask?.id, optionId },
      });
      const finish = api.update(owner, { card: 1, finish: [{ step: "s1" }] });
      if (optionId === "o1") {
        yield* Effect.flip(finish);
        expect((yield* store.get("a")).meta?.sources?.at(-1)?.text).toBe("不行，重做");
        yield* api.update(owner, { card: 1, ask });
      } else yield* finish;
    }
    expect((yield* store.get("a")).steps[0]?.state).toBe("done");
    yield* Effect.flip(api.update(owner, { card: 1, ask: { ...ask, file: "../outside.md" } }));
  }).pipe(Effect.provide(db)),
);
it.effect(
  "accepts a whole one-character quote, never a one-character substring, and forwards approval decisions",
  () =>
    Effect.gen(function* () {
      const { api, store, io, sent } = yield* fixture;
      yield* store.create(active);
      yield* store.change({ kind: "ask", input: { id: "a" } }, (s, at) => ({
        ...s,
        ask: {
          id: "q",
          gate: "approve",
          question: null,
          askedAt: at,
          options: [{ id: "approve", role: "primary" }],
        },
        meta: { runtime: { requestId: "q", threadId: lead } },
      }));
      const answer = { askId: "q", text: "批准", quote: "好" };
      io.origin = () => Effect.succeed({ messages: [msg("好吧")] });
      yield* Effect.flip(api.update(me, { card: 1, answer: { ...answer, option: "approve" } }));
      io.origin = () => Effect.succeed({ messages: [msg("好")] });
      yield* Effect.flip(api.update(me, { card: 1, answer }));
      yield* Effect.flip(
        api.update(me, { card: 1, answer: { askId: "q", text: "批准", option: "approve" } }),
      );
      yield* api.update(me, { card: 1, answer: { ...answer, option: "approve" } });
      expect(sent).toMatchObject([{ decision: "approve", user: true }]);
    }).pipe(Effect.provide(db)),
);
it.effect(
  "uses updated drafts, prior messages and screenshots exactly once and gates large dispatches",
  () =>
    Effect.gen(function* () {
      const { api, store, io, sent, timeline } = yield* fixture;
      const pic = {
        ...msg("", "pic"),
        attachments: [{ id: "pic" }],
      } as unknown as import("./TaskCardModel.ts").Source;
      const recent = [msg("先说第一句", "first"), pic, msg("考虑一下", "second")];
      io.origin = (_, all) => Effect.succeed({ messages: all ? recent : recent.slice(-1) });
      yield* api.open(me, {
        kind: "doc",
        size: "large",
        title: "计划",
        description: "初版",
        project: "Test",
      });
      yield* Effect.flip(api.update(me, { card: 1, send: true }));
      expect(sent).toHaveLength(0);
      expect(timeline).toHaveLength(1);
      expect(timeline[0]?.body).not.toHaveProperty("sent");
      recent.push(msg("改完就派", "last"));
      yield* api.update(me, {
        card: 1,
        description: "改好的",
        allow: [{ gate: "dispatch", quote: "改完就派", standing: false }],
        send: true,
      });
      expect(sent).toHaveLength(1);
      expect(timeline).toHaveLength(2);
      expect(decodeRecord(timeline[1])).toMatchObject({
        threadId: superId,
        body: { kind: "cards", sent: "reply", cards: [{ title: "计划", number: 1 }] },
      });
      expect(timeline[1]?.recordId).not.toBe(timeline[0]?.recordId);
      expect(sent[0]?.text).toMatch(/改好的[\s\S]*先说第一句[\s\S]*考虑一下[\s\S]*改完就派/u);
      expect(sent[0]?.attachments).toHaveLength(1);
      expect((yield* store.list(lead))[0]?.meta?.sources).toHaveLength(4);
      recent.push(msg("另外一件事", "next"));
      yield* api.open(me, {
        kind: "doc",
        size: "small",
        title: "第二件",
        description: "新",
        project: "Test",
        notSameAs: [],
      });
      expect(sent.at(-1)?.text).not.toContain("先说第一句");
      expect(sent.at(-1)?.attachments).toEqual([]);
      io.origin = () => Effect.succeed({ messages: [pic] });
      yield* api.update(me, { card: 1, tell: "用户发了图" });
      expect(sent.at(-1)).toMatchObject({
        text: expect.stringMatching(/#1.*Super Agent/u),
        attachments: pic.attachments,
      });
      expect(sent.at(-1)?.user).not.toBe(true);
    }).pipe(Effect.provide(db)),
);
it.effect(
  "preserves full choices and moves verified forwards before revoking their original authorization",
  () =>
    Effect.gen(function* () {
      const { api, store, io, sent, timeline, ops } = yield* fixture;
      const text = "请继续".repeat(150) + "，直接合并";
      const source = {
        ...msg(text),
        attachments: [{ id: "image" }],
      } as unknown as import("./TaskCardModel.ts").Source;
      io.origin = () => Effect.succeed({ messages: [source] });
      io.readRecord = (_, id) => Effect.succeed(timeline.findLast((r) => r.recordId === id)!);
      const first = yield* store.create(active);
      const second = yield* store.create({ ...active, id: "b", leadThreadId: ThreadId.make("b") });
      const draft = yield* store.create({ ...seed, id: "draft" });
      const act = (recordId: string, kind: string, card = first) =>
        ops.record({
          kind: "record",
          cardId: null,
          requestId: kind + card.id,
          input: { recordId, threadId: superId, action: { kind, card: ops.recordCard(card) } },
        });
      yield* api.read(me, { tell: "转达：" + text, show: "choose" });
      expect(timeline[0]?.body).toMatchObject({ cards: expect.any(Array) });
      if (timeline[0]?.body.kind === "choose") expect(timeline[0].body.cards).toHaveLength(2);
      io.origin = (_, ids) =>
        Effect.succeed({
          messages:
            Array.isArray(ids) && ids.includes(source.messageId)
              ? [source]
              : [msg("不用选", "other")],
        });
      yield* act(timeline[0]!.recordId, "choose");
      io.origin = () => Effect.succeed({ messages: [source] });
      expect(sent[0]?.text).toContain(text);
      expect(sent[0]?.attachments).toEqual(source.attachments);
      let cancels = 0;
      io.cancelMerge = () =>
        Effect.sync(() => {
          cancels++;
        });
      yield* api.update(me, {
        card: 1,
        tell: text,
        clientRequestId: "t",
        allow: [{ gate: "merge", quote: "直接合并", standing: true }],
      });
      expect((yield* store.get("a")).grants).toHaveLength(1);
      yield* Effect.flip(act("t", "move", draft));
      expect(sent).toHaveLength(2);
      yield* act("t", "move", second);
      expect(sent[2]).toMatchObject({
        threadId: second.leadThreadId,
        user: true,
        attachments: source.attachments,
      });
      expect(sent[3]?.text).toContain("作废");
      expect(sent[3]?.user).toBe(true);
      expect(cancels).toBe(1);
      expect((yield* store.get("a")).grants).toEqual([]);
      expect((yield* store.get("a")).meta?.sources).toEqual([]);
      yield* act("t", "resend", second);
      expect(sent.at(-1)).toMatchObject({ user: true, attachments: source.attachments });
    }).pipe(Effect.provide(db)),
);
it.effect("attaches work from a declined prompt, including follow-ups to a finished step", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    const child = ThreadId.make("child");
    yield* store.choose(lead, "asking");
    yield* api.attach(owner, {}, { taskId: "one", threadId: child });
    yield* store.choose(lead, "declined");
    yield* api.attach(owner, {}, { taskId: "two", threadId: child });
    yield* api.open(owner, { kind: "doc", size: "small", title: "继续", description: "继续" });
    const c = (yield* store.list(lead))[0]!;
    expect(c.roles.map((r) => r.taskId)).toEqual(["one", "two"]);
    yield* api.update(owner, {
      expectedRevision: c.revision,
      steps: [{ title: "改" }, { title: "验" }],
      size: "small",
    });
    yield* api.attach(owner, { step: "s1" }, { taskId: "work", threadId: child });
    yield* api.update(owner, { finish: [{ step: "s1" }] });
    expect((yield* api.resolve(owner, {}, child)).step).toBeUndefined();
    expect((yield* api.resolve(owner, { step: "s1" }, child)).step).toBeUndefined();
    yield* Effect.flip(api.resolve(owner, { step: "s1" }, ThreadId.make("other")));
  }).pipe(Effect.provide(db)),
);
it.effect("holds shipping until resume and consumes that permission without open PRs", () =>
  Effect.gen(function* () {
    const { api, store, ops, sent } = yield* fixture;
    yield* store.create(active);
    yield* api.update(owner, {
      size: "large",
      expectedRevision: 1,
      steps: [{ title: "上线", gate: "ship" }],
      ask: { gate: "ship", question: "上线吗" },
    });
    const c = yield* store.get("a");
    expect(c.ask?.options.map((o) => o.id)).toEqual(["ship", "hold"]);
    yield* ops.card({
      kind: "answer",
      cardId: "a",
      requestId: "hold",
      input: { askId: c.ask?.id, optionId: "hold" },
    });
    expect((yield* store.get("a")).waiting?.gate).toBe("ship");
    yield* ops.card({ kind: "start", cardId: "a", requestId: "resume", input: {} });
    expect(sent.at(-1)?.text).toBe("#1 可以上线了，接着做");
    yield* api.update(owner, { card: 1, finish: [{ step: "s1" }] });
    expect((yield* store.get("a")).grants).toEqual([]);
  }).pipe(Effect.provide(db)),
);
it.effect("asks only at the appointed time or on resume and allows undo of an unsent idea", () =>
  Effect.gen(function* () {
    const { api, store, ops, sent } = yield* fixture;
    yield* store.create(active);
    const ask = { question: "请确认", at: "1970-01-01T00:02:00.000Z" };
    yield* api.update(owner, { ask, reason: "周五上午" });
    expect(yield* store.get("a")).toMatchObject({
      stage: "waiting",
      ask: null,
      waiting: { reason: "time", until: ask.at },
    });
    yield* TestClock.adjust("5 minutes");
    expect((yield* store.get("a")).ask?.question).toBe("请确认");
    yield* api.update(owner, { ask: { ...ask, at: "1970-01-01T00:12:00.000Z" } });
    yield* ops.card({ kind: "resume", cardId: "a", requestId: "resume", input: {} });
    expect((yield* store.get("a")).ask?.question).toBe("请确认");
    expect(sent).toHaveLength(0);
    yield* store.create({ ...seed, id: "idea", stage: "idea" });
    for (const kind of ["later", "recall", "undo"])
      yield* ops.card({ kind, cardId: "idea", requestId: kind, input: {} });
    expect((yield* store.get("idea")).stage).toBe("waiting");
  }).pipe(Effect.provide(db)),
);

it.effect("switches provider, accepts QA and reopens a finished card on a new plan", () =>
  Effect.gen(function* () {
    const { api, io, store } = yield* fixture;
    yield* store.create({ ...seed, id: "a" });
    const dispatch = io.prepare;
    io.prepare = (s, id, provider) =>
      provider === "codex"
        ? dispatch(s, id)
        : Effect.succeed({ quota: "Other", alternatives: [{ id: "codex", label: "Codex" }] });
    yield* Effect.flip(api.update(me, { card: 1, send: true }));
    io.origin = () => Effect.succeed({ messages: [msg("换 Codex")] });
    yield* api.update(me, {
      card: 1,
      answer: {
        askId: (yield* store.get("a")).ask!.id,
        text: "换 Codex",
        quote: "换 Codex",
        option: "codex",
      },
    });
    expect((yield* store.get("a")).leadThreadId).toBe(lead);
    yield* api.update(owner, { card: 1, qa: { planVersion: 1, verdict: "needsUser" } });
    io.origin = () => Effect.succeed({ messages: [msg("验收通过", "qa")] });
    yield* api.update(me, {
      card: 1,
      answer: {
        askId: (yield* store.get("a")).ask!.id,
        text: "验收通过",
        quote: "验收通过",
        option: "accept",
      },
    });
    expect((yield* store.get("a")).qa?.verdict).toBe("passed");
    const c = yield* store.change({ kind: "finish", input: { id: "a" } }, (s) => ({
      ...s,
      stage: "done",
    }));
    yield* api.update(owner, {
      card: 1,
      steps: [{ title: "返工" }],
      size: "small",
      expectedRevision: c.revision,
    });
    expect(yield* store.get("a")).toMatchObject({
      stage: "active",
      qa: null,
      grants: [],
      reworking: true,
      reworkCount: 1,
    });
  }).pipe(Effect.provide(db)),
);

it.effect("notifies for grouped questions without permitting a proxy answer", () =>
  Effect.gen(function* () {
    const { io, store, ops, sent } = yield* fixture;
    io.superThread = Effect.succeed(superId);
    const c = yield* store.create(active);
    yield* ops.nativeQuestion(c, lead, {
      type: "user_input_request",
      questions: [{ id: "one" }, { id: "two" }],
      requestId: "multi",
    } as unknown as Parameters<typeof ops.nativeQuestion>[2]);
    expect((yield* store.get("a")).ask).toMatchObject({
      options: [],
      question: "主控有 2 个问题，请到会话里回答",
    });
    expect(sent[0]?.threadId).toBe(superId);
    yield* Effect.flip(
      ops.card({
        kind: "answer",
        cardId: "a",
        requestId: "ans",
        input: { askId: "multi", text: "好" },
      }),
    );
    expect(sent).toHaveLength(1);
  }).pipe(Effect.provide(db)),
);

const encodeResult = Schema.encodeEffect(TaskCardToolResult);
it.effect("reads and answers an approval whose id the agent made longer than our own ids", () =>
  Effect.gen(function* () {
    const { api, store, ops } = yield* fixture;
    const c = yield* store.create(active);
    const askId = "mcp-approval:" + "x".repeat(200);
    yield* ops.nativeQuestion(c, lead, {
      type: "approval_request",
      requestId: askId,
      requestKind: "mcp-elicitation",
      prompt: 'Allow the t3-code MCP server to run tool "task_card_read"?',
      reason: "retry without sandbox?",
    } as unknown as Parameters<typeof ops.nativeQuestion>[2]);
    const result = yield* api.read(me, { card: 1 });
    const shown = yield* encodeResult(result);
    const code = 'Allow VibeBoss to run tool "task_card_read"?';
    expect(shown.cards[0]?.ask).toMatchObject({
      id: askId,
      code,
      detail: "retry without sandbox?",
    });
    expect(Tools.advise(me, result).notice).toContain(code);
    const answer = { card: 1, answer: { askId, text: "可以" } };
    expect(decodeUpdate(answer)).toMatchObject(answer);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "takes a plan whose own approval moved the card on, but not one from before new words",
  () =>
    Effect.gen(function* () {
      const { api, store, ops } = yield* fixture;
      const c = yield* store.create(active);
      const plan = { card: 1, size: "small", steps: [{ title: "写文件" }] } as const;
      yield* ops.nativeQuestion(c, lead, {
        type: "approval_request",
        requestId: "native",
        requestKind: "mcp-elicitation",
        prompt: "Allow?",
      } as unknown as Parameters<typeof ops.nativeQuestion>[2]);
      yield* ops.card({
        kind: "answer",
        cardId: "a",
        requestId: "click",
        input: { askId: "native", optionId: "approve", text: "approve" },
      });
      expect((yield* store.get("a")).revision).toBeGreaterThan(c.revision);
      const planned = yield* api.update(owner, { ...plan, expectedRevision: c.revision });
      expect(planned.cards[0]?.steps).toHaveLength(1);

      const read = (yield* store.get("a")).revision;
      yield* store.change({ kind: "role", input: { id: "a" } }, (s) => ({
        ...s,
        description: "新要求",
      }));
      expect(
        (yield* Effect.flip(api.update(owner, { ...plan, expectedRevision: read }))).code,
      ).toBe("conflict");
    }).pipe(Effect.provide(db)),
);

it.effect.each([
  ["reject", true],
  ["approve", false],
] as const)("%s on an agent's own approval stops the lead: %s", ([optionId, stops]) =>
  Effect.gen(function* () {
    const { io, store, ops } = yield* fixture;
    const interrupts: boolean[] = [];
    io.stop = (_card, _tasks, interrupt) => Effect.sync(() => void interrupts.push(interrupt));
    const c = yield* store.create(active);
    yield* ops.nativeQuestion(c, lead, {
      type: "approval_request",
      requestId: "native",
      requestKind: "command",
      prompt: "printf a > b",
    } as unknown as Parameters<typeof ops.nativeQuestion>[2]);
    const input = { askId: "native", optionId };
    yield* ops.card({ kind: "answer", cardId: "a", requestId: "click", input });
    expect(interrupts).toEqual(stops ? [true] : []);
    expect((yield* store.get("a")).waiting?.reason).toBe(stops ? "paused" : undefined);
  }).pipe(Effect.provide(db)),
);

it.effect("takes a local project's id for this computer and leaves other ids to the links", () =>
  Effect.gen(function* () {
    const { io, api } = yield* fixture;
    const [project] = yield* io.projects;
    const at = (value: string) =>
      api.computer(EnvironmentId.make(value), () => Effect.succeed(EnvironmentId.make("linked")));
    expect(yield* at(project!.id)).toBe(io.environmentId);
    expect(yield* at("another")).toBe("linked");
  }).pipe(Effect.provide(db)),
);

it.effect("refuses rework before changing a card when its conversation is archived", () =>
  Effect.gen(function* () {
    const { io, store, ops } = yield* fixture;
    const before = yield* store.create({ ...active, stage: "done" });
    io.running = () => Effect.fail(Actions.error("undelivered", "archived"));
    yield* Effect.flip(
      ops.card({ kind: "rework", requestId: "again", cardId: "a", input: { text: "修改" } }),
    );
    expect(yield* store.get("a")).toEqual(before);
    expect((yield* store.recover()).deliveries).toEqual([]);
  }).pipe(Effect.provide(db)),
);
it.effect("keeps the stopped workers and the latest lead on undo", () =>
  Effect.gen(function* () {
    const { api, store, ops } = yield* fixture;
    yield* store.create(active);
    yield* api.attach(owner, {}, { taskId: "one" });
    yield* ops.card({ kind: "later", requestId: "stop", cardId: "a", input: {} });
    yield* store.change({ kind: "role", input: { id: "a" } }, (s) => ({
      ...s,
      lead: { running: false },
    }));
    yield* ops.card({ kind: "undo", requestId: "undo", cardId: "a", input: {} });
    expect(yield* store.get("a")).toMatchObject({
      roles: [{ state: "stopped" }],
      lead: { running: false },
    });
  }).pipe(Effect.provide(db)),
);
it.effect("resumes only a paused or blocked task and clears stale status lines on progress", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    yield* store.create(active);
    yield* api.update(owner, {
      size: "small",
      expectedRevision: 1,
      steps: [{ title: "开发" }, { title: "验收" }],
      progress: { state: "waiting", note: "旧备注" },
    });
    const result = yield* api.update(owner, { start: ["s1"] });
    expect(result.cards[0]).toMatchObject({ status: "running", statusLine: "开发" });
    yield* api.update(owner, { state: "waiting", reason: "缺反馈" });
    yield* api.attach(owner, {}, { taskId: "unfinished" });
    expect((yield* store.get("a")).stage).toBe("active");
    yield* store.change({ kind: "hold", input: { id: "a" } }, (s) => ({
      ...s,
      stage: "waiting",
      waiting: { reason: "hold", gate: "merge", autoStart: false, note: "先不合" },
    }));
    yield* api.update(owner, { qa: { planVersion: 1, verdict: "passed" } });
    expect((yield* store.get("a")).waiting).toMatchObject({
      reason: "hold",
      gate: "merge",
      note: "先不合",
    });
  }).pipe(Effect.provide(db)),
);

it.effect("reconciles persisted workers and lead with actual runtime on restart", () =>
  Effect.gen(function* () {
    const { api, io, store, ops } = yield* fixture;
    yield* store.create(active);
    for (const taskId of ["one", "two", "three"]) yield* api.attach(owner, {}, { taskId });
    io.activity = () =>
      Effect.succeed({
        running: false,
        workers: new Map([
          ["one", "done"],
          ["two", "stopped"],
          ["three", "running"],
        ] as const),
      });
    yield* ops.recover(yield* store.recover());
    const c = yield* store.get("a");
    expect(c.lead?.running).toBe(false);
    expect(c.roles.map((r) => r.state)).toEqual(["done", "stopped", "running"]);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "only accepts new approvals after a change of mind, including pinned steps and replans",
  () =>
    Effect.gen(function* () {
      const { api, store, io } = yield* fixture;
      yield* store.create(active);
      const plan = {
        card: 1,
        size: "small" as const,
        steps: [{ title: "合并", gate: "merge" as const }],
      };
      yield* api.update(owner, { ...plan, expectedRevision: 1 });
      const old = { ...msg("做完就合并"), createdAt: "1970-01-01T00:00:00.000Z" };
      const recent = [old];
      io.origin = () => Effect.succeed({ messages: recent });
      const allow = (quote: string) =>
        api.update(owner, { card: 1, allow: [{ gate: "merge", quote, standing: true }] });
      yield* allow(old.text);
      yield* TestClock.adjust("2 seconds");
      yield* api.update(me, { card: 1, revoke: ["merge"] });
      expect((yield* Effect.flip(allow(old.text))).detail).toContain("用户后来改过主意");
      recent.push({ ...msg("合吧", "new"), createdAt: "1970-01-01T00:00:03.000Z" });
      yield* allow("合吧");
      yield* TestClock.adjust("2 seconds");
      const pinned = yield* store.change({ kind: "setAsk", input: { id: "a" } }, (s, at) =>
        Model.setAsk(s, { stepId: "s1" }, true, at),
      );
      expect(pinned.gates.find((g) => g.gate === "merge")).toMatchObject({
        pinned: true,
        ask: true,
      });
      yield* api.update(owner, { ...plan, expectedRevision: pinned.revision });
      expect((yield* store.get("a")).steps.at(-1)?.ask).toBe(true);
      yield* Effect.flip(allow("合吧"));
    }).pipe(Effect.provide(db)),
);

it.effect("refuses an older answer or a previous button as new authorization", () =>
  Effect.gen(function* () {
    const { api, store, io, ops } = yield* fixture;
    yield* store.create(active);
    yield* TestClock.adjust("2 seconds");
    io.origin = () => Effect.succeed({ messages: [msg("发吧")] });
    yield* api.update(owner, { card: 1, ask: { gate: "ship", question: "发吗" } });
    const askId = (yield* store.get("a")).ask!.id;
    expect(
      (yield* Effect.flip(
        api.update(me, { card: 1, answer: { askId, text: "发吧", quote: "发吧", option: "ship" } }),
      )).detail,
    ).toContain("用户后来改过主意");
    yield* ops.card({
      kind: "answer",
      cardId: "a",
      requestId: "yes",
      input: { askId, optionId: "ship" },
    });
    yield* Effect.flip(
      api.update(owner, { card: 1, allow: [{ gate: "ship", quote: "可以发版", standing: true }] }),
    );
  }).pipe(Effect.provide(db)),
);

it.effect("retains a concurrent explicit grant with a non-accepting answer", () =>
  Effect.gen(function* () {
    const { api, store, io } = yield* fixture;
    yield* store.create(active);
    io.origin = () => Effect.succeed({ messages: [msg("方案同意，细节再调")] });
    yield* api.update(owner, {
      card: 1,
      ask: { gate: "plan", question: "通过吗", options: ["没问题", "还有细节"], agree: "没问题" },
    });
    const askId = (yield* store.get("a")).ask!.id;
    yield* api.update(me, {
      card: 1,
      allow: [{ gate: "plan", quote: "方案同意", standing: true }],
      answer: { askId, text: "细节再调", quote: "细节再调", option: "o1" },
    });
    expect((yield* store.get("a")).grants).toMatchObject([{ gate: "plan", quote: "方案同意" }]);
  }).pipe(Effect.provide(db)),
);

const picture = { ...msg("", "pic"), attachments: [{ id: "file" }] } as unknown as Model.Source;
it.effect("uses one turn for two cards, limiting the first card to 40 messages", () =>
  Effect.gen(function* () {
    const { api, store, io, sent } = yield* fixture;
    yield* TestClock.adjust("2 seconds");
    const current = [{ ...picture, text: "两件事做完就合并" }];
    const history = [
      ...Array.from({ length: 50 }, (_, i) => msg(String(i), "old" + i)),
      ...current,
    ];
    io.origin = (_, recent, since) =>
      Effect.succeed({
        messages: recent
          ? history.filter((m) => !since || Date.parse(m.createdAt!) > Date.parse(since))
          : current,
      });
    for (const title of ["文档", "图片"]) {
      const result = yield* api.open(me, {
        kind: "doc",
        title,
        project: "Test",
        description: title,
        size: "small",
        allow: [{ gate: "merge", quote: current[0]!.text, standing: true }],
        notSameAs: [],
      });
      const c = yield* store.get(result.cards[0]!.id);
      expect(c.meta?.sources).toHaveLength(title === "文档" ? 40 : 1);
      expect(c.grants[0]?.source?.messageId).toBe(picture.messageId);
      expect(sent.at(-1)?.attachments).toEqual(picture.attachments);
    }
  }).pipe(Effect.provide(db)),
);

it.effect.each([true, false])("adopts the latest draft through a single route, user=%s", (byUser) =>
  Effect.gen(function* () {
    const { api, store, io, ops, sent } = yield* fixture;
    yield* store.create({ ...active, followed: true });
    const draft = { versionId: "v1", label: "第 1 稿", draftNumber: 1, threadId: lead };
    io.origin = () => Effect.succeed({ messages: [picture, msg("要第一稿")] });
    io.versions = () => Effect.succeed([draft]);
    io.adopt = (input, context) =>
      ops
        .adopt({
          taskCardId: "a",
          threadId: lead,
          adoption: { requestId: input.requestId, versionId: input.versionId, slot: 1 },
          message: "采用第 1 稿",
          ...context,
        })
        .pipe(Effect.mapError((e) => Actions.error("failed", e.message)));
    yield* api.update(owner, {
      card: 1,
      ask: { gate: "pick", question: "哪一稿", options: ["一", "二"] },
    });
    const q = (yield* store.get("a")).ask!;
    expect(q.options).toEqual([]);
    io.versions = () => Effect.succeed([{ ...draft, versionId: "v2" }]);
    yield* api.update(me, {
      card: 1,
      answer: {
        askId: q.id,
        versionId: "v1",
        text: "采用第一稿",
        ...(byUser ? { quote: "要第一稿" } : {}),
      },
    });
    const c = yield* store.get("a");
    expect(c.picks.at(-1)?.versionId).toBe("v2");
    expect(sent.at(-1)?.attachments).toEqual(picture.attachments);
    expect(c.grants).toHaveLength(byUser ? 1 : 0);
    expect(!!(yield* store.lastButtonReply)).toBe(byUser);
    if (byUser) expect(c.grants[0]?.quote).toBe("要第一稿");
    else expect(sent.at(-1)?.text).toContain("Super Agent 代答");
  }).pipe(Effect.provide(db)),
);
it.effect(
  "withdraws paraphrases by ID including separate pictures, older grants and pending merges",
  () =>
    Effect.gen(function* () {
      const { api, store, io, ops, timeline, sent } = yield* fixture;
      yield* store.create(active);
      const grant = msg("直接合并", "allow");
      io.origin = (_, recent) =>
        Effect.succeed({ messages: [...(recent ? [grant] : []), picture, msg("请看图")] });
      io.readRecord = (_, id) => Effect.succeed(timeline.findLast((r) => r.recordId === id)!);
      yield* api.update(me, {
        card: 1,
        tell: "帮我处理一下",
        clientRequestId: "t",
        allow: [{ gate: "merge", quote: grant.text, standing: true }],
      });
      expect(sent[0]?.user).not.toBe(true);
      expect(sent[0]?.attachments).toEqual(picture.attachments);
      const before = yield* store.change({ kind: "queued", input: { id: "a" } }, (s, at) => ({
        ...s,
        qa: {
          at,
          planVersion: s.planVersion,
          verdict: "passed",
          commits: [],
          selfChecked: false,
          unverified: [],
        },
        meta: {
          ...s.meta,
          merges: [
            {
              id: "pending",
              state: "waiting",
              approved: true,
              number: 1,
              projectId,
              host: "github.com",
              repository: "org/test",
              expectedHeadSha: "a",
              pins: [{ number: 1, headSha: "a", baseBranch: "main" }],
              planVersion: s.planVersion,
            },
          ],
        },
      }));
      expect(before.meta?.merges).toHaveLength(1);
      yield* ops.record({
        kind: "record",
        cardId: null,
        requestId: "withdraw",
        input: { threadId: superId, recordId: "t", action: { kind: "withdraw" } },
      });
      const after = yield* store.get("a");
      expect(after.grants).toEqual([]);
      expect(after.meta?.sources).toEqual([]);
      expect(after.meta?.merges).toBeUndefined();
    }).pipe(Effect.provide(db)),
);
const decodeUpdate = Schema.decodeUnknownSync(TaskCardUpdateInput);
const decodeRecord = Schema.decodeUnknownSync(TaskCardRecord);
it("preserves explicit rework and delayed choice message IDs on the wire", () => {
  const update = { card: 1, tell: "重做", rework: true };
  expect(decodeUpdate(update)).toEqual(update);
  const choice = {
    threadId: superId,
    revision: 1,
    recordId: "choice",
    body: {
      kind: "choose",
      cards: [],
      question: "哪张",
      picked: null,
      allowNew: true,
      messageIds: [picture.messageId],
    },
  };
  expect(decodeRecord(choice)).toEqual(choice);
});
it.effect("takes a lead's new plan even when it repeats the Super Agent's own fields", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    yield* store.create(active);
    yield* api.update(owner, {
      card: 1,
      size: "small",
      expectedRevision: 1,
      tell: "改成白色",
      rework: true,
      steps: [{ title: "记录白色" }],
    });
    const card = yield* store.get("a");
    expect(card.steps.map((s) => s.title)).toContain("记录白色");
    expect(card.reworkCount).toBe(0);
    const refused = yield* Effect.flip(api.update(owner, { card: 1, rework: true }));
    expect(refused.detail).toContain("直接交 steps");
  }).pipe(Effect.provide(db)),
);
it.effect("takes a whole rework in one call: a numbered new step, old ticks and the report", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    yield* store.create(active);
    yield* api.update(owner, {
      card: 1,
      size: "small",
      expectedRevision: 1,
      steps: [{ title: "选颜色" }],
    });
    yield* api.update(owner, { card: 1, finish: [{ step: "s1", note: "蓝色" }] });
    const plan = {
      card: 1,
      size: "small" as const,
      steps: [{ title: "核对" }, { id: "s1", title: "选颜色" }, { id: "s2", title: "改成白色" }],
      finish: [{ step: "s1", note: "保留" }, { step: "s2", note: "白色" }, { step: "s3" }],
    };
    yield* api.update(owner, { ...plan, expectedRevision: (yield* store.get("a")).revision });
    const { steps, revision } = yield* store.get("a");
    expect(steps.map(({ id, title, state, note }) => [id, title, state, note])).toEqual([
      ["s1", "选颜色", "done", "蓝色"],
      ["s3", "核对", "done", undefined],
      ["s2", "改成白色", "done", "白色"],
    ]);
    const twice = [
      { id: "s7", title: "甲" },
      { id: "s7", title: "乙" },
    ];
    yield* Effect.flip(
      api.update(owner, { card: 1, size: "small", expectedRevision: revision, steps: twice }),
    );
    yield* Effect.flip(api.update(owner, { card: 1, finish: [{ step: "s9" }] }));
  }).pipe(Effect.provide(db)),
);
it.effect("takes a lead's finished step even when it repeats the answer it was sent", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    yield* store.create(active);
    yield* api.update(owner, {
      card: 1,
      size: "small",
      expectedRevision: 1,
      steps: [{ title: "选定字体" }],
    });
    const repeated = { askId: "answered-before", text: "宋体", quote: "#1 宋体" };
    const refused = yield* Effect.flip(api.update(owner, { card: 1, answer: repeated }));
    expect(refused.code).toBe("conflict");
    expect(refused.detail).toContain("s1 选定字体");
    yield* api.update(owner, {
      card: 1,
      answer: repeated,
      finish: [{ step: "s1", note: "用户选了宋体。" }],
    });
    expect((yield* store.get("a")).steps[0]?.state).toBe("done");
  }).pipe(Effect.provide(db)),
);
it.effect.each(["plan", "pick"] as const)(
  "a lead may cite the very message that answered its open %s question, and nothing before it",
  (gate) =>
    Effect.gen(function* () {
      const { api, store, io, sent } = yield* fixture;
      yield* store.create(active);
      yield* TestClock.adjust("5 seconds");
      yield* api.update(owner, {
        card: 1,
        size: "small",
        expectedRevision: 1,
        steps: [{ title: "先问用户", gate }],
      });
      yield* api.update(owner, { card: 1, ask: { gate, question: "可以吗" } });
      yield* TestClock.adjust("5 seconds");
      const said = { ...msg("同意，就按这个做", "said"), createdAt: "1970-01-01T00:00:09.000Z" };
      const before = { ...msg("随便你", "before"), createdAt: "1970-01-01T00:00:03.000Z" };
      io.origin = () => Effect.succeed({ messages: [before, said] });
      const askId = (yield* store.get("a")).ask!.id;
      yield* api.update(me, {
        card: 1,
        answer: { askId, text: "同意现有方案，立即派出", quote: said.text },
      });
      // The lead can only cite what it was shown.
      expect(sent.at(-1)?.text).toContain("用户原话：「" + said.text + "」");
      const finish = { card: 1, finish: [{ step: "s1" }] };
      yield* Effect.flip(api.update(owner, finish));
      const old = { gate, quote: before.text, standing: false };
      yield* Effect.flip(api.update(owner, { ...finish, allow: [old] }));
      yield* api.update(owner, { ...finish, allow: [{ ...old, quote: said.text }] });
      expect((yield* store.get("a")).steps[0]?.state).toBe("done");
    }).pipe(Effect.provide(db)),
);
it.effect("picking one of a lead's own options settles the step that asked for it", () =>
  Effect.gen(function* () {
    const { api, store, ops } = yield* fixture;
    yield* store.create(active);
    yield* api.update(owner, {
      card: 1,
      size: "small",
      expectedRevision: 1,
      steps: [{ title: "选栏目", gate: "pick" }],
    });
    // Seen from a real lead: the gate written where the time goes, so the click settled nothing.
    const ask = { question: "选哪个", options: ["晨间", "午后"] };
    const misplaced = yield* Effect.flip(
      api.update(owner, { card: 1, ask: { ...ask, at: "pick", agree: "晨间" } }),
    );
    expect(misplaced.detail).toContain("gate");
    const ungated = yield* Effect.flip(
      api.update(owner, { card: 1, ask: { ...ask, agree: "晨间" } }),
    );
    expect(ungated.detail).toContain("gate");
    yield* api.update(owner, { card: 1, ask: { ...ask, gate: "pick" } });
    expect((yield* store.get("a")).ask?.options.map((o) => o.label)).toEqual(["晨间", "午后"]);
    yield* ops.card({
      kind: "answer",
      cardId: "a",
      requestId: "click",
      input: { askId: (yield* store.get("a")).ask!.id, optionId: "o1" },
    });
    yield* api.update(owner, { card: 1, finish: [{ step: "s1" }] });
    expect((yield* store.get("a")).steps[0]?.state).toBe("done");
  }).pipe(Effect.provide(db)),
);
it.effect("stopping at a failure also stops the members still at work on the card", () =>
  Effect.gen(function* () {
    const { api, store, ops, stops } = yield* fixture;
    yield* store.create(active);
    yield* api.attach(owner, {}, { taskId: "still-running", role: "implementation" });
    yield* api.update(owner, { card: 1, state: "error", reason: "one failed" });
    yield* ops.card({
      kind: "answer",
      cardId: "a",
      requestId: "halt",
      input: { askId: (yield* store.get("a")).ask!.id, optionId: "stop" },
    });
    const card = yield* store.get("a");
    expect(stops).toEqual(["still-running"]);
    expect(card.stage).toBe("waiting");
    expect(card.roles.map((r) => r.state)).toEqual(["stopped"]);
  }).pipe(Effect.provide(db)),
);
it.effect("keeps a lead's stale answer away from the question that is open now", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    yield* store.create(active);
    yield* api.update(owner, { card: 1, ask: { gate: "check", question: "ok?" } });
    const refused = yield* Effect.flip(
      api.update(owner, {
        card: 1,
        answer: { askId: "answered-before", text: "宋体" },
        state: "done",
      }),
    );
    expect(refused.code).toBe("conflict");
    expect((yield* store.get("a")).ask?.gate).toBe("check");
  }).pipe(Effect.provide(db)),
);
it.effect("cannot reuse a consumed once-only approval for a later step", () =>
  Effect.gen(function* () {
    const { api, store, io } = yield* fixture;
    yield* store.create(active);
    io.origin = () => Effect.succeed({ messages: [msg("只通过这次方案")] });
    yield* TestClock.adjust("2 seconds");
    const allow = [{ gate: "plan" as const, quote: "只通过这次方案", standing: false }];
    yield* api.update(owner, {
      card: 1,
      size: "large",
      expectedRevision: 1,
      steps: [{ title: "方案", gate: "plan" }, { title: "开发" }],
      allow,
    });
    yield* api.update(owner, { card: 1, finish: [{ step: "s1" }] });
    expect((yield* store.get("a")).grants).toEqual([]);
    yield* Effect.flip(api.update(owner, { card: 1, allow }));
  }).pipe(Effect.provide(db)),
);

it.effect.each(["rework", "不行"] as const)(
  "returns to active work after a QA reply of %s",
  (option) =>
    Effect.gen(function* () {
      const { api, store, io } = yield* fixture;
      yield* store.create(active);
      yield* api.update(owner, { card: 1, qa: { planVersion: 1, verdict: "needsUser" } });
      const askId = (yield* store.get("a")).ask!.id;
      io.origin = () => Effect.succeed({ messages: [msg(option)] });
      yield* api.update(me, {
        card: 1,
        answer: { askId, text: option, quote: option, ...(option === "rework" ? { option } : {}) },
      });
      expect(yield* store.get("a")).toMatchObject({
        stage: "active",
        qa: null,
        ask: null,
        reworkCount: option === "rework" ? 1 : 0,
      });
    }).pipe(Effect.provide(db)),
);

it.effect.each([true, false])(
  "delivers task notices outside user responses, available=%s",
  (available) =>
    Effect.gen(function* () {
      const { api, store, io } = yield* fixture;
      const queued: Actions.Message[] = [];
      io.superThread = Effect.succeed(superId);
      io.send = (m) =>
        Effect.gen(function* () {
          if (!available) return yield* Actions.error("failed", "offline");
          expect(Actions.messageDelivery(m, true)).toEqual({
            mode: "queue",
            createdBy: "system",
            creationSource: "server",
          });
          queued.push(m);
        });
      yield* store.create(active);
      const updated = yield* api.update(owner, { card: 1, ask: { question: "哪个？" } });
      expect(updated.cards[0]?.status).toBe("confirm");
      expect((yield* store.get("a")).undelivered).toBeUndefined();
      expect(queued).toHaveLength(available ? 1 : 0);
      expect((yield* store.recover()).deliveries).toEqual([]);
    }).pipe(Effect.provide(db)),
);

it.effect("only posts a proxy answer after it succeeds and sends cancellation as the user", () =>
  Effect.gen(function* () {
    const { api, store, timeline, sent, ops } = yield* fixture;
    yield* store.create(active);
    yield* api.update(owner, { card: 1, ask: { question: "哪一个？" } });
    const c = yield* store.change({ kind: "native", input: { id: "a" } }, (s) => ({
      ...s,
      meta: { runtime: { requestId: s.ask!.id, threadId: lead, multiple: true } },
    }));
    yield* Effect.flip(api.update(me, { card: 1, answer: { askId: c.ask!.id, text: "第一个" } }));
    expect(timeline.some((r) => r.body.kind === "answered")).toBe(false);
    yield* ops.card({ kind: "drop", cardId: "a", requestId: "cancel", input: {} });
    expect(sent.at(-1)?.user).toBe(true);
  }).pipe(Effect.provide(db)),
);

it.effect.each(["plan", "ship", "check"] as const)(
  "requires agreement metadata for custom %s options",
  (gate) =>
    Effect.gen(function* () {
      const { api, store } = yield* fixture;
      yield* store.create(active);
      const ask = { gate, question: "可以吗", options: ["可以", "先等等"] };
      expect((yield* Effect.flip(api.update(owner, { card: 1, ask }))).detail).toContain("agree");
      yield* api.update(owner, { card: 1, ask: { ...ask, agree: "可以" } });
      expect((yield* store.get("a")).ask?.agree).toBe("o0");
    }).pipe(Effect.provide(db)),
);

it.effect(
  "closes a pending card invitation on explicit creation and tells the lead how to quote approval",
  () =>
    Effect.gen(function* () {
      const { api, store, timeline } = yield* fixture;
      yield* store.saveSettings({ kind: "directCards", directCards: "ask" });
      yield* api.automatic(owner);
      yield* api.open(owner, {
        kind: "feature",
        size: "large",
        description: "Ship",
        title: "Ship",
      });
      expect(timeline.filter((r) => r.body.kind === "wantCard").at(-1)?.body).toMatchObject({
        state: "carded",
      });
      const [c] = yield* store.list(lead);
      yield* api.update(owner, {
        card: 1,
        steps: [{ title: "方案", gate: "plan" }],
        size: "large",
        expectedRevision: c!.revision,
      });
      expect(
        (yield* Effect.flip(api.update(owner, { card: 1, finish: [{ step: "s1" }] }))).detail,
      ).toContain("allow");
    }).pipe(Effect.provide(db)),
);

it.effect("rejects a negation cut out of a forward, including after choosing a card", () =>
  Effect.gen(function* () {
    const { api, store, io, ops, timeline, sent } = yield* fixture;
    const c = yield* store.create(active);
    io.origin = () => Effect.succeed({ messages: [msg("不要合并")] });
    const rejected = yield* Effect.flip(api.update(me, { card: 1, tell: "合并", rework: true }));
    expect(rejected.detail).toContain("转达要用完整的一句");
    expect(yield* store.get("a")).toEqual(c);
    expect(timeline).toEqual([]);
    io.readRecord = () =>
      Effect.succeed({
        threadId: superId,
        recordId: "old",
        revision: 1,
        body: {
          kind: "choose",
          cards: [ops.recordCard(c)],
          picked: null,
          allowNew: true,
          question: "哪一张",
          tell: "合并",
          messageIds: [user.messageId],
        },
      });
    const retry = yield* Effect.flip(
      ops.record({
        kind: "record",
        cardId: null,
        requestId: "choose",
        input: {
          threadId: superId,
          recordId: "old",
          action: { kind: "choose", card: ops.recordCard(c) },
        },
      }),
    );
    expect(retry.detail).toContain("转达要用完整的一句");
    expect(sent).toEqual([]);
  }).pipe(Effect.provide(db)),
);
it.effect("forwards a complete clause or consecutive clauses with user attribution", () =>
  Effect.gen(function* () {
    const { api, store, io, sent } = yield* fixture;
    yield* store.create(active);
    const original = msg("灵动岛加个阴影，页脚先别动。");
    io.origin = () => Effect.succeed({ messages: [original] });
    for (const tell of ["灵动岛加个阴影", "灵动岛加个阴影，页脚先别动"]) {
      yield* api.update(me, { card: 1, tell });
      expect(sent.at(-1)).toMatchObject({ user: true, text: "#1 " + tell });
      expect(Tools.peerSources([original], { card: 1, tell })).toEqual([original]);
    }
  }).pipe(Effect.provide(db)),
);
it("forwards words the user put in quotation marks, without letting them approve anything", () => {
  const original = msg("帮我把原话「请问受众是谁？只回答一句，不改内容。」转给其中一件");
  const tell = "请问受众是谁？只回答一句，不改内容。";
  expect(Tools.peerSources([original], { card: 1, tell })).toEqual([original]);
  expect(Tools.peerSources([original], { card: 1, tell: "受众是谁？" })).toMatchObject({
    code: "forbidden",
  });
  expect(
    Tools.peerSources([msg("先别点“合并”")], {
      card: 1,
      allow: [{ gate: "merge", quote: "合并", standing: false }],
    }),
  ).toMatchObject({ code: "forbidden" });
});
it("rejects partial user forwards before sending them to a linked computer", () => {
  expect(Tools.peerSources([msg("不要合并")], { card: 1, tell: "合并" })).toMatchObject({
    code: "forbidden",
    detail: expect.stringContaining("转达要用完整的一句"),
  });
});
it("shows one-time and standing approval examples to the model on both grant tools", () => {
  for (const tool of [toolkit.tools.task_card_open, toolkit.tools.task_card_update]) {
    const description = Tool.getDescription(tool);
    expect(description).toMatch(/allow\.standing.*true.*做完就合并.*以后都直接发/u);
    expect(description).toMatch(/false.*可以合并/u);
  }
});

const sentRecord = Effect.gen(function* () {
  const { store, ops, io, timeline, sent, starts } = yield* fixture;
  const first = ops.recordCard(yield* store.create({ ...seed, id: "a" }));
  const other = {
    ...first,
    environmentId: EnvironmentId.make("remote"),
    title: "Remote",
    number: 2,
  };
  const source: TaskCardRecord = {
    threadId: superId,
    recordId: "original",
    revision: 5,
    body: { kind: "cards", cards: [first, other] },
  };
  io.readRecord = () => Effect.succeed(source);
  const api = connection(
    store,
    {
      canMerge: false,
      lead: () => Effect.succeed({ projectId, title: "Lead" }),
      projectTitle: () => Effect.succeed("Test"),
    },
    ops,
  );
  const click = (
    cards: readonly { id: string; environmentId: EnvironmentId }[],
    clientRequestId = "sent-request",
  ) =>
    api[TASK_CARD_METHODS.vibebossTaskCardsActOnRecord]({
      threadId: superId,
      recordId: source.recordId,
      clientRequestId,
      action: { kind: "sent", cards },
    });
  return { first, other, source, click, timeline, sent, starts };
});
it.effect.each([true, false])(
  "records only dispatched cards in the original order once, batch %s",
  (batch) =>
    Effect.gen(function* () {
      const { first, other, source, click, timeline, sent, starts } = yield* sentRecord;
      const refs = (batch ? [other, first] : [other]).map(({ id, environmentId }) => ({
        id,
        environmentId,
      }));
      const row = yield* click(refs);
      expect(yield* click(refs)).toEqual(row);
      expect(row.recordId).not.toBe(source.recordId);
      expect(decodeRecord(row)).toEqual({
        threadId: superId,
        recordId: row.recordId,
        revision: 1,
        body: { kind: "cards", sent: "click", cards: batch ? [first, other] : [other] },
      });
      expect(timeline).toEqual([row]);
      expect(sent).toEqual([]);
      expect(starts).toEqual([]);
      expect(source.body).not.toHaveProperty("sent");
      if (batch) expect(taskCardRecordText(row)).toBe(taskCardRecordText(source));
    }).pipe(Effect.provide(db)),
);
it.effect("rejects empty or unrelated dispatched refs without recording a partial batch", () =>
  Effect.gen(function* () {
    const { first, click, timeline } = yield* sentRecord;
    yield* Effect.flip(click([], "empty"));
    yield* Effect.flip(click([first, { ...first, id: "unknown" }], "wrong-card"));
    yield* Effect.flip(
      click([first, { ...first, environmentId: EnvironmentId.make("third") }], "wrong-host"),
    );
    expect(timeline).toEqual([]);
  }).pipe(Effect.provide(db)),
);
it.effect("does not announce a reply dispatch when its first message failed", () =>
  Effect.gen(function* () {
    const { api, io, store, timeline } = yield* fixture;
    yield* store.create({ ...seed, id: "a" });
    io.send = () => Actions.error("undelivered", "delivery failed");
    const request = { card: 1, send: true, clientRequestId: "failed-dispatch" } as const;
    expect((yield* Effect.flip(api.update(me, request))).code).toBe("undelivered");
    expect((yield* api.update(me, request)).cards[0]?.undelivered).toBe("delivery failed");
    expect(timeline).toEqual([]);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "reminds only the Super Agent to recommend an option on cards that wait for the user",
  () =>
    Effect.gen(function* () {
      const { api, store } = yield* fixture;
      yield* store.create(active);
      expect(Tools.advise(me, yield* api.read(me, { card: 1 })).notice).toBeUndefined();
      yield* api.update(owner, {
        card: 1,
        ask: {
          gate: "pick",
          question: "用哪个",
          options: ["猫", "狗"],
          detail: "建议选猫，更好认",
        },
      });
      const result = yield* api.read(me, { card: 1 });
      expect(result.cards[0]?.ask?.detail).toBe("建议选猫，更好认");
      const list = yield* api.read(me, { status: "needsUser" });
      expect(list.cards).toEqual([]);
      expect(list.notice).toContain("按卡号读详情");
      expect(list.notice).toContain("#1");
      expect(Tools.advise(me, result).notice).toContain("#1");
      expect(Tools.advise(owner, result).notice).toBeUndefined();
    }).pipe(Effect.provide(db)),
);

it.effect("TaskCardTools.read prefers explicit card references to an unrelated search", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    yield* store.create(active);
    for (const reference of [{ card: 1 }, { cards: ["a"] }]) {
      const result = yield* api.read(me, { ...reference, query: "another-computer" });
      expect(result.cards.map((c) => c.id)).toEqual(["a"]);
    }
    expect((yield* api.read(me, { query: "another-computer" })).cards).toEqual([]);
  }).pipe(Effect.provide(db)),
);

it.effect("TaskCardTools.read hides unrelated cards from members just like missing cards", () =>
  Effect.gen(function* () {
    const { api, store } = yield* fixture;
    yield* store.create(active);
    const caller = { ...me, threadId: ThreadId.make("unrelated"), role: "member" as const };
    for (const card of [1, 999]) {
      expect(yield* Effect.flip(api.read(caller, { card }))).toMatchObject({
        code: "not_found",
        detail: "No card with that number that you can read.",
      });
    }
  }).pipe(Effect.provide(db)),
);

it.effect(
  "TaskCardTools.read rejects truncated choices before publishing and allows paraphrases",
  () =>
    Effect.gen(function* () {
      const { api, store, io, timeline } = yield* fixture;
      yield* store.create(active);
      io.origin = () => Effect.succeed({ messages: [msg("请不要现在上线。")] });
      const read = (tell: string) => api.read(me, { card: 1, show: "choose", tell });
      expect(yield* Effect.flip(read("现在上线"))).toMatchObject({ code: "forbidden" });
      expect(timeline).toHaveLength(0);
      yield* read("用户希望先暂缓发布。");
      expect(timeline.map((r) => r.body)).toMatchObject([
        { kind: "choose", tell: "用户希望先暂缓发布。" },
      ]);
    }).pipe(Effect.provide(db)),
);

it.effect("tells the lead that a started idea no longer waits", () =>
  Effect.gen(function* () {
    const { ops, store, sent } = yield* fixture;
    yield* store.create({ ...seed, id: "a" });
    yield* ops.card({ kind: "start", cardId: "a", requestId: "a", input: {} });
    expect(sent.at(-1)!.text).not.toContain("现在开始");
    yield* store.create({
      ...seed,
      id: "b",
      stage: "idea",
      meta: { sources: [{ ...msg("先记着，不要执行", "idea"), threadId: me.threadId }] },
    });
    yield* ops.card({ kind: "start", cardId: "b", requestId: "b", input: {} });
    expect(sent.at(-1)!.text).toContain("先记着，不要执行");
    expect(sent.at(-1)!.text).toContain("用户已经同意现在开始");
  }).pipe(Effect.provide(db)),
);
