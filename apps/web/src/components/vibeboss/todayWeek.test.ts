import type { VibeBossTodayTodo } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { weekStart, weekView } from "./todayWeek";

const todo = (patch: Partial<VibeBossTodayTodo>): VibeBossTodayTodo => ({
  id: "t",
  title: "t",
  project: "工作",
  tier: "mid",
  due: null,
  people: [],
  done: false,
  createdAt: "2026-11-02T09:00:00",
  source: "manual",
  why: "",
  background: "",
  asks: [],
  waiting: "",
  chat: "",
  messages: [],
  ...patch,
});

describe("weekView", () => {
  const now = new Date("2026-11-30T12:00:00");

  it("puts a done to-do without a deadline in the week it was done", () => {
    const done = todo({ id: "d", done: true, doneAt: "2026-11-18T10:00:00" });
    expect(weekView([done], [], weekStart(now, -2), now).done.map((item) => item.id)).toEqual([
      "d",
    ]);
    expect(weekView([done], [], weekStart(now, 0), now).done).toEqual([]);
  });

  it("keeps open to-dos without a deadline in the current week only", () => {
    const open = todo({ id: "o" });
    expect(weekView([open], [], weekStart(now, 0), now).groups[0]?.todos).toHaveLength(1);
    expect(weekView([open], [], weekStart(now, -4), now).groups).toEqual([]);
  });
});
