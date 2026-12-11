import { describe, expect, it } from "vite-plus/test";

import { splitStateOnlyDrop } from "./vibebossSplitThreads.logic";

const KEYS = [{ id: "dragged", orderKey: "m" }];
const moveActive = (effects: { unpin?: boolean; unsettle?: boolean; unsnooze?: boolean }) =>
  ({
    kind: "move-active",
    order: ["dragged"],
    assignments: KEYS,
    unpin: effects.unpin ?? false,
    unsettle: effects.unsettle ?? false,
    unsnooze: effects.unsnooze ?? false,
  }) as const;

describe("split view drops", () => {
  // Every drop the split view can plan, by where the thread comes from. Landing beside a thread of
  // the same class or another one plans the same kind; only its order would differ.
  const SOURCES = [
    { source: "Active, reordered", plan: moveActive({}), changesGroup: false, effect: false },
    {
      source: "Pinned, to Active",
      plan: moveActive({ unpin: true }),
      changesGroup: false,
      effect: true,
    },
    {
      source: "Snoozed, back",
      plan: moveActive({ unsnooze: true }),
      changesGroup: false,
      effect: true,
    },
    {
      source: "Settled, back",
      plan: moveActive({ unsettle: true }),
      changesGroup: false,
      effect: true,
    },
    {
      source: "a thread group, leaving it",
      plan: moveActive({}),
      changesGroup: true,
      effect: true,
    },
    {
      source: "Active, to Pinned",
      plan: { kind: "pin", order: ["dragged"], orderKey: "b", extraAssignments: KEYS } as const,
      changesGroup: false,
      effect: true,
    },
    {
      source: "Pinned, reordered",
      plan: { kind: "reorder-pinned", order: ["dragged"], assignments: KEYS } as const,
      changesGroup: false,
      effect: false,
    },
    {
      source: "Active, to Settled",
      plan: { kind: "settle" } as const,
      changesGroup: false,
      effect: true,
    },
  ];

  it.each(SOURCES)(
    "$source: writes no order key, keeps the state change",
    ({ plan, changesGroup, effect }) => {
      const result = splitStateOnlyDrop(plan, { changesGroup, pinNeedsKey: false });
      if (!effect) {
        // A drop that would only reorder is no drop: the row is not offered as a target.
        expect(result).toBeNull();
        return;
      }
      expect(result).not.toBeNull();
      expect(result?.kind).toBe(plan.kind);
      if (result?.kind === "move-active") {
        expect(result.assignments).toEqual([]);
        expect([result.unpin, result.unsettle, result.unsnooze]).toEqual(
          plan.kind === "move-active" ? [plan.unpin, plan.unsettle, plan.unsnooze] : [],
        );
      }
      if (result?.kind === "pin") {
        expect(result.orderKey).toBeUndefined();
        expect(result.extraAssignments).toEqual([]);
      }
    },
  );

  it("refuses a keyless pin where it would carry a thread group along", () => {
    const pin = { kind: "pin", order: ["dragged"], orderKey: "b", extraAssignments: [] } as const;
    expect(splitStateOnlyDrop(pin, { changesGroup: false, pinNeedsKey: true })).toBeNull();
  });
});
