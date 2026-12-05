import type {
  VibeBossTodayAttentionTodo,
  VibeBossTodayState,
  VibeBossTodayMeeting,
  VibeBossTodayTodo,
} from "@t3tools/contracts";
import { mFallback } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  freeToRemind,
  newestTodayState,
  nextReadDelay,
  reminderClaims,
  pinnedTodos,
  quietDays,
  reasonsLine,
  reasonShort,
  snoozedTag,
} from "./todayAttention";
import { weekStart, weekView } from "./todayWeek";

const todo = (patch: Partial<VibeBossTodayTodo>): VibeBossTodayTodo => ({
  id: "t",
  title: "t",
  project: "工作",
  tier: "hi",
  due: null,
  people: [],
  done: false,
  createdAt: "2026-12-01T09:00:00",
  source: "lark",
  why: "",
  background: "",
  asks: [],
  waiting: "",
  chat: "",
  messages: [],
  ...patch,
});

const attention = (todoId: string): VibeBossTodayAttentionTodo => ({
  todoId,
  title: todoId,
  project: "工作",
  reasons: [{ kind: "overdue", days: 3 }],
  snooze: "tomorrow",
});

const meeting = (start: string, end: string, allDay = false): VibeBossTodayMeeting => ({
  id: start,
  title: "会",
  start,
  end,
  allDay,
  location: "",
  calendar: "",
  notes: "",
  joinUrl: "",
  attendees: 2,
  people: [],
  organizer: "",
  canceled: false,
  myStatus: "accepted",
  tier: "mid",
});

describe("pinnedTodos", () => {
  it("keeps the server's order and drops done, shelved, missing and repeated to-dos", () => {
    const todos = [
      todo({ id: "a" }),
      todo({ id: "b", done: true }),
      todo({ id: "c", shelvedAt: "2026-12-06T08:00:00" }),
      todo({ id: "d" }),
    ];
    const pinned = pinnedTodos(
      [
        attention("d"),
        attention("b"),
        attention("c"),
        attention("gone"),
        attention("a"),
        attention("d"),
      ],
      todos,
    );
    expect(pinned.map((entry) => entry.todo.id)).toEqual(["d", "a"]);
  });

  it("leaves the groups without the pinned to-dos, so counts add up", () => {
    const now = new Date("2026-12-07T10:15:00");
    const todos = [
      todo({ id: "a" }),
      todo({ id: "b" }),
      todo({ id: "c", shelvedAt: "2026-12-06T08:00:00" }),
    ];
    const pinned = new Set(pinnedTodos([attention("a")], todos).map((entry) => entry.todo.id));
    const view = weekView(
      todos.filter((item) => !pinned.has(item.id)),
      [],
      weekStart(now, 0),
      now,
    );
    expect(view.groups.flatMap((group) => group.todos).map((item) => item.id)).toEqual(["b"]);
    expect(view.shelved.map((item) => item.id)).toEqual(["c"]);
    const open = todos.filter((item) => !item.done && item.shelvedAt === undefined).length;
    expect(pinned.size + view.groups.flatMap((group) => group.todos).length).toBe(open);
  });
});

describe("weekView", () => {
  it("lists auto-completed to-dos first among the done ones", () => {
    const now = new Date("2026-12-07T10:15:00");
    const view = weekView(
      [
        todo({ id: "manual", done: true, doneAt: "2026-12-07T09:00:00" }),
        todo({ id: "auto", done: true, doneAt: "2026-12-07T08:00:00", doneBy: "auto" }),
      ],
      [],
      weekStart(now, 0),
      now,
    );
    expect(view.done.map((item) => item.id)).toEqual(["auto", "manual"]);
  });
});

describe("freeToRemind", () => {
  const now = new Date("2026-12-07T10:15:00");

  it("waits without calendar access", () => {
    expect(freeToRemind(null, now)).toBe(false);
    expect(freeToRemind({ status: "denied", connected: false, meetings: [] }, now)).toBe(false);
  });

  it("stays quiet during a meeting and just before the next one", () => {
    const ok = (meetings: Array<VibeBossTodayMeeting>) =>
      freeToRemind({ status: "ok", connected: true, meetings }, now);
    expect(ok([])).toBe(true);
    expect(ok([meeting("2026-12-07T10:00:00", "2026-12-07T10:30:00")])).toBe(false);
    expect(ok([meeting("2026-12-07T10:25:00", "2026-12-07T11:00:00")])).toBe(false);
    expect(ok([meeting("2026-12-07T10:30:00", "2026-12-07T11:00:00")])).toBe(true);
    expect(ok([meeting("2026-12-07T09:00:00", "2026-12-07T10:00:00")])).toBe(true);
    expect(ok([meeting("2026-12-07T00:00:00", "2026-12-08T00:00:00", true)])).toBe(true);
    expect(
      ok([{ ...meeting("2026-12-07T10:00:00", "2026-12-07T10:30:00"), myStatus: "declined" }]),
    ).toBe(true);
  });
});

describe("reminderClaims", () => {
  const gate = { doNotDisturb: false, canNotify: true, canPeek: true, channels: true };

  it("claims each channel only where it can show", () => {
    expect(reminderClaims(gate)).toEqual(["system", "hud"]);
    expect(reminderClaims({ ...gate, canNotify: false })).toEqual(["hud"]);
    expect(reminderClaims({ ...gate, canPeek: false })).toEqual(["system"]);
    expect(reminderClaims({ ...gate, doNotDisturb: true })).toEqual([]);
  });

  it("makes the single old claim on a server without channels, and only with notifications", () => {
    expect(reminderClaims({ ...gate, channels: false })).toEqual(["legacy"]);
    expect(reminderClaims({ ...gate, channels: false, canNotify: false })).toEqual([]);
  });
});

describe("nextReadDelay", () => {
  const now = new Date("2026-12-07T12:00:00").getTime();
  it("waits for a coming snooze, never less than a second, never more than a poll", () => {
    expect(nextReadDelay(null, now, 300_000)).toBe(300_000);
    expect(nextReadDelay("2026-12-07T12:01:00", now, 300_000)).toBe(61_000);
    expect(nextReadDelay("2026-12-07T11:00:00", now, 300_000)).toBe(1_000);
    expect(nextReadDelay("2026-12-08T09:00:00", now, 300_000)).toBe(300_000);
  });
});

describe("newestTodayState", () => {
  const received = (storeVersion: number | undefined, receivedAt: number, patch: object = {}) => ({
    receivedAt,
    state: {
      storeVersion,
      runtimeStatusKnown: true,
      agent: { added: true, installed: true, signedIn: true },
      reminders: "ok",
      running: null,
      todos: [],
      ...patch,
    } as unknown as VibeBossTodayState,
  });

  it("keeps the highest store version, so a late older snapshot never wins back", () => {
    const shown = received(6, 10);
    expect(newestTodayState(shown, received(5, 20), received(5, 30))).toBe(shown);
    const fresh = received(7, 40);
    expect(newestTodayState(shown, received(5, 20), fresh)).toBe(fresh);
  });

  it("takes whichever state arrived last at the same version, from either read", () => {
    const opened = received(3, 10);
    const extracting = received(3, 20, { running: { phase: "fetching", startedAt: "" } });
    expect(newestTodayState(null, opened, extracting)?.state.running?.phase).toBe("fetching");
    const reopened = received(3, 30);
    expect(newestTodayState(extracting, reopened, extracting)).toBe(reopened);
  });

  it("keeps the last known sign-in and Reminders status over an unchecked snapshot", () => {
    const passive = received(8, 20, {
      runtimeStatusKnown: false,
      agent: { added: false, installed: false, signedIn: false },
      reminders: "unavailable",
    });
    const picked = newestTodayState(null, received(5, 10), passive);
    expect(picked?.state.storeVersion).toBe(8);
    expect(picked?.state.agent.signedIn).toBe(true);
    expect(picked?.state.reminders).toBe("ok");
  });

  it("uses the full read alone on a server without versions", () => {
    const active = received(undefined, 10);
    expect(newestTodayState(null, active, null)).toBe(active);
  });
});
describe("reason copy", () => {
  const now = new Date("2026-12-07T10:15:00");

  it("says each reason in a few words", () => {
    expect(reasonShort({ kind: "overdue", days: 3 }, now, mFallback)).toBe("Overdue by 3 days");
    expect(reasonShort({ kind: "overdue", days: 0 }, now, mFallback)).toBe("Past its deadline");
    expect(reasonShort({ kind: "dueToday", time: "13:00" }, now, mFallback)).toBe(
      "Due today at 13:00",
    );
    expect(
      reasonShort({ kind: "awaitingReply", who: "齐冰洁", count: 2, since: "" }, now, mFallback),
    ).toBe("齐冰洁 asked 2 times");
    expect(
      reasonShort({ kind: "dueThisWeek", date: "2026-12-11", quietDays: 3 }, now, mFallback),
    ).toBe("Due Fri, quiet for 3 days");
    expect(
      reasonsLine(
        {
          reasons: [
            { kind: "overdue", days: 3 },
            { kind: "awaitingReply", who: "施雨纯", count: 1, since: "" },
          ],
        },
        now,
        mFallback,
      ),
    ).toBe("Overdue by 3 days, 施雨纯 is waiting");
  });

  it("marks a snoozed row until it comes back", () => {
    expect(
      snoozedTag(
        { snoozedUntil: "2026-12-07T14:00:00", snoozeMode: "later", done: false },
        now,
        mFallback,
      ),
    ).toBe("Back at 14:00");
    expect(
      snoozedTag(
        { snoozedUntil: "2026-12-08T09:00:00", snoozeMode: "tomorrow", done: false },
        now,
        mFallback,
      ),
    ).toBe("Back tomorrow");
    expect(
      snoozedTag(
        { snoozedUntil: "2026-12-07T09:00:00", snoozeMode: "later", done: false },
        now,
        mFallback,
      ),
    ).toBeNull();
  });

  it("counts quiet days from the latest message", () => {
    const shelved = todo({
      createdAt: "2026-11-20T09:00:00",
      shelvedAt: "2026-12-07T08:00:00",
      messages: [
        { id: "m", chat: "群", sender: "x", at: "2026-11-28T09:00:00", text: "", link: "" },
      ],
    });
    expect(quietDays(shelved, new Date("2026-12-07T10:15:00"))).toBe(9);
  });
});
