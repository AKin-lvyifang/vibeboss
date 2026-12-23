import { describe, expect, it } from "vite-plus/test";

import { ThreadId } from "@t3tools/contracts";
import { makeThreadFixture } from "../../test-fixtures";
import {
  arrangeSplitThreads,
  cutOlderThreads,
  splitStateOnlyDrop,
  splitThreadKey,
  type SplitCategory,
} from "./vibebossSplitThreads.logic";

const OWN = [{ id: "dragged", orderKey: "d" }];
const OTHERS = [
  { id: "dragged", orderKey: "d" },
  { id: "member", orderKey: "e" },
];
const moveActive = (effects: { unpin?: boolean; unsettle?: boolean; unsnooze?: boolean }) =>
  ({
    kind: "move-active",
    order: ["dragged"],
    assignments: OWN,
    unpin: effects.unpin ?? false,
    unsettle: effects.unsettle ?? false,
    unsnooze: effects.unsnooze ?? false,
  }) as const;
const pin = (extraAssignments: ReadonlyArray<{ id: string; orderKey: string }>) =>
  ({ kind: "pin", order: ["dragged"], orderKey: "d", extraAssignments }) as const;
const reorderPinned = (assignments: ReadonlyArray<{ id: string; orderKey: string }>) =>
  ({ kind: "reorder-pinned", order: ["dragged"], assignments }) as const;

/** Every key a plan would write, as handleThreadDragEnd sends them. */
function keyWrites(plan: ReturnType<typeof splitStateOnlyDrop>) {
  if (plan === null) return [];
  switch (plan.kind) {
    case "move-active":
      return plan.assignments.map((a) => `active:${a.id}`);
    case "reorder-pinned":
      return plan.assignments.map((a) => `pin:${a.id}`);
    case "pin":
      return [
        ...(plan.orderKey === undefined ? [] : ["pin:dragged"]),
        ...plan.extraAssignments.map((a) => `pin:${a.id}`),
      ];
    default:
      return [];
  }
}

describe("split view drops", () => {
  // Rule: every state change goes through; the dragged thread may write its own pin key; no Active
  // order and no other thread's key. A drop that would only reorder is no drop.
  const CASES = [
    { name: "Active, reordered", plan: moveActive({}), changesGroup: false, expect: null },
    {
      name: "Pinned, to Active",
      plan: moveActive({ unpin: true }),
      changesGroup: false,
      expect: [],
    },
    {
      name: "Snoozed, back",
      plan: moveActive({ unsnooze: true }),
      changesGroup: false,
      expect: [],
    },
    {
      name: "Settled, back",
      plan: moveActive({ unsettle: true }),
      changesGroup: false,
      expect: [],
    },
    { name: "an Active group, leaving it", plan: moveActive({}), changesGroup: true, expect: [] },
    {
      name: "Active, to Settled",
      plan: { kind: "settle" } as const,
      changesGroup: false,
      expect: [],
    },
    {
      name: "Active, into Pinned where its own key fits",
      plan: pin([]),
      changesGroup: false,
      expect: ["pin:dragged"],
    },
    {
      // QA round 6: the full list puts it in the group with its own pin key and leaves the others'.
      name: "Active, into a pinned group where its own key fits",
      plan: pin([]),
      changesGroup: true,
      expect: ["pin:dragged"],
    },
    {
      name: "an Active group, into a pinned group",
      plan: pin([]),
      changesGroup: true,
      expect: ["pin:dragged"],
    },
    {
      name: "Active, into a pinned group where its key would move members",
      plan: pin(OTHERS),
      changesGroup: true,
      // The top of Pinned, as the context menu pins: still pinned and in the group.
      expect: [],
    },
    { name: "Pinned, reordered", plan: reorderPinned(OWN), changesGroup: false, expect: null },
    {
      name: "a pinned group, leaving it within Pinned",
      plan: reorderPinned(OWN),
      changesGroup: true,
      expect: ["pin:dragged"],
    },
    {
      name: "a pinned group's first member, leaving it (its heir would take a key)",
      plan: reorderPinned(OTHERS),
      changesGroup: true,
      expect: [],
    },
  ];

  it.each(CASES)("$name", ({ plan, changesGroup, expect: writes }) => {
    const result = splitStateOnlyDrop(plan, { dragged: "dragged", changesGroup });
    if (writes === null) {
      // The row is not offered as a target.
      expect(result).toBeNull();
      return;
    }
    expect(result?.kind).toBe(plan.kind);
    expect(keyWrites(result)).toEqual(writes);
    if (result?.kind === "move-active" && plan.kind === "move-active") {
      expect([result.unpin, result.unsettle, result.unsnooze]).toEqual([
        plan.unpin,
        plan.unsettle,
        plan.unsnooze,
      ]);
    }
  });
});

describe("split view tabs", () => {
  it("counts the time-filtered All tab from every tab while keeping groups and held working rows", () => {
    const old = "2026-01-01T00:00:00.000Z";
    const recent = "2026-01-03T00:00:00.000Z";
    const group = { id: "test-group", name: "Linked threads" };
    const pinned = makeThreadFixture({ id: ThreadId.make("pinned"), updatedAt: old });
    const olderRead = makeThreadFixture({ id: ThreadId.make("older-read"), updatedAt: old });
    const olderOpen = makeThreadFixture({ id: ThreadId.make("older-open"), updatedAt: old });
    const member = makeThreadFixture({ id: ThreadId.make("group-read"), updatedAt: old, group });
    const groupedUnread = makeThreadFixture({
      id: ThreadId.make("group-unread"),
      updatedAt: old,
      group,
    });
    const held = makeThreadFixture({ id: ThreadId.make("held"), updatedAt: old });
    const running = makeThreadFixture({ id: ThreadId.make("running"), updatedAt: recent });
    const firstAttention = makeThreadFixture({
      id: ThreadId.make("first-attention"),
      updatedAt: old,
    });
    const nextAttention = makeThreadFixture({
      id: ThreadId.make("next-attention"),
      updatedAt: recent,
    });
    const categories = new Map<string, SplitCategory>([
      [splitThreadKey(groupedUnread), "unread"],
      [splitThreadKey(running), "running"],
      [splitThreadKey(firstAttention), "attention"],
      [splitThreadKey(nextAttention), "attention"],
    ]);
    const categoryOf = (key: string) => categories.get(key) ?? null;
    const input = {
      cutoffMs: Date.parse(recent),
      routeThreadKey: splitThreadKey(olderOpen),
      pinned: [pinned],
      active: [nextAttention, olderRead, olderOpen, member, groupedUnread, firstAttention],
      working: [held, running],
      visibleWorking: [held, running],
      placeOf: (key: string) =>
        key === splitThreadKey(held) ? ("unread" as const) : categoryOf(key),
      categoryOf,
    };
    const all = arrangeSplitThreads({ ...input, tab: "all" });
    expect(all.active).toEqual([
      nextAttention,
      firstAttention,
      member,
      groupedUnread,
      held,
      olderOpen,
    ]);
    expect(all.olderCount).toBe(1);
    expect(all.visibleWorking).toEqual([running]);
    expect(all.tabCounts).toEqual({ all: 8, attention: 2, unread: 1, running: 1 });

    const attention = arrangeSplitThreads({ ...input, tab: "attention" });
    expect(attention.active).toEqual([firstAttention, nextAttention]);
    expect(attention.tabCounts).toEqual(all.tabCounts);

    const unread = arrangeSplitThreads({ ...input, tab: "unread" });
    expect(unread.active).toEqual([groupedUnread, held]);
    expect(unread.tabCounts).toEqual(all.tabCounts);
  });
});

describe("single column time filter", () => {
  it("hides only older read threads and keeps the user's order", () => {
    const old = "2026-01-01T00:00:00.000Z";
    const recent = "2026-01-03T00:00:00.000Z";
    const thread = (id: string, updatedAt: string, groupId?: string) =>
      makeThreadFixture({
        id: ThreadId.make(id),
        updatedAt,
        ...(groupId ? { group: { id: groupId, name: groupId } } : {}),
      });
    const threads = [
      thread("old-unread", old),
      thread("old-read", old),
      thread("recent-read", recent),
      thread("old-open", old),
      thread("old-grouped", old, "pair"),
      thread("recent-grouped", recent, "pair"),
      thread("old-alone-in-group", old, "alone"),
    ];
    const input = {
      routeThreadKey: splitThreadKey(threads[3]!),
      placeOf: (key: string) => (key === splitThreadKey(threads[0]!) ? ("unread" as const) : null),
    };
    expect(
      cutOlderThreads(threads, { ...input, cutoffMs: Date.parse(recent) }).map(({ id }) => id),
    ).toEqual(["old-unread", "recent-read", "old-open", "old-grouped", "recent-grouped"]);
    expect(cutOlderThreads(threads, { ...input, cutoffMs: null })).toBe(threads);
  });
});
