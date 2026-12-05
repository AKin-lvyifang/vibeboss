import { describe, expect, it } from "vite-plus/test";

import { freshNotice, tabOnOpen } from "./hudTodos.ts";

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

describe("freshNotice", () => {
  const notice = { environmentId: "env", todoId: "a", at: "2026-12-07T10:15:00.000Z" };

  it("records the first snapshot's reminder without peeking", () => {
    expect(freshNotice({ todoNotice: notice, todos: [todo] }, undefined)).toEqual({
      key: "env:a:2026-12-07T10:15:00.000Z",
      peek: null,
    });
  });

  it("peeks once at a new reminder that is still listed", () => {
    const first = freshNotice({ todoNotice: notice, todos: [todo] }, null);
    expect(first.peek).toBe("env:a");
    expect(freshNotice({ todoNotice: notice, todos: [todo] }, first.key).peek).toBeNull();
    expect(freshNotice({ todoNotice: notice, todos: [] }, null).peek).toBeNull();
    expect(freshNotice({ todos: [todo] }, null)).toEqual({ key: null, peek: null });
  });
});
