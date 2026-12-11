import { describe, expect, it } from "vite-plus/test";

import { splitStateOnlyDrop } from "./vibebossSplitThreads.logic";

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
