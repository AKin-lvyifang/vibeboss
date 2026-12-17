// oxlint-disable effecttsgo/global-date -- checks local-day rules with fixed local dates.
import type { VibeBossTodayMeeting, VibeBossTodayTodo } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";

import {
  buildInsight,
  compute,
  DEFAULT_INSIGHT_SCHEDULE,
  dueInsightDate,
  meetingClashes,
  parseInsightReply,
  recordInsightAttempt,
  scheduledAt,
} from "./TodayInsightLogic.ts";
import type { Facts } from "./TodayLogic.ts";

// Tuesday 2026-12-01, 09:00 local.
const now = new Date(2026, 11, 1, 9, 0);
const local = (hour: number) => new Date(2026, 11, 1, hour).toISOString();

const todo = (id: string, patch: Partial<VibeBossTodayTodo> = {}): VibeBossTodayTodo => ({
  id,
  title: `todo ${id}`,
  project: "商服",
  tier: "mid",
  due: null,
  people: ["余磊"],
  done: false,
  createdAt: now.toISOString(),
  source: "lark",
  why: "",
  background: "",
  asks: [],
  waiting: "",
  chat: "商服产品群",
  messages: [],
  ...patch,
});

const meeting = (
  title: string,
  start: string,
  end: string,
  patch: Partial<VibeBossTodayMeeting> = {},
) =>
  ({
    id: title,
    title,
    start,
    end,
    allDay: false,
    location: "",
    calendar: "",
    notes: "",
    joinUrl: "",
    attendees: 3,
    people: [],
    organizer: "",
    canceled: false,
    myStatus: "accepted",
    tier: "mid",
    ...patch,
  }) satisfies VibeBossTodayMeeting;

it("groups overlapping meetings and skips declined or skippable ones", () => {
  const clashes = meetingClashes([
    meeting("A", local(16), local(17)),
    meeting("B", local(16), local(17)),
    meeting("C", local(17), local(18)),
    meeting("D", local(17), local(18), { myStatus: "declined" }),
    meeting("E", local(13), local(14), { tier: "lo" }),
    meeting("F", local(13), local(14)),
  ]);
  assert.deepStrictEqual(clashes, [{ start: "16:00", titles: ["A", "B"] }]);
});

it("computes overdue, stalled, yesterday's done and the week's counts", () => {
  const computed = compute({
    now,
    meetings: [],
    todos: [
      todo("late", { due: { date: "2026-11-30", time: "18:00" } }),
      todo("stuck", { tier: "hi", createdAt: new Date(2026, 10, 27).toISOString() }),
      todo("fresh", { tier: "hi" }),
      todo("skip", { tier: "lo", due: { date: "2026-11-30", time: "18:00" } }),
      todo("doneYesterday", { done: true, doneAt: new Date(2026, 10, 30, 15).toISOString() }),
      todo("doneToday", { done: true, doneAt: new Date(2026, 11, 1, 8).toISOString() }),
      todo("nextWeek", { due: { date: "2026-12-08", time: "18:00" } }),
    ],
  });
  assert.deepStrictEqual(
    computed.overdue.map((item) => [item.todoId, item.since]),
    [["late", "2026-11-30"]],
  );
  assert.deepStrictEqual(
    computed.stalled.map((item) => item.todoId),
    ["stuck"],
  );
  assert.deepStrictEqual(
    computed.done.map((item) => item.title),
    ["todo doneYesterday"],
  );
  assert.deepStrictEqual(computed.week, { done: 2, open: 3 });
});

it("keeps only lines citing real to-dos and messages, copying their facts", () => {
  const facts: Facts = {
    messages: [
      {
        id: "om_1",
        chatId: "oc_1",
        chat: "商服产品群",
        chatType: "group",
        sender: "Jin HUANG (黄金末)",
        senderType: "user",
        at: "2026-11-30 17:42",
        text: "周三还继续评审吗？",
        link: "https://applink.feishu.cn/x",
      },
    ],
    gaps: [{ scope: "chat", chat: "管理层周会群", error: "无读取权限" }],
  };
  const todos = [todo("t1")];
  const reply = parseInsightReply(
    '```json\n{"lead":"今天要交方案","focus":[{"todoId":"T1","text":"13:00 要用"},{"todoId":"nope","text":"编的"}],"replies":[{"messageIds":["om_1"],"text":"黄金末在等你"},{"messageIds":["om_x"],"text":"编的"}],"risks":[{"todoId":null,"text":"周五前没进展"}],"updates":[],"advice":["先回黄金末",3]}\n```',
  );
  assert.isNotNull(reply);
  const report = buildInsight({
    reply: reply ?? {},
    facts,
    todos,
    meetings: 2,
    computed: compute({ todos, meetings: [], now }),
    now,
    durationMs: 1000,
  });
  assert.strictEqual(report.date, "2026-12-01");
  assert.deepStrictEqual(
    report.focus.map((line) => [line.todoId, line.title]),
    [["t1", "todo t1"]],
  );
  assert.deepStrictEqual(
    report.replies.map((line) => line.messages.map((message) => message.sender)),
    [["黄金末"]],
  );
  assert.deepStrictEqual(report.risks[0]?.todoId, null);
  assert.deepStrictEqual(report.advice, ["先回黄金末"]);
  assert.deepStrictEqual(report.gaps, ["管理层周会群：无读取权限"]);
});

it("skips weekends on workdays and runs at the set time", () => {
  assert.isNull(scheduledAt(DEFAULT_INSIGHT_SCHEDULE, new Date(2026, 10, 29, 10)));
  assert.isNotNull(
    scheduledAt({ ...DEFAULT_INSIGHT_SCHEDULE, days: "daily" }, new Date(2026, 10, 29, 10)),
  );
  assert.strictEqual(scheduledAt(DEFAULT_INSIGHT_SCHEDULE, now)?.getHours(), 9);
  assert.isNull(scheduledAt({ ...DEFAULT_INSIGHT_SCHEDULE, enabled: false }, now));
});

it("retries at 30 minutes and shares the three starts across the report and its backfill", () => {
  const schedule = { ...DEFAULT_INSIGHT_SCHEDULE, time: "20:00" };
  const fri = "2026-12-11";
  const due = (time: string, count: number) =>
    dueInsightDate(new Date(time), schedule, ["2026-12-10"], {
      [fri]: { count, lastAt: fri + "T20:42:00" },
    });
  assert.isNull(due(fri + "T21:11:59", 1));
  assert.strictEqual(due(fri + "T21:12:00", 1), fri);
  assert.strictEqual(due(fri + "T22:00:00", 2), fri);
  assert.isNull(due(fri + "T23:00:00", 3));
  assert.isNull(due("2026-12-14T08:00:00", 3));
  assert.strictEqual(due("2026-12-14T08:00:00", 2), fri);
});

it("prioritizes today, then considers only the preceding plan day even across a weekend", () => {
  const schedule = DEFAULT_INSIGHT_SCHEDULE;
  const friday = "2026-12-11";
  const sunday = new Date(2026, 11, 13, 12);
  const monday = new Date(2026, 11, 14, 8);
  const due = new Date(2026, 11, 14, 9);
  assert.strictEqual(dueInsightDate(sunday, schedule, []), friday);
  assert.strictEqual(dueInsightDate(monday, schedule, []), friday);
  assert.isNull(dueInsightDate(monday, schedule, [friday]));
  assert.strictEqual(dueInsightDate(monday, { ...schedule, days: "daily" }, []), "2026-12-13");
  assert.strictEqual(dueInsightDate(due, schedule, []), "2026-12-14");
  assert.strictEqual(dueInsightDate(due, schedule, ["2026-12-14"]), friday);
  assert.isNull(dueInsightDate(due, schedule, [friday, "2026-12-14"]));
  assert.isNull(dueInsightDate(due, { ...schedule, enabled: false }, []));
});

it("retains a Friday backfill's cooldown across weekend runs and expires records after seven local days", () => {
  const attempts = recordInsightAttempt(
    {
      "2026-12-06": { count: 1, lastAt: "2026-12-06T22:00:00" },
      "2026-12-07": { count: 1, lastAt: "2026-12-07T08:01:00" },
      "2026-12-12": { count: 2, lastAt: "2026-12-12T20:01:00" },
      "2026-12-13": { count: 1, lastAt: "2026-12-13T20:01:00" },
    },
    "2026-12-11",
    "started",
    "2026-12-13T20:13:00",
  );
  const due = (time: string) =>
    dueInsightDate(new Date(time), DEFAULT_INSIGHT_SCHEDULE, [], attempts);
  assert.isNull(due("2026-12-13T20:25:00"));
  assert.strictEqual(due("2026-12-13T20:43:00"), "2026-12-11");
  assert.isUndefined(attempts["2026-12-06"]);
  assert.isDefined(attempts["2026-12-07"]);
});
