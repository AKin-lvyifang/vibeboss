import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  generateSpreadPinOrderKeys,
  planPinnedReorder,
} from "@t3tools/client-runtime/state/thread-sort";
import { describe, expect, it } from "vite-plus/test";

import {
  arrangeSplitThreads,
  gateSplitActiveDrop,
  planSplitAnchoredOrder,
  splitShowsNextTo,
  splitThreadKey,
  type SplitCategory,
} from "./vibebossSplitThreads.logic";

type Spec = { id: string; rank: 0 | 1 | 2; group?: string; section?: string };
const CATEGORY: Record<0 | 1 | 2, SplitCategory | null> = { 0: "attention", 1: "unread", 2: null };

function world(specs: readonly Spec[]) {
  const threads = specs.map(
    (spec) =>
      ({
        environmentId: "env",
        id: spec.id,
        group: spec.group === undefined ? undefined : { id: spec.group },
        latestUserMessageAt: null,
        latestRun: null,
        updatedAt: "2026-12-11T00:00:00.000Z",
      }) as unknown as EnvironmentThreadShell,
  );
  const byKey = new Map(threads.map((thread, index) => [splitThreadKey(thread), specs[index]!]));
  const threadByKey = new Map(threads.map((thread) => [splitThreadKey(thread), thread]));
  const key = (id: string) =>
    splitThreadKey({ environmentId: "env", id } as EnvironmentThreadShell);
  const placeOf = (k: string) => CATEGORY[byKey.get(k)!.rank];
  // The All tab's own arrangement, applied to a stored order.
  const show = (stored: readonly string[]) =>
    arrangeSplitThreads({
      tab: "all",
      cutoffMs: null,
      routeThreadKey: null,
      pinned: [],
      active: stored.map((k) => threadByKey.get(k)!),
      working: [],
      visibleWorking: [],
      placeOf,
      categoryOf: placeOf,
    }).active.map(splitThreadKey);
  return { byKey, key, show };
}

function anchoredDrop(input: {
  specs: readonly Spec[];
  stored: readonly string[];
  dragged: string;
  /** The shown row the drop lands right above; null for the end of the list. */
  landsAbove: string | null;
  draggedGroupAfter?: string | null;
}) {
  const w = world(input.specs);
  const dragged = w.key(input.dragged);
  const stored = input.stored.map(w.key);
  const shown = w.show(stored).filter((k) => k !== dragged);
  const at = input.landsAbove === null ? shown.length : shown.indexOf(w.key(input.landsAbove));
  const shownOrder = [...shown.slice(0, at), dragged, ...shown.slice(at)];
  const section = (k: string) => w.byKey.get(k)!.section ?? null;
  return planSplitAnchoredOrder({
    shownOrder,
    dragged,
    storedOrder: stored.filter((k) => k !== dragged),
    rankOf: (k) => w.byKey.get(k)!.rank,
    groupOf: (k) =>
      k === dragged && input.draggedGroupAfter !== undefined
        ? input.draggedGroupAfter
        : (w.byKey.get(k)!.group ?? null),
    draggedGroupBefore: w.byKey.get(dragged)!.group ?? null,
    sectionOf: section,
    verify: ({ order, anchor, side }) =>
      splitShowsNextTo(
        w.show(order).filter((k) => section(k) === section(dragged)),
        dragged,
        anchor,
        side,
      ),
  });
}

describe("split view anchored drop", () => {
  // Shown All tab: attention w1 w2, unread u1 u2, read r1 r2; stored differently on purpose.
  const BASE: Spec[] = [
    { id: "r1", rank: 2 },
    { id: "u1", rank: 1 },
    { id: "w1", rank: 0 },
    { id: "r2", rank: 2 },
    { id: "w2", rank: 0 },
    { id: "u2", rank: 1 },
  ];
  const STORED = ["r1", "u1", "w1", "r2", "w2", "u2"];
  const INSIDE = { 0: "w2", 1: "u2", 2: "r2" } as const;
  const OUTSIDE = { 0: "u2", 1: "r2", 2: "w2" } as const;
  const SOURCES = {
    active: { effects: { unpin: false, unsettle: false, unsnooze: false }, group: undefined },
    "custom section": {
      effects: { unpin: false, unsettle: false, unsnooze: false },
      group: undefined,
    },
    pinned: { effects: { unpin: true, unsettle: false, unsnooze: false }, group: undefined },
    snoozed: { effects: { unpin: false, unsettle: false, unsnooze: true }, group: undefined },
    settled: { effects: { unpin: false, unsettle: true, unsnooze: false }, group: undefined },
    "a thread group, leaving it": {
      effects: { unpin: false, unsettle: false, unsnooze: false },
      group: "g",
    },
  } as const;
  const cases = Object.keys(SOURCES).flatMap((source) =>
    ([0, 1, 2] as const).flatMap((rank) =>
      (["inside", "outside"] as const).map((landing) => ({
        source: source as keyof typeof SOURCES,
        rank,
        landing,
      })),
    ),
  );

  it.each(cases)(
    "$source, class $rank, landing $landing its class: orders only next to its own class, keeps other effects",
    ({ source, rank, landing }) => {
      const { effects, group } = SOURCES[source];
      const fromActive = source === "active" || source === "custom section";
      const specs: Spec[] = [
        ...BASE,
        {
          id: "d",
          rank,
          ...(group === undefined ? {} : { group }),
          ...(source === "custom section" ? {} : {}),
        },
      ];
      const anchored = anchoredDrop({
        specs,
        stored: fromActive || group !== undefined ? [...STORED, "d"] : STORED,
        dragged: "d",
        landsAbove: (landing === "inside" ? INSIDE : OUTSIDE)[rank],
        ...(group === undefined ? {} : { draggedGroupAfter: null }),
      });
      const plan = { assignments: [{ id: "d", orderKey: "k" }], ...effects };
      const result =
        anchored !== null
          ? plan
          : gateSplitActiveDrop(plan, { mayWriteOrder: false, changesGroup: group !== undefined });
      const hasOtherEffect = group !== undefined || Object.values(effects).some(Boolean);
      // A thread leaving a group never writes order here: the group lists at its first member's key.
      if (landing === "inside" && group === undefined) {
        expect(anchored).not.toBeNull();
        expect(result).toEqual(plan);
      } else if (hasOtherEffect) {
        expect(anchored).toBeNull();
        expect(result).toEqual({ assignments: [], ...effects });
      } else {
        expect(anchored).toBeNull();
        expect(result).toBeNull();
      }
    },
  );

  it("keeps a snoozed member of a mixed group in its group and writes no order", () => {
    // QA round 3: dropped between two lone unread threads, it woke, kept its group, and the
    // order written was one the list could not show (it went back to the group).
    const specs: Spec[] = [
      { id: "waiting", rank: 0, group: "mixed" },
      { id: "snoozed-unread", rank: 1, group: "mixed" },
      { id: "u1", rank: 1 },
      { id: "u2", rank: 1 },
    ];
    expect(
      anchoredDrop({
        specs,
        stored: ["waiting", "u1", "u2"],
        dragged: "snoozed-unread",
        landsAbove: "u2",
      }),
    ).toBeNull();
  });

  it("moves only the dragged thread in the stored order", () => {
    // QA round 3: a read thread dropped before another read one rewrote six keys and swapped an
    // unread thread with the read target.
    const specs: Spec[] = [
      { id: "r1", rank: 2 },
      { id: "u1", rank: 1 },
      { id: "r2", rank: 2 },
      { id: "u2", rank: 1 },
      { id: "r3", rank: 2 },
    ];
    const w = world(specs);
    const anchored = anchoredDrop({
      specs,
      stored: ["r1", "u1", "r2", "u2", "r3"],
      dragged: "r3",
      landsAbove: "r1",
    });
    expect(anchored?.order).toEqual(["r3", "r1", "u1", "r2", "u2"].map(w.key));
  });

  it("holds for random lists and drops: shown next to its anchor, nobody else reordered", () => {
    let seed = 20261211;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
    let written = 0;
    const RUNS = 3000;
    for (let run = 0; run < RUNS; run++) {
      const count = 2 + Math.floor(random() * 9);
      const specs: Spec[] = Array.from({ length: count }, (_, index) => {
        const group = random() < 0.2 ? pick(["g1", "g2"]) : undefined;
        const section = random() < 0.2 ? "s1" : undefined;
        return {
          id: `t${index}`,
          rank: pick([0, 1, 2] as const),
          ...(group === undefined ? {} : { group }),
          ...(section === undefined ? {} : { section }),
        };
      });
      // A group lists its members together; keep them adjacent as the partition does.
      const ids = specs.map((spec) => spec.id).toSorted(() => random() - 0.5);
      const stored = [
        ...ids.filter((id) => specs.find((spec) => spec.id === id)!.group === undefined),
        ...ids.filter((id) => specs.find((spec) => spec.id === id)!.group === "g1"),
        ...ids.filter((id) => specs.find((spec) => spec.id === id)!.group === "g2"),
      ].toSorted(() => random() - 0.5);
      const draggedId = pick(ids);
      // Pinned, Snoozed and Settled threads are not in the stored Active order yet.
      const fromElsewhere = random() < 0.3;
      const storedWithout = stored.filter((id) => id !== draggedId);
      const w = world(specs);
      const shownWithout = w.show(storedWithout.map(w.key));
      const landsAbove = random() < 0.15 ? null : (pick(shownWithout) ?? null);
      const landsAboveId = landsAbove === null ? null : w.byKey.get(landsAbove)!.id;
      const draggedGroupAfter = random() < 0.3 ? null : undefined;
      const anchored = anchoredDrop({
        specs,
        stored: fromElsewhere ? storedWithout : stored,
        dragged: draggedId,
        landsAbove: landsAboveId,
        ...(draggedGroupAfter === undefined ? {} : { draggedGroupAfter }),
      });
      if (anchored === null) continue;
      written += 1;
      const dragged = w.key(draggedId);
      // Run the real key planner from keys that match today's stored order, then sort by key.
      const before = (fromElsewhere ? storedWithout : stored).map(w.key);
      const keys = generateSpreadPinOrderKeys(before.length);
      const keysById = new Map<string, string | null>(
        before.map((k, index) => [k, keys[index]!] as const),
      );
      const assignments = planPinnedReorder({
        orderedIds: anchored.order,
        keysById,
        movedId: dragged,
      });
      const next = new Map(keysById);
      for (const assignment of assignments) next.set(assignment.id, assignment.orderKey);
      const after = [...anchored.order].toSorted((a, b) => (next.get(a)! < next.get(b)! ? -1 : 1));
      // Nobody but the dragged thread changes places in the stored order.
      expect(after.filter((k) => k !== dragged)).toEqual(before.filter((k) => k !== dragged));
      // The list shows the dragged thread right beside its anchor.
      const section = w.byKey.get(dragged)!.section ?? null;
      const shown = w.show(after).filter((k) => (w.byKey.get(k)!.section ?? null) === section);
      expect(splitShowsNextTo(shown, dragged, anchored.anchor, anchored.side)).toBe(true);
    }
    expect(written).toBeGreaterThan(RUNS / 10);
  });
});
