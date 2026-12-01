// @effect-diagnostics globalDate:off - checks the workday schedule and meeting clashes with fixed dates.
import type { VibeBossTodayMeeting, VibeBossTodayTodo } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";

import {
  attended,
  buildInsight,
  insightDue,
  insightPrompt,
  insightWindowStart,
  meetingClashes,
} from "./TodayInsightLogic.ts";
import type { Facts } from "./TodayLogic.ts";

const meeting = (over: Partial<VibeBossTodayMeeting>): VibeBossTodayMeeting => ({
  id: "m",
  title: "商服产品周会",
  start: "2026-12-01T08:00:00Z",
  end: "2026-12-01T09:00:00Z",
  allDay: false,
  location: "",
  calendar: "日历",
  notes: "",
  joinUrl: "",
  attendees: 2,
  people: [],
  organizer: "",
  canceled: false,
  myStatus: "accepted",
  tier: "mid",
  ...over,
});

const todo = (over: Partial<VibeBossTodayTodo>): VibeBossTodayTodo => ({
  id: "uuid-1",
  title: "整理售卖商品粒度方案",
  project: "行程",
  tier: "hi",
  due: { date: "2026-12-01", time: "13:00" },
  people: ["黄金末"],
  done: false,
  createdAt: "2026-11-30T00:00:00.000Z",
  source: "lark",
  why: "",
  background: "",
  asks: [],
  waiting: "",
  chat: "",
  messages: [],
  ...over,
});

const facts: Facts = {
  messages: [
    {
      id: "om_1",
      chatId: "oc_1",
      chat: "商服产品群",
      chatType: "group",
      sender: "Jinmo HUANG (黄金末)",
      senderType: "user",
      at: "2026-11-30 17:42",
      text: "弹窗视觉补完了，周三还继续评审吗？",
      link: "https://applink.feishu.cn/x",
      at_me: true,
    },
  ],
  gaps: [],
};

const input = {
  now: new Date(2026, 11, 1, 9, 0),
  goals: "",
  facts,
  todos: [todo({})],
  meetings: [meeting({})],
};

it("is due on workdays once the daily time has passed", () => {
  assert.isTrue(insightDue(new Date(2026, 11, 1, 9, 0), "09:00"));
  assert.isFalse(insightDue(new Date(2026, 11, 1, 8, 59), "09:00"));
  assert.isFalse(insightDue(new Date(2026, 11, 5, 10, 0), "09:00"));
});

it("reads back over the weekend on a Monday", () => {
  const monday = new Date(2026, 10, 30, 9, 0);
  assert.strictEqual(monday.getTime() - insightWindowStart(monday).getTime(), 72 * 3_600_000);
  assert.strictEqual(input.now.getTime() - insightWindowStart(input.now).getTime(), 86_400_000);
});

it("finds overlapping meetings among the ones the user attends", () => {
  const meetings = attended([
    meeting({ id: "a" }),
    meeting({
      id: "b",
      title: "小组周会",
      start: "2026-12-01T08:30:00Z",
      end: "2026-12-01T09:30:00Z",
    }),
    meeting({ id: "c", title: "谢绝的会", myStatus: "declined" }),
    meeting({
      id: "d",
      title: "下一个会",
      start: "2026-12-01T09:00:00Z",
      end: "2026-12-01T10:00:00Z",
    }),
  ]);
  assert.deepStrictEqual(
    meetings.map((item) => item.id),
    ["a", "b", "d"],
  );
  assert.deepStrictEqual(meetingClashes(meetings), [
    [0, 1],
    [1, 2],
  ]);
});

it("numbers to-dos and meetings in the prompt", () => {
  const prompt = insightPrompt(input);
  assert.include(prompt, "[T1] 重要 整理售卖商品粒度方案");
  assert.include(prompt, "[M1] ");
  assert.include(prompt, "[om_1] 2026-11-30 17:42 〔商服产品群〕");
});

it("copies to-dos and messages from the facts and drops made-up ones", () => {
  const insight = buildInsight(
    '```json\n{"summary":"今天 1 个会。","focus":[{"ref":"T1","title":"编的标题","note":"13:00 要对 BU"},{"ref":"T9","title":"","note":"不存在"},{"ref":null,"title":"审头像 PR","note":""}],"waitingLead":"一条消息没回。","waiting":["om_1","om_made_up"],"notes":[{"lead":"会议撞了","text":"两个周会同时开"}],"risks":[]}\n```',
    input,
  );
  assert.isNotNull(insight);
  assert.deepStrictEqual(insight?.focus, [
    {
      title: "整理售卖商品粒度方案",
      note: "13:00 要对 BU",
      due: { date: "2026-12-01", time: "13:00" },
    },
    { title: "审头像 PR", note: "", due: null },
  ]);
  assert.deepStrictEqual(
    insight?.waiting.map((message) => [message.id, message.sender]),
    [["om_1", "黄金末"]],
  );
  assert.deepStrictEqual(insight?.counts, { messages: 1, todos: 1, meetings: 1 });
  assert.strictEqual(insight?.date, "2026-12-01");
});

it("rejects a reply without a summary", () => {
  assert.isNull(buildInsight("好的", input));
  assert.isNull(buildInsight('{"focus":[]}', input));
});
