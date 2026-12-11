import { describe, expect, it } from "vite-plus/test";

import { gateSplitActiveDrop, splitDropMayWriteOrder } from "./vibebossSplitThreads.logic";

// The All tab lists Active as attention (0), unread (1), read (2).
const RANKS: Record<string, number> = { w1: 0, w2: 0, u1: 1, u2: 1, r1: 2, r2: 2 };
const ROWS = ["w1", "w2", "u1", "u2", "r1", "r2"];
const rowRankOf = (key: string) => RANKS[key];
const CLASS_RANK = { attention: 0, unread: 1, read: 2 } as const;
// A place inside each class, and one inside another class.
const INSIDE = { attention: "w1", unread: "u1", read: "r1" } as const;
const OUTSIDE = { attention: "u1", unread: "r1", read: "w1" } as const;

const SOURCES = {
  active: { unpin: false, unsettle: false, unsnooze: false, changesGroup: false },
  "custom section": { unpin: false, unsettle: false, unsnooze: false, changesGroup: false },
  pinned: { unpin: true, unsettle: false, unsnooze: false, changesGroup: false },
  snoozed: { unpin: false, unsettle: false, unsnooze: true, changesGroup: false },
  settled: { unpin: false, unsettle: true, unsnooze: false, changesGroup: false },
  "a thread group, leaving it": {
    unpin: false,
    unsettle: false,
    unsnooze: false,
    changesGroup: true,
  },
} as const;

function drop(source: keyof typeof SOURCES, threadClass: keyof typeof CLASS_RANK, after: string) {
  const order = ROWS.flatMap((key) => (key === after ? [key, "moved"] : [key]));
  const { changesGroup, ...effects } = SOURCES[source];
  const plan = { assignments: [{ id: "moved", orderKey: "k" }], ...effects };
  return gateSplitActiveDrop(plan, {
    mayWriteOrder: splitDropMayWriteOrder({
      order,
      moved: [{ key: "moved", rank: CLASS_RANK[threadClass] }],
      rowRankOf,
    }),
    changesGroup,
  });
}

describe("split view drop gate", () => {
  const cases = Object.keys(SOURCES).flatMap((source) =>
    Object.keys(CLASS_RANK).flatMap((threadClass) =>
      (["inside", "outside"] as const).map((landing) => ({
        source: source as keyof typeof SOURCES,
        threadClass: threadClass as keyof typeof CLASS_RANK,
        landing,
      })),
    ),
  );

  it.each(cases)(
    "$source, $threadClass thread dropped $landing its class: writes order only inside, keeps other effects",
    ({ source, threadClass, landing }) => {
      const after = (landing === "inside" ? INSIDE : OUTSIDE)[threadClass];
      const gated = drop(source, threadClass, after);
      const { changesGroup, ...effects } = SOURCES[source];
      const hasOtherEffect = changesGroup || Object.values(effects).some(Boolean);
      if (landing === "inside") {
        expect(gated).toEqual({ assignments: [{ id: "moved", orderKey: "k" }], ...effects });
      } else if (hasOtherEffect) {
        expect(gated).toEqual({ assignments: [], ...effects });
      } else {
        expect(gated).toBeNull();
      }
    },
  );

  it("wakes a snoozed unread thread wherever it lands, and orders it only among unread rows", () => {
    // QA: dropped on a read row, it used to wake and also write an order the list could not show.
    expect(drop("snoozed", "unread", "r1")).toEqual({
      assignments: [],
      unpin: false,
      unsettle: false,
      unsnooze: true,
    });
    // QA: dropped on another unread row, it used to be refused.
    expect(drop("snoozed", "unread", "u1")?.assignments).toHaveLength(1);
  });

  it("lets an unread member leave a mixed group but writes no order above the group", () => {
    // The group (attention + unread) sits with the attention rows, so the order above it is attention's.
    const order = ["w1", "moved", "g-attention", "g-unread-mate", "u1", "r1"];
    const ranks: Record<string, number> = {
      w1: 0,
      "g-attention": 0,
      "g-unread-mate": 0,
      u1: 1,
      r1: 2,
    };
    const mayWriteOrder = splitDropMayWriteOrder({
      order,
      moved: [{ key: "moved", rank: 1 }],
      rowRankOf: (key) => ranks[key],
    });
    const plan = {
      assignments: [{ id: "moved", orderKey: "0zw" }],
      unpin: false,
      unsettle: false,
      unsnooze: false,
    };
    expect(gateSplitActiveDrop(plan, { mayWriteOrder, changesGroup: true })).toEqual({
      ...plan,
      assignments: [],
    });
  });

  it("writes no order for a whole group whose members are in different classes", () => {
    expect(
      splitDropMayWriteOrder({
        order: ["w1", "a", "b", "w2", "u1"],
        moved: [
          { key: "a", rank: 0 },
          { key: "b", rank: 1 },
        ],
        rowRankOf,
      }),
    ).toBe(false);
    expect(
      splitDropMayWriteOrder({
        order: ["w1", "a", "b", "w2", "u1"],
        moved: [
          { key: "a", rank: 0 },
          { key: "b", rank: 0 },
        ],
        rowRankOf,
      }),
    ).toBe(true);
  });
});
