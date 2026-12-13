import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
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
import { useSplitTimeRange } from "../../vibebossSplitView";
import {
  arrangeSplitThreads,
  classifySplitThread,
  splitRangeCutoffMs,
  splitThreadActivity,
  splitThreadKey,
  NO_SPLIT_COUNTS,
  type ArrangedSplitThreads,
  type SplitCategory,
  type SplitThreadTab,
} from "./vibebossSplitThreads.logic";

const NO_HOLDS: ReadonlyMap<string, SplitCategory> = new Map();

interface SplitThreadsInput {
  readonly enabled: boolean;
  readonly tab: SplitThreadTab;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  /** Physical project key to logical project key in the split view. */
  readonly projectKeys: ReadonlyMap<string, string>;
  readonly scopeKey: string | null;
  readonly routeThreadKey: string | null;
  readonly pinned: readonly EnvironmentThreadShell[];
  readonly active: readonly EnvironmentThreadShell[];
  readonly working: readonly EnvironmentThreadShell[];
  readonly visibleWorking: readonly EnvironmentThreadShell[];
}

function liveCategory(
  thread: EnvironmentThreadShell,
  visitedAt: string | undefined,
): SplitCategory | null {
  return classifySplitThread(
    thread.lastVisitedAt !== undefined || visitedAt === undefined
      ? thread
      : { ...thread, lastVisitedAt: visitedAt },
  ).category;
}

const EMPTY_OVERVIEW = {
  categoryByKey: new Map<string, SplitCategory | null>(),
  countsByProject: new Map<string, Record<SplitCategory, number>>(),
  totalCounts: NO_SPLIT_COUNTS,
  queue: [] as AttentionThread[],
};

function splitOverview(
  enabled: boolean,
  threads: readonly EnvironmentThreadShell[],
  delegatedUnderParent: ReadonlySet<string>,
  projectKeys: ReadonlyMap<string, string>,
  nowIso: string,
  localVisits: Readonly<Record<string, string>>,
) {
  if (!enabled) return EMPTY_OVERVIEW;
  const allThreads = filterVisibleThreadListThreads(threads, { delegatedUnderParent });
  const categoryByKey = new Map<string, SplitCategory | null>();
  const totalCounts = { attention: 0, unread: 0, running: 0 };
  const countsByProject = new Map<string, Record<SplitCategory, number>>();
  const waiting: Array<{ entry: AttentionThread; at: string }> = [];
  for (const thread of allThreads) {
    if (thread.settledOverride === "settled" || effectiveSnoozed(thread, { now: nowIso })) continue;
    const key = splitThreadKey(thread);
    const category = liveCategory(thread, localVisits[key]);
    categoryByKey.set(key, category);
    if (category === null) continue;
    totalCounts[category] += 1;
    const projectKey = projectKeys.get(`${thread.environmentId}:${thread.projectId}`);
    if (projectKey !== undefined) {
      let counts = countsByProject.get(projectKey);
      if (counts === undefined) {
        counts = { attention: 0, unread: 0, running: 0 };
        countsByProject.set(projectKey, counts);
      }
      counts[category] += 1;
    }
    if (category === "attention") {
      waiting.push({
        entry: { key, ref: scopeThreadRef(thread.environmentId, thread.id), title: thread.title },
        at: splitThreadActivity(thread).timestamp ?? "",
      });
    }
  }
  const queue = waiting.sort((a, b) => a.at.localeCompare(b.at)).map(({ entry }) => entry);
  return { categoryByKey, countsByProject, totalCounts, queue };
}

function extraSplitCategories(
  overview: ReadonlyMap<string, SplitCategory | null>,
  lists: ReadonlyArray<readonly EnvironmentThreadShell[]>,
  localVisits: Readonly<Record<string, string>>,
) {
  const categories = new Map<string, SplitCategory | null>();
  for (const threads of lists) {
    for (const thread of threads) {
      const key = splitThreadKey(thread);
      if (!overview.has(key) && !categories.has(key)) {
        categories.set(key, liveCategory(thread, localVisits[key]));
      }
    }
  }
  return categories;
}

/**
 * VibeBoss split view: sorts and filters the second column by what each thread asks of the
 * user, counts the same classes per project, and publishes the waiting threads for the jump.
 */
export function useVibeBossSplitThreads(input: SplitThreadsInput) {
  const [range, setRange] = useSplitTimeRange();
  const nowMinute = useNowMinute();
  const localVisits = useUiStateStore((store) => store.threadLastVisitedAtById);
  const { enabled, tab } = input;

  const nowIso = `${nowMinute}:00.000Z`;
  const { categoryByKey, countsByProject, totalCounts, queue } = splitOverview(
    enabled,
    input.threads,
    input.delegatedUnderParent,
    input.projectKeys,
    nowIso,
    localVisits,
  );
  const extraCategories = enabled
    ? extraSplitCategories(categoryByKey, [input.pinned, input.active, input.working], localVisits)
    : null;
  const categoryOf = (key: string) => categoryByKey.get(key) ?? extraCategories?.get(key) ?? null;

  // An opened unread or attention row keeps its place until the user changes the view.
  const epoch = `${input.scopeKey ?? "*"}\n${tab}\n${range}`;
  const [holds, setHolds] = useState<{
    epoch: string;
    map: ReadonlyMap<string, SplitCategory>;
  } | null>(null);
  const heldMap = holds?.epoch === epoch ? holds.map : NO_HOLDS;
  const routeCategory = input.routeThreadKey === null ? null : categoryOf(input.routeThreadKey);
  if (
    enabled &&
    input.routeThreadKey !== null &&
    (routeCategory === "attention" || routeCategory === "unread") &&
    heldMap.get(input.routeThreadKey) !== routeCategory
  ) {
    setHolds({ epoch, map: new Map(heldMap).set(input.routeThreadKey, routeCategory) });
  } else if (holds !== null && (!enabled || holds.epoch !== epoch)) {
    setHolds(null);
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

  const router = useRouter();
  const openThread = (ref: ScopedThreadRef) =>
    void router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the waiting threads to the chat header, which lives outside the sidebar
  useEffect(() => {
    publishAttentionQueue(enabled, queue);
  }, [enabled, queue]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets the chat header navigate through the sidebar's router
  useEffect(() => registerAttentionNavigator(openThread), [openThread]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the published queue when the sidebar unmounts
  useEffect(() => () => publishAttentionQueue(false, []), []);

  return {
    tab: enabled ? tab : "all",
    range,
    setRange,
    arranged,
    countsByProject,
    totalCounts,
  };
}
