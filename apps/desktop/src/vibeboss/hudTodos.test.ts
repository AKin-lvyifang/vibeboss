import { describe, expect, it } from "vite-plus/test";

import { NOTICE_WAIT_MS, pendingTodoPeek, tabOnOpen } from "./hudTodos.ts";

const todo = {
  environmentId: "env",
  todoId: "a",
  title: "a",
  reason: "",
  snooze: "later" as const,
  snoozeLabel: "",
};

describe("tabOnOpen", () => {
  it("lands on to-dos only when opened from a reminder", () => {
    expect(tabOnOpen("threads", true, true)).toBe("todos");
    expect(tabOnOpen("usage", false, true)).toBe("usage");
    expect(tabOnOpen("todos", false, true)).toBe("todos");
  });

  it("falls back to threads when an older app sends no to-do tab", () => {
    expect(tabOnOpen("todos", false, false)).toBe("threads");
    expect(tabOnOpen("threads", true, false)).toBe("threads");
  });
});

describe("pendingTodoPeek", () => {
  const notice = { environmentId: "env", todoId: "a", at: "2026-12-07T10:15:00.000Z" };
  const now = Date.parse(notice.at) + 1_000;

  it("waits for the row, then offers it until it has been drawn", () => {
    expect(pendingTodoPeek({ todoNotice: notice, todos: [] }, new Set(), now)).toBeNull();
    const pending = pendingTodoPeek({ todoNotice: notice, todos: [todo] }, new Set(), now);
    expect(pending?.todo.todoId).toBe("a");
    expect(
      pendingTodoPeek({ todoNotice: notice, todos: [todo] }, new Set([pending!.noticeKey]), now),
    ).toBeNull();
  });

  it("gives up after ten minutes and offers nothing without a reminder", () => {
    expect(
      pendingTodoPeek({ todoNotice: notice, todos: [todo] }, new Set(), now + NOTICE_WAIT_MS),
    ).toBeNull();
    expect(pendingTodoPeek({ todos: [todo] }, new Set(), now)).toBeNull();
  });
});
