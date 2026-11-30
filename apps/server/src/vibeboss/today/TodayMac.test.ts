import { assert, it } from "@effect/vitest";

import type { MacEvent, MacReminder } from "./MacCalendar.ts";
import { syncReminders, toMeetings } from "./TodayMac.ts";

const event = (over: Partial<MacEvent>): MacEvent => ({
  id: "e1",
  title: "商服产品周会",
  start: "2026-12-01T08:00:00Z",
  end: "2026-12-01T09:00:00Z",
  allDay: false,
  location: "",
  calendar: "日历",
  notes: "视频会议    https://vc.larkenterprise.com/j/404497053\r\n",
  url: "",
  attendees: 2,
  organizer: "Simon Sang (桑腾达)",
  canceled: false,
  ...over,
});

it("keeps one copy of a duplicated meeting and finds its video link", () => {
  const meetings = toMeetings(
    [
      event({ id: "a", myStatus: "pending" }),
      event({ id: "b", myStatus: "accepted", attendees: 32 }),
    ],
    { 商服产品周会: "hi" },
  );
  assert.strictEqual(meetings.length, 1);
  assert.strictEqual(meetings[0]!.id, "b");
  assert.strictEqual(meetings[0]!.tier, "hi");
  assert.strictEqual(meetings[0]!.joinUrl, "https://vc.larkenterprise.com/j/404497053");
  assert.strictEqual(meetings[0]!.organizer, "Simon Sang");
});

it("pulls attendees out of a Lark-synced event and keeps only the description", () => {
  const [meeting] = toMeetings(
    [
      event({
        title: "订单检测对齐",
        notes:
          "订单检测对齐\r\n此日程同步自飞书，编辑后不会生效\r\n时间      2026年11月30日\r\n视频会议    https://vc.larkenterprise.com/j/601122438\r\n会议 ID   601122438\r\n参与者     • Laughing YU (余磊) 组织者\r\n• Yifang LV (吕一方)\r\n• YING ZHOU (周莹)\r\n查看所有参与者信息<https://applink.larkenterprise.com/x>\r\n请先看文档",
      }),
    ],
    {},
  );
  assert.deepStrictEqual(meeting!.people, ["余磊", "吕一方", "周莹"]);
  assert.strictEqual(meeting!.attendees, 3);
  assert.strictEqual(meeting!.notes, "请先看文档");
  assert.strictEqual(meeting!.joinUrl, "https://vc.larkenterprise.com/j/601122438");
});

const reminder = (over: Partial<MacReminder>): MacReminder => ({
  id: "r1",
  title: "报销打车票",
  list: "工作",
  notes: "",
  done: false,
  ...over,
});

it("imports open reminders, follows Mac changes and drops deleted ones", () => {
  let n = 0;
  const base = { now: "2026-11-30T00:00:00Z", newId: () => `t${++n}` };
  const first = syncReminders({ ...base, todos: [], reminders: [reminder({})], seen: {} });
  assert.strictEqual(first.todos.length, 1);
  assert.strictEqual(first.todos[0]!.project, "工作");
  const done = syncReminders({
    ...base,
    todos: first.todos,
    reminders: [reminder({ done: true, title: "报销 11 月打车票" })],
    seen: first.seen,
  });
  assert.strictEqual(done.todos[0]!.done, true);
  assert.strictEqual(done.todos[0]!.title, "报销 11 月打车票");
  const gone = syncReminders({ ...base, todos: first.todos, reminders: [], seen: first.seen });
  assert.strictEqual(gone.todos.length, 0);
});

it("keeps a deadline the user changed until the Mac's own deadline changes", () => {
  const first = syncReminders({
    now: "x",
    newId: () => "t1",
    todos: [],
    reminders: [reminder({})],
    seen: {},
  });
  const edited = [{ ...first.todos[0]!, due: { date: "2026-12-03", time: "10:00" } }];
  const again = syncReminders({
    now: "x",
    newId: () => "t2",
    todos: edited,
    reminders: [reminder({})],
    seen: first.seen,
  });
  assert.deepStrictEqual(again.todos[0]!.due, { date: "2026-12-03", time: "10:00" });
});
