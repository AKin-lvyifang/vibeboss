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
}

/** A drop as the All tab reads it: the dragged thread goes right before or after an anchor row. */
export interface SplitAnchoredOrder {
  /** The Active order to store: today's stored order with only the dragged thread moved. */
  readonly order: readonly string[];
  readonly anchor: string;
  readonly side: "before" | "after";
}

/**
 * The All tab's rows are not the stored order, so a drop means "put D next to T" and moves D in
 * the stored order only. It writes only when D and T share a class and a container (no group, same
 * custom section); `verify` renders the result with the list's own arrangement and has the last word.
 */
export function planSplitAnchoredOrder(input: {
  /** The shown Active rows with the dragged thread where the drop puts it. */
  readonly shownOrder: readonly string[];
  readonly dragged: string;
  /** The stored Active order today; the dragged thread may be missing (Pinned, Snoozed, Settled). */
  readonly storedOrder: readonly string[];
  /** Each thread's own class rank, from its own state. */
  readonly rankOf: (key: string) => number;
  /** Each thread's group once the drop's other effects apply; null for none. */
  readonly groupOf: (key: string) => string | null;
  /** The dragged thread's group before the drop. */
  readonly draggedGroupBefore: string | null;
  readonly sectionOf: (key: string) => string | null;
  readonly verify: (anchored: SplitAnchoredOrder) => boolean;
}): SplitAnchoredOrder | null {
  const { dragged } = input;
  const at = input.shownOrder.indexOf(dragged);
  if (at === -1) return null;
  // A group lists at its first member's key, so moving into, out of or next to one shifts more than D.
  if (input.draggedGroupBefore !== null || input.groupOf(dragged) !== null) return null;
  const candidates = [
    { anchor: input.shownOrder[at + 1], side: "before" as const },
    { anchor: input.shownOrder[at - 1], side: "after" as const },
  ];
  const rest = input.storedOrder.filter((key) => key !== dragged);
  for (const { anchor, side } of candidates) {
    if (anchor === undefined) continue;
    if (input.rankOf(anchor) !== input.rankOf(dragged)) continue;
    if (input.groupOf(anchor) !== null) continue;
    if (input.sectionOf(anchor) !== input.sectionOf(dragged)) continue;
    const anchorAt = rest.indexOf(anchor);
    if (anchorAt === -1) continue;
    const insertAt = side === "before" ? anchorAt : anchorAt + 1;
    const anchored = {
      order: [...rest.slice(0, insertAt), dragged, ...rest.slice(insertAt)],
      anchor,
      side,
    };
    if (input.verify(anchored)) return anchored;
  }
  return null;
}

/** Whether the shown rows put `dragged` right on the given side of `anchor`. */
export function splitShowsNextTo(
  shown: readonly string[],
  dragged: string,
  anchor: string,
  side: "before" | "after",
): boolean {
  const anchorAt = shown.indexOf(anchor);
  return anchorAt !== -1 && shown[side === "before" ? anchorAt - 1 : anchorAt + 1] === dragged;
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
  const shown = units
    .map((unit, index) => ({ unit, index, bucket: bucketOf(unit) }))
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
    tabCounts: {
      all: counts.attention + counts.unread + counts.running + readShown,
      ...counts,
    },
  };
}
