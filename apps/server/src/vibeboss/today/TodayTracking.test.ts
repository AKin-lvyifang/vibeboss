// @effect-diagnostics globalDate:off globalDateInEffect:off nodeBuiltinImport:off - isolated snapshots and fixed local dates.
import { VibeBossError, type VibeBossTodayTodo } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { onTestFinished, vi } from "vite-plus/test";
import * as Config from "../../config.ts";
import * as Settings from "../../serverSettings.ts";
import * as Lark from "./LarkAgent.ts";
import * as Mac from "./MacCalendar.ts";
import * as Today from "./Today.ts";
import * as Doubao from "./TodayDoubao.ts";
import { attentionTodos } from "./TodayAttention.ts";
import { mergedReader } from "./TodayEvidence.ts";
import { applyTodoDrafts, followupCandidates, type FactMessage, type Draft } from "./TodayLogic.ts";
import { restoreDrafts } from "./TodayMessageIds.ts";
import { shelveQuietTodos } from "./TodayShelving.ts";

const end = "2026-12-09T09:00:00+08:00";
const day = new Date(2026, 11, 9, 9);
const base: VibeBossTodayTodo = {
  id: "task",
  title: "给出评审结论",
  source: "lark",
  project: "示例项目",
  tier: "mid",
  due: null,
  createdAt: "2026-12-01T08:00:00+08:00",
  done: false,
  messages: [],
  people: [],
  why: "",
  background: "",
  asks: [],
  waiting: "",
  chat: "设计组",
  chatId: "chat",
};
const clock = () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(day);
  onTestFinished(() => {
    vi.useRealTimers();
  });
};
const message = (id: string, text: string, fromSelf?: boolean, at = end): FactMessage => ({
  id,
  text,
  fromSelf,
  at,
  chatId: "chat",
  chat: "设计组",
  chatType: "group",
  senderType: "user",
  sender: fromSelf ? "本人" : "同事",
  link: "https://example.test/message/" + id,
});
const finished = { todo: "T1", messageId: "result", finished: true, finishKind: "selfReply" };
function batch(todo: VibeBossTodayTodo, messages: FactMessage[], drafts: Draft[], autoDone = true) {
  return applyTodoDrafts({
    todos: [todo],
    candidates: [{ alias: "T1", todo }],
    drafts,
    facts: { messages, gaps: [], end },
    projectRules: {},
    autoDone,
    now: end,
    newId: () => "new",
  }).todos;
}
const delivered = message("result", "结论是采用方案 A，评审稿已发到群里。", true);
const more = message("more", "请再补一份成本明细。", false, "2026-12-09T09:10:00+08:00");
it("accepts only a verified completion record and quotes the actual source", () => {
  const [todo] = batch(base, [delivered], [{ ...finished, title: "误入新建" }]);
  assert.equal(todo?.doneBy, "auto");
  assert.deepInclude(todo?.doneProof, {
    kind: "lark",
    label: "selfReply",
    quote: delivered.text,
    who: delivered.sender,
    at: delivered.at,
    link: delivered.link,
  });
  for (const [fact, draft] of [
    [message("result", "收到。", true), finished],
    [message("result", '{"text":"好的，收到。"}', true), finished],
    [message("result", "评审稿已发"), finished],
    [delivered, { ...finished, todo: "T2", title: "新任务" }],
    [delivered, { ...finished, messageId: "假编号", title: "新任务" }],
    [delivered, { ...finished, finishKind: "confirmed" }],
  ] as const)
    assert.deepEqual(batch(base, [fact], [draft]), [base]);
  assert.isFalse(batch(base, [delivered], [finished], false)[0]!.done);
  const confirmed = batch(
    base,
    [message("result", "验收通过，问题已解决。", false)],
    [{ ...finished, finishKind: "confirmed" }],
  );
  assert.equal(confirmed[0]?.doneProof?.label, "confirmed");
  assert.isFalse(batch({ ...base, source: "reminders" }, [delivered], [finished])[0]!.done);
});

it("applies proof and subsequent requirements in source time across and within batches", () => {
  const request = { todo: "T1", messageId: "more", title: "补成本" };
  const done = batch(base, [delivered], [finished])[0]!;
  for (const [todo] of [
    batch(done, [more], [request]),
    batch(base, [delivered, more], [request, finished]),
  ]) {
    assert.isFalse(todo!.done);
    assert.isUndefined(todo!.doneProof);
    assert.isUndefined(todo!.autoDoneOff);
    assert.equal(todo!.newsAt, end);
  }
  const older = { ...more, at: "2026-12-09T08:59:00+08:00" };
  assert.isTrue(batch(done, [older], [request])[0]!.done);
  assert.isFalse(batch(batch(base, [more], [request])[0]!, [delivered], [finished])[0]!.done);
  const latest = { ...base, done: true, doneAt: end };
  const result = applyTodoDrafts({
    todos: [latest],
    candidates: [{ alias: "T1", todo: base }],
    drafts: [finished],
    facts: { messages: [delivered], gaps: [] },
    projectRules: {},
    now: end,
    newId: () => "new",
  });
  assert.deepEqual(result.todos, [latest]);
});

it("shelves only quiet normal Lark work from a fully read chat and revives it on progress", () => {
  const facts = { chats: [{ id: "chat", name: "设计组", mode: "group" }], gaps: [], messages: [] };
  const variations: Partial<VibeBossTodayTodo>[] = [
    { tier: "hi" },
    { due: { date: "2026-12-20", time: "12:00" } },
    { source: "manual" },
    { source: "reminders" },
    { reminderId: "mac" },
    { chatId: "not-read" },
    { done: true },
    { shelfOff: true },
    { createdAt: "2026-12-02T09:00:01+08:00" },
    { messages: [more] },
    { tier: "lo" },
  ];
  const todos = [base, ...variations.map((v, i) => ({ ...base, ...v, id: String(i) }))];
  const result = shelveQuietTodos(todos, facts, [], end);
  assert.equal(result.shelved, 1);
  assert.equal(result.todos[0]?.shelvedAt, end);
  assert.deepEqual(result.todos.slice(1), todos.slice(1));
  assert.equal(
    shelveQuietTodos(
      [base],
      { ...facts, gaps: [{ scope: "chat", chatId: "chat", error: "未读全" }] },
      [],
      end,
    ).shelved,
    0,
  );
  assert.equal(shelveQuietTodos([base], facts, ["chat"], end).shelved, 0);
  assert.equal(
    shelveQuietTodos([base], { ...facts, skippedChatIds: ["chat"] }, [], end).shelved,
    0,
  );
  const old = result.todos[0]!;
  const others = Array.from({ length: 85 }, (_, i) => ({
    ...base,
    id: String(i),
    chatId: "other",
    createdAt: end,
  }));
  assert.equal(
    followupCandidates([...others, old], Date.parse(end), Date.parse(end), [more])[0]!.todo.id,
    old.id,
  );
  const [revived] = batch(old, [more], [{ todo: "T1", title: "还有新要求", messageId: "more" }]);
  assert.isUndefined(revived!.shelvedAt);
  assert.isUndefined(revived!.shelfOff);
  assert.equal(revived!.newsAt, end);
});

it("uses distinct verified requests after the last self response and does not infer a wait from old messages", () => {
  const important = { ...base, tier: "hi" as const, messages: [more] };
  assert.deepEqual(attentionTodos([important], day), []);
  const a = message("a", "请给结论", false),
    b = { ...more, id: "b" };
  const rows = [a, b, delivered];
  const t = batch(
    important,
    rows,
    restoreDrafts(
      [
        {
          todo: "T1",
          title: "还需结论",
          messageId: "M1",
          relatedMessageIds: ["M2"],
          requestIds: ["M1", "M1", "M2", "M999", "M3"],
        },
      ],
      rows,
    ),
  )[0]!;
  assert.isTrue(t.messages.some((m) => m.id === b.id && m.link === b.link));
  const reason = attentionTodos([t], day)[0]?.reasons[0];
  assert.deepInclude(reason, { kind: "awaitingReply", who: "同事", count: 2 });
  const reply = { ...delivered, at: "2026-12-09T10:00:00+08:00" };
  const [cleared] = batch(
    t,
    [reply],
    restoreDrafts([{ todo: "T1", messageId: "M1", waitingOnly: true, replyId: "M1" }], [reply]),
  );
  assert.deepEqual(attentionTodos([cleared!], day), []);
  assert.equal(cleared!.lastReplyAt, reply.at);
});

const event: Mac.MacEvent = {
  id: "meeting",
  title: "版本讨论",
  start: "2026-12-08T15:00:00+08:00",
  end: "2026-12-08T16:00:00+08:00",
  myStatus: "accepted",
  allDay: false,
  canceled: false,
  attendees: 2,
  calendar: "工作",
  organizer: "",
  url: "",
  notes: "私人备注",
  location: "",
};
const layers = Layer.mergeAll(
  NodeServices.layer,
  Config.layerTest(".", { prefix: "today-track-" }).pipe(Layer.provide(NodeServices.layer)),
  Settings.layerTest({}),
);
const scope = { chats: [{ id: "chat", name: "设计组", mode: "group" }], messages: [], gaps: [] };
it.effect(
  "uses yesterday's accepted meeting once, rechecks manual undo and restore, and skips ineligible model calls",
  () =>
    Effect.gen(function* () {
      clock();
      const calls: string[] = [];
      using _cal = vi.spyOn(Mac, "events").mockResolvedValue({
        status: "ok",
        value: [event, { ...event, id: "declined", title: "其他会议", myStatus: "declined" }],
      });
      using _cli = vi.spyOn(Doubao, "ask").mockImplementation((dir, stage, prompt) =>
        Effect.gen(function* () {
          if (stage === "fetch") {
            const [, start, end] = prompt.match(/fetch.py '([^']+)' '([^']+)'/)!;
            yield* Today.writeText(dir + "/facts.json", JSON.stringify({ ...scope, start, end }));
          } else {
            calls.push(prompt);
          }
          return {
            text: stage === "evidence" ? '[{"todo":"T1","evidence":"E1"}]' : "[]",
            error: null,
            tooLong: false,
            modelRejected: false,
          };
        }),
      );
      const meeting = { ...base, id: "attend", title: "参加版本讨论", tier: "hi" as const };
      yield* Today.modifyStore((s) => ({
        ...s,
        todos: [meeting, base, { ...meeting, id: "compound", title: "看完文档并参加版本讨论" }],
        lastSuccessAt: "2026-12-08T08:00:00+08:00",
      }));
      yield* Today.extract();
      const s = yield* Today.readStore();
      assert.deepInclude(s.lastRun, { autoDone: 1, shelved: 1, error: null });
      assert.deepInclude(s.todos[0]?.doneProof, {
        kind: "calendar",
        quote: event.title,
        at: event.end,
        start: event.start,
      });
      assert.isFalse(s.todos[2]!.done);
      assert.lengthOf(calls, 1);
      assert.notInclude(calls[0]!, event.notes);
      yield* Today.undoAutoDone("attend");
      yield* Today.restoreShelved("task");
      yield* Today.modifyStore((s) => ({ ...s, lastSuccessAt: "2026-12-08T08:00:00+08:00" }));
      yield* Today.extract();
      const restored = yield* Today.readStore();
      assert.deepInclude(restored.todos[0], { done: false, autoDoneOff: true });
      assert.deepInclude(restored.todos[1], { shelfOff: true });
      assert.isUndefined(restored.todos[1]!.shelvedAt);
      assert.lengthOf(calls, 1);
      yield* Today.modifyStore((s) => ({ ...s, todos: [meeting], lastSuccessAt: end }));
      yield* Today.extract();
      assert.lengthOf(calls, 1);
      yield* Today.modifyStore((s) => ({
        ...s,
        extractSchedule: { enabled: true, times: ["08:00"], days: "daily", autoDone: false },
        lastSuccessAt: "2026-12-08T08:00:00+08:00",
      }));
      yield* Today.extract();
      assert.lengthOf(calls, 1);
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "caps and orders the lightweight list, atomically claims across windows, and respects snoozes and old clients",
  () =>
    Effect.gen(function* () {
      clock();
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Today.files;
      using mac = vi.spyOn(Mac, "reminders").mockResolvedValue({ status: "unavailable" });
      using _lark = vi.spyOn(Lark, "signedIn").mockResolvedValue(false);
      assert.deepEqual(yield* Today.getAttention(), {
        attentionTodos: [],
        nextSnoozeAt: null,
        storeVersion: 0,
      });
      assert.isNull((yield* Today.claimNotification()).todo);
      assert.isFalse(yield* fs.exists(paths.store));
      const todos = Array.from({ length: 10 }, (_, i) => ({
        ...base,
        id: String(i),
        tier: "hi" as const,
        due: { date: i === 7 ? "2026-12-07" : "2026-12-09", time: "15:00" },
      }));
      yield* Today.modifyStore((s) => ({ ...s, todos }));
      const list = (yield* Today.getAttention()).attentionTodos;
      assert.lengthOf(list, 7);
      assert.equal(list[0]!.todoId, "7");
      assert.deepEqual(list[0]!.reasons[0], { kind: "overdue", days: 2 });
      const claims = yield* Effect.all([Today.claimNotification(), Today.claimNotification()], {
        concurrency: "unbounded",
      });
      assert.deepEqual(
        claims.flatMap((r) => (r.todo ? [r.todo.todoId] : [])),
        ["7"],
      );
      vi.setSystemTime(day.getTime() + 29 * 60_000);
      assert.isNull((yield* Today.claimNotification()).todo);
      vi.setSystemTime(day.getTime() + 30 * 60_000);
      assert.equal((yield* Today.claimNotification()).todo?.todoId, "0");
      assert.isFalse(mac.mock.calls.length > 0);
      yield* Today.snooze("7", "tomorrow");
      assert.isFalse((yield* Today.getAttention()).attentionTodos.some((r) => r.todoId === "7"));
      yield* Today.unsnooze("7");
      assert.equal((yield* Today.getAttention()).attentionTodos[0]!.todoId, "7");
      yield* Today.snooze("7", "tomorrow");
      const tomorrow = new Date(2026, 11, 10, 9);
      vi.setSystemTime(tomorrow.getTime() - 1);
      assert.isFalse((yield* Today.getAttention()).attentionTodos.some((r) => r.todoId === "7"));
      vi.setSystemTime(tomorrow);
      assert.equal((yield* Today.claimNotification()).todo?.todoId, "7");
      const schedule = { enabled: true, days: "daily" as const, times: ["09:00"] };
      assert.deepInclude((yield* Today.getState()).schedule, {
        autoDone: true,
        shelf: true,
        remind: true,
      });
      yield* Today.setExtractSchedule({
        ...schedule,
        autoDone: false,
        shelf: false,
        remind: false,
      });
      assert.deepInclude((yield* Today.setExtractSchedule(schedule)).schedule, {
        autoDone: false,
        shelf: false,
        remind: false,
      });
      assert.deepEqual((yield* Today.getAttention()).attentionTodos, []);
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "rechecks the calendar at the two-hour mark, shares the result with notification claims, and restores after the meeting",
  () =>
    Effect.gen(function* () {
      clock();
      const from = (hour: number) => new Date(2026, 11, 9, hour).toISOString();
      using calendar = vi.spyOn(Mac, "events").mockResolvedValue({ status: "ok", value: [] });
      yield* Today.modifyStore((s) => ({
        ...s,
        todos: [{ ...base, id: "snoozed", tier: "hi", due: { date: "2026-12-09", time: "16:00" } }],
      }));
      yield* Today.snooze("snoozed", "later");
      assert.deepEqual(yield* Today.getAttention(), {
        attentionTodos: [],
        nextSnoozeAt: from(11),
        storeVersion: 2,
      });
      assert.equal(calendar.mock.calls.length, 0);
      calendar.mockResolvedValue({
        status: "ok",
        value: [{ ...event, start: from(10), end: from(12) }],
      });
      vi.setSystemTime(from(11));
      assert.deepEqual(yield* Today.getAttention(), {
        attentionTodos: [],
        nextSnoozeAt: from(12),
        storeVersion: 2,
      });
      assert.isNull((yield* Today.claimNotification()).todo);
      calendar.mockResolvedValue({
        status: "ok",
        value: [
          { ...event, start: from(12), end: from(13) },
          { ...event, start: from(10), end: from(12) },
        ],
      });
      vi.setSystemTime(from(12));
      assert.equal((yield* Today.getAttention()).nextSnoozeAt, from(13));
      vi.setSystemTime(from(13));
      assert.equal((yield* Today.claimNotification()).todo?.todoId, "snoozed");
      const calls = calendar.mock.calls.length;
      assert.equal((yield* Today.getAttention()).attentionTodos.length, 1);
      assert.equal(calendar.mock.calls.length, calls);
    }).pipe(Effect.provide(layers)),
);

it.effect("preserves archived auto-completion proof and rejects all live-list mutations", () =>
  Effect.gen(function* () {
    const done = batch(base, [delivered], [finished])[0]!;
    yield* Today.modifyStore((s) => ({
      ...s,
      todos: [{ ...done, doneAt: "2000-01-01T12:00:00" }],
    }));
    for (const action of [
      Today.undoAutoDone(base.id),
      Today.restoreShelved(base.id),
      Today.snooze(base.id, "tomorrow"),
      Today.unsnooze(base.id),
    ])
      assert.include((yield* Effect.flip(action)).detail, "实时列表");
    const archived = yield* Today.archived("1999-12-31", "2000-01-03");
    assert.deepEqual(archived.todos[0]!.doneProof, done.doneProof);
  }).pipe(Effect.provide(layers)),
);

it.effect("selects only the latest local linked PR snapshot per host, repo and number", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(payload_json TEXT, deleted_at TEXT)`;
    const link = {
      host: "example.test",
      repository: "team/app",
      number: 3,
      source: "manual",
      url: "https://example.test/team/app/pull/3",
      snapshot: {
        title: "设置页",
        state: "merged",
        mergedAt: "2026-12-08T11:00:00Z",
        syncedAt: "2026-12-08T12:00:00Z",
      },
    };
    const rows = [
      link,
      link,
      { ...link, repository: "team/other" },
      { ...link, number: 4, snapshot: { ...link.snapshot, mergedAt: null } },
      { ...link, number: 5, source: "stack-dismissed" },
      { ...link, number: 6 },
      {
        ...link,
        number: 6,
        snapshot: { ...link.snapshot, state: "open", syncedAt: "2026-12-08T13:00:00Z" },
      },
    ];
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES (${JSON.stringify({ pullRequests: rows })}, NULL)`;
    const proofs = yield* mergedReader(sql)("2026-12-08T00:00:00Z", end);
    assert.deepEqual(proofs.map((p) => p.source).toSorted(), [
      "example.test/team/app#3",
      "example.test/team/other#3",
    ]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "resumes after a completed batch, then keeps a later request open even with older calendar evidence",
  () =>
    Effect.gen(function* () {
      clock();
      const later = { ...more, at: "2026-12-09T08:45:00+08:00" };
      const earlier = { ...delivered, at: "2026-12-09T07:30:00+08:00" };
      const todo = { ...base, title: "参加版本讨论", tier: "hi" as const };
      yield* Today.modifyStore((s) => ({
        ...s,
        todos: [todo],
        lastSuccessAt: "2026-12-09T07:00:00+08:00",
      }));
      let fetches = 0;
      let judgeCalls = 0;
      using _cal = vi.spyOn(Mac, "events").mockResolvedValue({
        status: "ok",
        value: [{ ...event, end: "2026-12-09T08:00:00+08:00" }],
      });
      using _ask = vi.spyOn(Doubao, "ask").mockImplementation((dir, stage, prompt) =>
        Effect.gen(function* () {
          if (stage !== "fetch") throw new Error("Stale external evidence reached the model");
          const [, start, end] = prompt.match(/fetch.py '([^']+)' '([^']+)'/)!;
          fetches++;
          yield* Today.writeText(
            dir + "/facts.json",
            JSON.stringify({
              ...scope,
              start,
              end,
              selfIdentityKnown: true,
              messages: [earlier, later],
            }),
          );
          return { text: "ok", error: null, tooLong: false, modelRejected: false };
        }),
      );
      using _batch = vi.spyOn(Doubao, "askBatch").mockImplementation((input) =>
        Effect.gen(function* () {
          judgeCalls++;
          if (judgeCalls === 2) return yield* new VibeBossError({ detail: "暂时离线" });
          const m = input.messages[input.next]!;
          return {
            batch: [m],
            text: JSON.stringify(
              m.id === "result"
                ? [{ ...finished, messageId: "M1" }]
                : [{ todo: "T1", messageId: "M1", requestIds: ["M1"], title: "补交材料" }],
            ),
          };
        }),
      );
      yield* Today.extract();
      const pending = yield* Today.readStore();
      assert.equal(pending.extraction?.autoDone, 1);
      assert.equal(pending.extraction?.next, 1);
      assert.equal(pending.lastRun?.error, "暂时离线");
      assert.isTrue(pending.todos[0]!.done);
      assert.equal(pending.todos[0]!.doneProof?.link, earlier.link);
      yield* Today.extract();
      const s = yield* Today.readStore();
      assert.deepInclude(s.lastRun, { autoDone: 0, messages: 2, error: null });
      assert.isFalse(s.todos[0]!.done);
      assert.isUndefined(s.todos[0]!.doneProof);
      assert.deepEqual(
        s.todos[0]!.replyRequests?.map((m) => [m.id, m.link]),
        [[later.id, later.link]],
      );
      assert.isUndefined(s.todos[0]!.autoDoneOff);
      assert.equal(fetches, 1);
      assert.equal(judgeCalls, 3);
      assert.isUndefined(s.extraction);
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "matches a local merged PR to the merge task, exposes its local link, and sends only its title and status",
  () =>
    Effect.gen(function* () {
      clock();
      const merge = { ...base, id: "merge", title: "合并设置页 PR #8" };
      const review = { ...merge, id: "review", title: "亲自审查设置页 PR #8" };
      yield* Today.modifyStore((s) => ({
        ...s,
        todos: [review, merge],
        lastSuccessAt: "2026-12-08T00:00:00Z",
      }));
      const evidencePrompts: string[] = [];
      using _cli = vi.spyOn(Doubao, "ask").mockImplementation((dir, stage, prompt) =>
        Effect.gen(function* () {
          if (stage === "fetch") {
            const [, start, end] = prompt.match(/fetch.py '([^']+)' '([^']+)'/)!;
            yield* Today.writeText(dir + "/facts.json", JSON.stringify({ ...scope, start, end }));
          } else evidencePrompts.push(prompt);
          return {
            text:
              stage === "evidence"
                ? '[{"todo":"T1","evidence":"E1"},{"todo":"T2","evidence":"E1"}]'
                : "[]",
            error: null,
            tooLong: false,
            modelRejected: false,
          };
        }),
      );
      const proof = {
        kind: "pr" as const,
        label: "prMerged" as const,
        source: "private.example/team/repo#8",
        quote: "设置页",
        at: "2026-12-08T10:00:00Z",
        link: "https://private.example/team/repo/pull/8",
        who: "",
      };
      yield* Today.extract(() => Effect.succeed([proof]));
      const s = yield* Today.readStore();
      assert.lengthOf(evidencePrompts, 1);
      assert.include(evidencePrompts[0]!, '"title":"设置页","status":"已合并"');
      assert.notInclude(evidencePrompts[0]!, proof.source);
      assert.notInclude(evidencePrompts[0]!, proof.at);
      assert.notInclude(evidencePrompts[0]!, proof.link);
      assert.notInclude(evidencePrompts[0]!, review.title);
      assert.isFalse(s.todos[0]!.done);
      assert.deepEqual(s.todos[1]!.doneProof, proof);
    }).pipe(Effect.provide(layers)),
);
