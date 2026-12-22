import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";

import { isLatestRunSettled } from "../../session-logic";
import type { planSidebarThreadDrop } from "../Sidebar.logic";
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

/** Read threads older than this drop out of the All tab; null keeps every one. */
export function splitRangeCutoffMs(range: SplitTimeRange, nowMs: number): number | null {
  if (range === "all") return null;
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const days = range === "today" ? 0 : range === "3d" ? 2 : 6;
  startOfToday.setDate(startOfToday.getDate() - days);
  return startOfToday.getTime();
}

const activityByThread = new WeakMap<
  EnvironmentThreadShell,
  { readonly timestamp: string | null; readonly ms: number }
>();

export function splitThreadActivity(thread: EnvironmentThreadShell) {
  // Shell snapshots are immutable. Tabs, cutoffs and the attention queue share this timestamp.
  const cached = activityByThread.get(thread);
  if (cached !== undefined) return cached;
  const timestamp = resolveThreadActivityTimestamp(thread);
  const activity = { timestamp, ms: timestamp === null ? 0 : Date.parse(timestamp) };
  activityByThread.set(thread, activity);
  return activity;
}

const BUCKET: Record<SplitCategory | "read", number> = {
  attention: 0,
  unread: 1,
  read: 2,
  running: 2,
};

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

/**
 * Single column: drops read threads older than the time filter and keeps the rest in their order.
 * Threads grouped with another listed one stay, so a group never loses rows.
 */
export function cutOlderThreads(
  threads: readonly EnvironmentThreadShell[],
  input: {
    readonly cutoffMs: number | null;
    readonly routeThreadKey: string | null;
    readonly placeOf: (key: string) => SplitCategory | null;
  },
): readonly EnvironmentThreadShell[] {
  const { cutoffMs } = input;
  if (cutoffMs === null) return threads;
  const groupSizes = new Map<string, number>();
  for (const { group } of threads) {
    if (group) groupSizes.set(group.id, (groupSizes.get(group.id) ?? 0) + 1);
  }
  return threads.filter((thread) => {
    const key = splitThreadKey(thread);
    return (
      splitThreadActivity(thread).ms >= cutoffMs ||
      key === input.routeThreadKey ||
      input.placeOf(key) !== null ||
      (thread.group != null && groupSizes.get(thread.group.id)! > 1)
    );
  });
}

type SidebarDropPlan = ReturnType<typeof planSidebarThreadDrop>;

/**
 * The split view orders its list by state, so a drop there changes state only: settle, wake,
 * un-settle, pin, unpin, or a thread group. It writes no Active order and no other thread's key;
 * the dragged thread may take its own pin key, or the top of Pinned when that would move others.
 * A drop that would only reorder is no drop.
 */
export function splitStateOnlyDrop(
  plan: SidebarDropPlan,
  input: { readonly dragged: string; readonly changesGroup: boolean },
): SidebarDropPlan | null {
  const ownOnly = (assignments: ReadonlyArray<{ readonly id: string }>) =>
    assignments.every((assignment) => assignment.id === input.dragged);
  switch (plan.kind) {
    case "none":
    case "settle":
      return plan;
    case "pin":
      return ownOnly(plan.extraAssignments)
        ? plan
        : { ...plan, orderKey: undefined, extraAssignments: [] };
    case "reorder-pinned":
      if (!input.changesGroup) return null;
      return ownOnly(plan.assignments) ? plan : { ...plan, assignments: [] };
    case "move-active":
      return plan.unpin || plan.unsettle || plan.unsnooze || input.changesGroup
        ? { ...plan, assignments: [] }
        : null;
  }
}

/**
 * All tab: Pinned as is, then attention, unread and read in their existing order, read ones cut
 * by the time filter; Working keeps its shelf. Other tabs: one flat list of that class.
 * Thread groups move as one block so their rows stay together.
 */
export function arrangeSplitThreads(input: ArrangeSplitThreadsInput): ArrangedSplitThreads {
  const counts = { attention: 0, unread: 0, running: 0 };
  const candidates: Array<{
    thread: EnvironmentThreadShell;
    key: string;
    place: SplitCategory | null;
    category: SplitCategory | null;
  }> = [];
  const matches: EnvironmentThreadShell[] = [];
  const heldWorking = new Set<string>();
  let readShown = 0;

  for (const [section, threads] of [
    ["pinned", input.pinned],
    ["active", input.active],
    ["working", input.working],
  ] as const) {
    for (const thread of threads) {
      const key = splitThreadKey(thread);
      const category = input.categoryOf(key);
      const place = input.placeOf(key);
      if (category !== null) counts[category] += 1;
      if (place === input.tab) matches.push(thread);
      if (section === "pinned") {
        if (category === null) readShown += 1;
      } else if (section === "active") {
        candidates.push({ thread, key, place, category });
      } else if (place !== null && place !== "running" && place !== category) {
        candidates.push({ thread, key, place, category });
        heldWorking.add(key);
      }
    }
  }

  const buckets: [EnvironmentThreadShell[], EnvironmentThreadShell[], EnvironmentThreadShell[]] = [
    [],
    [],
    [],
  ];
  let olderCount = 0;
  for (let start = 0; start < candidates.length;) {
    const first = candidates[start]!;
    const groupId = first.thread.group?.id;
    let end = start + 1;
    if (groupId !== undefined) {
      while (candidates[end]?.thread.group?.id === groupId) end += 1;
    }
    if (
      end === start + 1 &&
      input.cutoffMs !== null &&
      first.place === null &&
      first.key !== input.routeThreadKey &&
      splitThreadActivity(first.thread).ms < input.cutoffMs
    ) {
      olderCount += 1;
    } else {
      let bucket = BUCKET[first.place ?? "read"];
      for (let index = start; index < end; index += 1) {
        const entry = candidates[index]!;
        if (entry.category === null) readShown += 1;
        if (input.tab === "all") bucket = Math.min(bucket, BUCKET[entry.place ?? "read"]);
      }
      if (input.tab === "all") {
        const target = buckets[bucket]!;
        for (let index = start; index < end; index += 1) target.push(candidates[index]!.thread);
      }
    }
    start = end;
  }

  const tabCounts = {
    all: counts.attention + counts.unread + counts.running + readShown,
    ...counts,
  };
  if (input.tab !== "all") {
    return {
      pinned: [],
      active:
        input.tab === "attention"
          ? matches
              .map((thread) => ({ thread, at: splitThreadActivity(thread).ms }))
              .sort((a, b) => a.at - b.at)
              .map(({ thread }) => thread)
          : matches,
      working: [],
      visibleWorking: [],
      olderCount: 0,
      tabCounts,
    };
  }

  return {
    pinned: input.pinned,
    active: buckets.flat(),
    working:
      heldWorking.size > 0
        ? input.working.filter((thread) => !heldWorking.has(splitThreadKey(thread)))
        : input.working,
    visibleWorking:
      heldWorking.size > 0
        ? input.visibleWorking.filter((thread) => !heldWorking.has(splitThreadKey(thread)))
        : input.visibleWorking,
    olderCount,
    tabCounts,
  };
}
