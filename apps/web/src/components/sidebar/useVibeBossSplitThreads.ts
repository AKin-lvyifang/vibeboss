import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import {
  publishAttentionQueue,
  registerAttentionNavigator,
  type AttentionThread,
} from "../../vibebossAttention";
import { useSplitThreadTab, useSplitTimeRange } from "../../vibebossSplitView";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  arrangeSplitThreads,
  classifySplitThread,
  splitClassRank,
  countSplitCategories,
  splitRangeCutoffMs,
  splitThreadKey,
  type ArrangedSplitThreads,
  type SplitCategory,
  type SplitCounts,
} from "./vibebossSplitThreads.logic";

const NO_HOLDS: ReadonlyMap<string, SplitCategory> = new Map();

interface SplitThreadsInput {
  readonly enabled: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  /** The logical project a thread belongs to, as the split view's project list keys it. */
  readonly projectKeyOf: (thread: EnvironmentThreadShell) => string | undefined;
  readonly scopeKey: string | null;
  readonly routeThreadKey: string | null;
  readonly pinned: readonly EnvironmentThreadShell[];
  readonly active: readonly EnvironmentThreadShell[];
  readonly working: readonly EnvironmentThreadShell[];
  readonly visibleWorking: readonly EnvironmentThreadShell[];
}

/**
 * VibeBoss split view: sorts and filters the second column by what each thread asks of the
 * user, counts the same classes per project, and publishes the waiting threads for the jump.
 */
export function useVibeBossSplitThreads(input: SplitThreadsInput) {
  const [tab, setTab] = useSplitThreadTab();
  const [range, setRange] = useSplitTimeRange();
  const nowMinute = useNowMinute();
  const localVisits = useUiStateStore((store) => store.threadLastVisitedAtById);
  const { enabled } = input;

  const classOf = (thread: EnvironmentThreadShell) =>
    classifySplitThread({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localVisits[splitThreadKey(thread)],
      ),
    }).category;

  // Every listed thread, all projects: the left column's counts and the jump read these.
  const nowIso = `${nowMinute}:00.000Z`;
  const allThreads = enabled
    ? filterVisibleThreadListThreads(input.threads, {
        delegatedUnderParent: input.delegatedUnderParent,
      }).filter(
        (thread) =>
          thread.settledOverride !== "settled" && !effectiveSnoozed(thread, { now: nowIso }),
      )
    : [];
  const categoryByKey = new Map<string, SplitCategory | null>();
  for (const thread of allThreads) categoryByKey.set(splitThreadKey(thread), classOf(thread));
  for (const thread of [...input.pinned, ...input.active, ...input.working]) {
    const key = splitThreadKey(thread);
    if (!categoryByKey.has(key)) categoryByKey.set(key, classOf(thread));
  }
  const categoryOf = (key: string) => categoryByKey.get(key) ?? null;

  const countsByProject = new Map<string, SplitCounts>();
  if (enabled) {
    const byProject = new Map<string, Array<SplitCategory | null>>();
    for (const thread of allThreads) {
      const projectKey = input.projectKeyOf(thread);
      if (projectKey === undefined) continue;
      const list = byProject.get(projectKey) ?? [];
      list.push(categoryOf(splitThreadKey(thread)));
      byProject.set(projectKey, list);
    }
    for (const [projectKey, list] of byProject) {
      countsByProject.set(projectKey, countSplitCategories(list));
    }
  }
  const totalCounts = countSplitCategories(
    allThreads.map((thread) => categoryOf(splitThreadKey(thread))),
  );

  // An opened unread or attention row keeps its place until the user changes the view.
  const epoch = `${input.scopeKey ?? "*"}\n${tab}\n${range}`;
  const [holds, setHolds] = useState({ epoch, map: NO_HOLDS });
  const heldMap = holds.epoch === epoch ? holds.map : NO_HOLDS;
  if (holds.epoch !== epoch) setHolds({ epoch, map: NO_HOLDS });
  const routeCategory = input.routeThreadKey === null ? null : categoryOf(input.routeThreadKey);
  if (
    enabled &&
    input.routeThreadKey !== null &&
    (routeCategory === "attention" || routeCategory === "unread") &&
    heldMap.get(input.routeThreadKey) !== routeCategory
  ) {
    setHolds({ epoch, map: new Map(heldMap).set(input.routeThreadKey, routeCategory) });
  }
  const placeOf = (key: string): SplitCategory | null => {
    const live = categoryOf(key);
    if (live === "attention" || live === "unread") return live;
    return heldMap.get(key) ?? live;
  };

  const arranged: ArrangedSplitThreads | null = enabled
    ? arrangeSplitThreads({
        tab,
        cutoffMs: splitRangeCutoffMs(range, Date.parse(nowIso)),
        routeThreadKey: input.routeThreadKey,
        pinned: input.pinned,
        active: input.active,
        working: input.working,
        visibleWorking: input.visibleWorking,
        placeOf,
        categoryOf,
      })
    : null;

  const queue: AttentionThread[] = allThreads
    .filter((thread) => categoryOf(splitThreadKey(thread)) === "attention")
    .map((thread) => ({ thread, at: resolveThreadActivityTimestamp(thread) ?? "" }))
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .map(({ thread }) => ({
      key: splitThreadKey(thread),
      ref: scopeThreadRef(thread.environmentId, thread.id),
      title: thread.title,
    }));
  const router = useRouter();
  const openThread = (ref: ScopedThreadRef) =>
    void router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the waiting threads to the chat header, which lives outside the sidebar
  useEffect(() => {
    publishAttentionQueue(enabled, queue);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets the chat header navigate through the sidebar's router
  useEffect(() => registerAttentionNavigator(openThread));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the published queue when the sidebar unmounts
  useEffect(() => () => publishAttentionQueue(false, []), []);

  return {
    enabled,
    tab: enabled ? tab : "all",
    setTab,
    range,
    setRange,
    arranged,
    countsByProject,
    totalCounts,
    /** A thread's own class rank, from its own state wherever it is listed (Pinned, Snoozed, Settled, a group). */
    ownRank: (thread: EnvironmentThreadShell) => splitClassRank(classOf(thread)),
    /** The Active rows the All tab would show for a stored order, through the list's own arrangement. */
    showActive: (stored: readonly EnvironmentThreadShell[]) => {
      const storedKeys = new Set(stored.map(splitThreadKey));
      return arrangeSplitThreads({
        tab: "all",
        cutoffMs: splitRangeCutoffMs(range, Date.parse(nowIso)),
        routeThreadKey: input.routeThreadKey,
        pinned: input.pinned.filter((thread) => !storedKeys.has(splitThreadKey(thread))),
        active: stored,
        working: input.working.filter((thread) => !storedKeys.has(splitThreadKey(thread))),
        visibleWorking: input.visibleWorking.filter(
          (thread) => !storedKeys.has(splitThreadKey(thread)),
        ),
        placeOf,
        categoryOf,
      }).active.map(splitThreadKey);
    },
  };
}
