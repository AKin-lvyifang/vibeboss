import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";

import { isLatestRunSettled } from "../../session-logic";
import { showsMemoryToConfirm } from "../vibeboss/threadMemoryStatus";

/** VibeBoss split view: what a thread asks of the user. One rule feeds tabs, counts and the next-thread jump. */
export type SplitCategory = "attention" | "unread" | "running";
export type SplitThreadTab = "all" | SplitCategory;
export type SplitTimeRange = "today" | "3d" | "7d" | "all";

export interface SplitThreadClass {
  readonly category: SplitCategory | null;
  /** Attention and unread rows show a dot; attention keeps the status's own color. */
  readonly dotClass: string | null;
}

// Same colors as resolveThreadStatusPill's dots.
const AMBER_DOT = "bg-amber-500 dark:bg-amber-300/90";
const INDIGO_DOT = "bg-indigo-500 dark:bg-indigo-300/90";
const RED_DOT = "bg-red-500 dark:bg-red-300/90";
const VIOLET_DOT = "bg-violet-500 dark:bg-violet-300/90";
const GUEST_DOT = "bg-guest";
const UNREAD_DOT = "bg-primary";

const NO_RANKS: ReadonlyMap<string, number> = new Map();
const NONE: SplitThreadClass = { category: null, dotClass: null };
const RUNNING: SplitThreadClass = { category: "running", dotClass: null };
const attention = (dotClass: string): SplitThreadClass => ({ category: "attention", dotClass });

export type SplitClassifiable = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "pendingMemoryItemCount"
  | "runtime"
  | "blockedOnThreadWait"
  | "connectionPhase"
  | "remoteWorking"
  | "pendingBackgroundTasks"
  | "latestRun"
  | "interactionMode"
  | "hasActionableProposedPlan"
> & { readonly lastVisitedAt?: string | null | undefined };

/** Follows the row's own status order, so a dot never disagrees with what the row shows. */
export function classifySplitThread(thread: SplitClassifiable): SplitThreadClass {
  const status = resolveThreadListRowStatus(thread);
  switch (status) {
    case "approval":
      return attention(AMBER_DOT);
    case "input":
      return attention(INDIGO_DOT);
    case "request":
      return attention(GUEST_DOT);
    case "connecting":
    case "preparing":
    case "working":
    case "waiting":
      return RUNNING;
    case "reconnecting":
    case "offline":
      return NONE;
  }
  if (showsMemoryToConfirm(status, thread.pendingMemoryItemCount)) return attention(AMBER_DOT);
  if (status === "limited") return attention(AMBER_DOT);
  if (status === "failed") return attention(RED_DOT);
  if (
    !thread.hasPendingUserInput &&
    thread.interactionMode === "plan" &&
    thread.hasActionableProposedPlan &&
    isLatestRunSettled(thread.latestRun, thread.runtime)
  ) {
    return attention(VIOLET_DOT);
  }
  if (hasUnseenCompletion(thread)) return { category: "unread", dotClass: UNREAD_DOT };
  return NONE;
}

export function splitThreadKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export interface SplitCounts {
  readonly attention: number;
  readonly unread: number;
  readonly running: number;
}

export const NO_SPLIT_COUNTS: SplitCounts = { attention: 0, unread: 0, running: 0 };

export function countSplitCategories(categories: Iterable<SplitCategory | null>): SplitCounts {
  let attentionCount = 0;
  let unread = 0;
  let running = 0;
  for (const category of categories) {
    if (category === "attention") attentionCount += 1;
    else if (category === "unread") unread += 1;
    else if (category === "running") running += 1;
  }
  return { attention: attentionCount, unread, running };
}

/** Read threads older than this drop out of the All tab; null keeps every one. */
export function splitRangeCutoffMs(range: SplitTimeRange, nowMs: number): number | null {
  if (range === "all") return null;
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const days = range === "today" ? 0 : range === "3d" ? 2 : 6;
  startOfToday.setDate(startOfToday.getDate() - days);
  return startOfToday.getTime();
}

function activityMs(thread: EnvironmentThreadShell): number {
  const timestamp = resolveThreadActivityTimestamp(thread);
  const parsed = timestamp === null ? Number.NaN : Date.parse(timestamp);
  return Number.isNaN(parsed) ? 0 : parsed;
}

const BUCKET: Record<SplitCategory | "read", number> = {
  attention: 0,
  unread: 1,
  read: 2,
  running: 2,
};

/** A thread's class rank in the All tab; a thread group takes its members' lowest. */
export function splitClassRank(place: SplitCategory | null): number {
  return BUCKET[place ?? "read"];
}

export interface ArrangeSplitThreadsInput {
  readonly tab: SplitThreadTab;
  readonly cutoffMs: number | null;
  /** The open thread stays listed whatever the filter says. */
  readonly routeThreadKey: string | null;
  readonly pinned: readonly EnvironmentThreadShell[];
  readonly active: readonly EnvironmentThreadShell[];
  readonly working: readonly EnvironmentThreadShell[];
  readonly visibleWorking: readonly EnvironmentThreadShell[];
  /** Where a thread sorts and which tab lists it: its live class, or the one it held when the user opened it. */
  readonly placeOf: (key: string) => SplitCategory | null;
  /** What the counts read: the live class only. */
  readonly categoryOf: (key: string) => SplitCategory | null;
}

export interface ArrangedSplitThreads {
  readonly pinned: readonly EnvironmentThreadShell[];
  readonly active: readonly EnvironmentThreadShell[];
  readonly working: readonly EnvironmentThreadShell[];
  readonly visibleWorking: readonly EnvironmentThreadShell[];
  /** Read threads the time filter hides from the All tab. */
  readonly olderCount: number;
  readonly tabCounts: Record<SplitThreadTab, number>;
  /** All tab: each active row's class rank (attention, unread, read), shared by its thread group. */
  readonly rankByKey: ReadonlyMap<string, number>;
}

/**
 * Whether a drop in the All tab may write Active order keys. Each moved thread's class comes from
 * the thread itself; the rows around it are read where the list shows them. The drop may write
 * only when the moved threads share a class and land inside that class's run of rows, so the
 * written order is one the class-sorted list can show.
 */
export function splitDropMayWriteOrder(input: {
  /** The Active order the drop would write. */
  readonly order: readonly string[];
  /** The dragged threads, each with its own class rank (splitClassRank). */
  readonly moved: ReadonlyArray<{ readonly key: string; readonly rank: number }>;
  /** Where the list shows each other row, or undefined for a row it does not sort by class. */
  readonly rowRankOf: (key: string) => number | undefined;
}): boolean {
  const rank = input.moved[0]?.rank;
  if (rank === undefined || input.moved.some((thread) => thread.rank !== rank)) return false;
  const movedKeys = new Set(input.moved.map((thread) => thread.key));
  const positions = input.order.flatMap((key, index) => (movedKeys.has(key) ? [index] : []));
  if (positions.length === 0) return false;
  const first = Math.min(...positions);
  const last = Math.max(...positions);
  return input.order.every((key, index) => {
    if (movedKeys.has(key)) return true;
    const rowRank = input.rowRankOf(key);
    if (rowRank === undefined) return true;
    return index < first ? rowRank <= rank : index > last ? rowRank >= rank : rowRank === rank;
  });
}

/**
 * A drop to Active that may not write order keys keeps its other effects (unpin, un-settle,
 * wake, leaving or joining a thread group) and lands in its class's default place. With no
 * other effect it is no drop at all.
 */
export function gateSplitActiveDrop<
  P extends {
    readonly assignments: ReadonlyArray<unknown>;
    readonly unpin: boolean;
    readonly unsettle: boolean;
    readonly unsnooze: boolean;
  },
>(plan: P, input: { readonly mayWriteOrder: boolean; readonly changesGroup: boolean }): P | null {
  if (input.mayWriteOrder) return plan;
  if (!plan.unpin && !plan.unsettle && !plan.unsnooze && !input.changesGroup) return null;
  return { ...plan, assignments: [] };
}

/**
 * All tab: Pinned as is, then attention, unread and read in their existing order, read ones cut
 * by the time filter; Working keeps its shelf. Other tabs: one flat list of that class.
 * Thread groups move as one block so their rows stay together.
 */
export function arrangeSplitThreads(input: ArrangeSplitThreadsInput): ArrangedSplitThreads {
  const { placeOf, categoryOf } = input;
  const keyOf = splitThreadKey;
  const held = (thread: EnvironmentThreadShell) => {
    const place = placeOf(keyOf(thread));
    return place !== null && place !== "running" && place !== categoryOf(keyOf(thread));
  };
  const listed = [...input.pinned, ...input.active, ...input.working];
  const counts = countSplitCategories(listed.map((thread) => categoryOf(keyOf(thread))));

  if (input.tab !== "all") {
    const all = arrangeSplitThreads({ ...input, tab: "all" }).tabCounts.all;
    const matches = listed.filter((thread) => placeOf(keyOf(thread)) === input.tab);
    const ordered =
      input.tab === "attention"
        ? matches.toSorted((a, b) => activityMs(a) - activityMs(b))
        : matches;
    return {
      pinned: [],
      active: ordered,
      working: [],
      visibleWorking: [],
      olderCount: 0,
      tabCounts: { all, ...counts },
      rankByKey: NO_RANKS,
    };
  }

  // A thread the user just handled stays where it was until the view changes.
  const heldWorking = input.working.filter(held);
  const units: EnvironmentThreadShell[][] = [];
  for (const thread of [...input.active, ...heldWorking]) {
    const last = units.at(-1);
    const groupId = thread.group?.id;
    if (groupId !== undefined && last?.[0]?.group?.id === groupId) last.push(thread);
    else units.push([thread]);
  }
  const bucketOf = (unit: readonly EnvironmentThreadShell[]) =>
    Math.min(...unit.map((thread) => BUCKET[placeOf(keyOf(thread)) ?? "read"]));
  let olderCount = 0;
  const rankByKey = new Map<string, number>();
  const shown = units
    .map((unit, index) => {
      const bucket = bucketOf(unit);
      for (const thread of unit) rankByKey.set(keyOf(thread), bucket);
      return { unit, index, bucket };
    })
    .toSorted((a, b) => a.bucket - b.bucket || a.index - b.index)
    .filter(({ unit }) => {
      if (input.cutoffMs === null || unit.length > 1) return true;
      const thread = unit[0]!;
      const key = keyOf(thread);
      if (placeOf(key) !== null || key === input.routeThreadKey) return true;
      if (activityMs(thread) >= input.cutoffMs) return true;
      olderCount += 1;
      return false;
    })
    .flatMap(({ unit }) => unit);
  const readShown = [...input.pinned, ...shown].filter(
    (thread) => categoryOf(keyOf(thread)) === null,
  ).length;
  return {
    pinned: input.pinned,
    active: shown,
    working: input.working.filter((thread) => !held(thread)),
    visibleWorking: input.visibleWorking.filter((thread) => !held(thread)),
    olderCount,
    rankByKey,
    tabCounts: {
      all: counts.attention + counts.unread + counts.running + readShown,
      ...counts,
    },
  };
}
