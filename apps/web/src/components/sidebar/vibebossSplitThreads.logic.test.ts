import { describe, expect, it } from "vite-plus/test";

import { splitOrderKeepsClasses } from "./vibebossSplitThreads.logic";

describe("splitOrderKeepsClasses", () => {
  // waiting (0), unread (1), read (2); a and b share a thread group, so b ranks with a.
  const ranks = new Map([
    ["waiting", 0],
    ["unread-1", 1],
    ["unread-2", 1],
    ["a", 1],
    ["b", 1],
    ["read", 2],
  ]);
  const rankOf = (key: string) => ranks.get(key) ?? 2;

  it("lets a drop reorder threads within a class but not move one into another class", () => {
    expect(
      splitOrderKeepsClasses(["waiting", "unread-2", "unread-1", "a", "b", "read"], rankOf),
    ).toBe(true);
    // A read thread dropped above a waiting one would be written there yet shown among the read.
    expect(
      splitOrderKeepsClasses(["read", "waiting", "unread-1", "unread-2", "a", "b"], rankOf),
    ).toBe(false);
    expect(
      splitOrderKeepsClasses(["waiting", "unread-1", "read", "unread-2", "a", "b"], rankOf),
    ).toBe(false);
    // A thread from another shelf takes its own class's rank.
    expect(splitOrderKeepsClasses(["waiting", "settled-read", "unread-1"], rankOf)).toBe(false);
  });
});
