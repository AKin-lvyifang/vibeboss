import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
import { useThreadTimeRange } from "../../vibebossSplitView";
import {
  arrangeSplitThreads,
  classifySplitThread,
  cutOlderThreads,
  splitRangeCutoffMs,
  splitThreadActivity,
  splitThreadKey,
  type ArrangedSplitThreads,
  type SplitCategory,
  type SplitThreadTab,
} from "./vibebossSplitThreads.logic";

const NO_HOLDS: ReadonlyMap<string, SplitCategory> = new Map();

interface ThreadClassesInput {
  /** The split view is open. Otherwise the single column lists the threads. */
  readonly split: boolean;
  readonly tab: SplitThreadTab;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  /** Physical project key to logical project key in the split view. */
  readonly projectKeys: ReadonlyMap<string, string>;
  readonly scopeKey: string | null;
  readonly routeThreadKey: string | null;
}

interface ArrangeThreadsInput {
  readonly classes: ReturnType<typeof useVibeBossThreadClasses>;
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

function splitOverview(
  threads: readonly EnvironmentThreadShell[],
  delegatedUnderParent: ReadonlySet<string>,
  projectKeys: ReadonlyMap<string, string>,
  nowIso: string,
  localVisits: Readonly<Record<string, string>>,
) {
  const allThreads = filterVisibleThreadListThreads(threads, { delegatedUnderParent });
  const categoryByKey = new Map<string, SplitCategory | null>();
  const countsByProject = new Map<string, Record<SplitCategory, number>>();
  const folderCounts = new Map<string, number>();
  const waiting: Array<{ entry: AttentionThread; at: string }> = [];
  for (const thread of allThreads) {
    if (thread.settledOverride === "settled" || effectiveSnoozed(thread, { now: nowIso })) continue;
    const key = splitThreadKey(thread);
    const category = liveCategory(thread, localVisits[key]);
    categoryByKey.set(key, category);
    const ref = `${thread.environmentId}:${thread.projectId}`;
    folderCounts.set(ref, (folderCounts.get(ref) ?? 0) + 1);
    if (category === null) continue;
    const projectKey = projectKeys.get(ref);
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
  return { categoryByKey, countsByProject, folderCounts, queue };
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
 * VibeBoss: what each thread asks of the user, counted per project, with the time filter of the
 * open layout. In the split view it also publishes the waiting threads for the jump.
 */
export function useVibeBossThreadClasses(input: ThreadClassesInput) {
  const { split, tab } = input;
  const { range, setRange } = useThreadTimeRange(split);
  const view = `${split}\n${input.scopeKey ?? "*"}\n${range}`;
  const [expandedView, setExpandedView] = useState<string | null>(null);
  const olderExpanded = expandedView === view;
  if (expandedView !== null && !olderExpanded) setExpandedView(null);

  const nowMinute = useNowMinute();
  const localVisits = useUiStateStore((store) => store.threadLastVisitedAtById);

  const nowIso = `${nowMinute}:00.000Z`;
  const { categoryByKey, countsByProject, folderCounts, queue } = splitOverview(
    input.threads,
    input.delegatedUnderParent,
    input.projectKeys,
    nowIso,
    localVisits,
  );
  const categoryOf = (key: string) => categoryByKey.get(key) ?? null;

  // An opened unread or attention row keeps its place until the user changes the view.
  const epoch = `${view}\n${tab}`;
  const [holds, setHolds] = useState<{
    epoch: string;
    map: ReadonlyMap<string, SplitCategory>;
  } | null>(null);
  const heldMap = holds?.epoch === epoch ? holds.map : NO_HOLDS;
  const routeCategory = input.routeThreadKey === null ? null : categoryOf(input.routeThreadKey);
  if (
    input.routeThreadKey !== null &&
    (routeCategory === "attention" || routeCategory === "unread") &&
    heldMap.get(input.routeThreadKey) !== routeCategory
  ) {
    setHolds({ epoch, map: new Map(heldMap).set(input.routeThreadKey, routeCategory) });
  } else if (holds !== null && holds.epoch !== epoch) {
    setHolds(null);
  }
  const placeOf = (key: string): SplitCategory | null => {
    const live = categoryOf(key);
    if (live === "attention" || live === "unread") return live;
    return heldMap.get(key) ?? live;
  };

  const cutoffMs = olderExpanded ? null : splitRangeCutoffMs(range, Date.parse(nowIso));

  const router = useRouter();
  const openThread = (ref: ScopedThreadRef) =>
    void router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the waiting threads to the chat header, which lives outside the sidebar
  useEffect(() => {
    publishAttentionQueue(split, queue);
  }, [split, queue]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets the chat header navigate through the sidebar's router
  useEffect(() => registerAttentionNavigator(openThread), [openThread]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the published queue when the sidebar unmounts
  useEffect(() => () => publishAttentionQueue(false, []), []);

  return {
    split,
    tab,
    range,
    setRange,
    olderExpanded,
    toggleOlder: () => setExpandedView(olderExpanded ? null : view),
    cutoffMs,
    placeOf,
    categoryByKey,
    localVisits,
    countsByProject,
    folderCounts,
    /** Null in the split view, whose arranged list applies the time filter itself. */
    cutOlder: split
      ? null
      : (threads: readonly EnvironmentThreadShell[]) =>
          cutOlderThreads(threads, { cutoffMs, routeThreadKey: input.routeThreadKey, placeOf }),
  };
}

/** Sorts and filters the listed threads by class, and counts them for the tabs. */
export function arrangeListedThreads(input: ArrangeThreadsInput): ArrangedSplitThreads {
  const { categoryByKey, localVisits, placeOf, cutoffMs } = input.classes;
  // A row moved ahead of the server can be listed before the overview counts it.
  const extraCategories = extraSplitCategories(
    categoryByKey,
    [input.pinned, input.active, input.working],
    localVisits,
  );
  return arrangeSplitThreads({
    tab: input.classes.tab,
    // The single column's lists arrive cut.
    cutoffMs: input.classes.split ? cutoffMs : null,
    routeThreadKey: input.routeThreadKey,
    pinned: input.pinned,
    active: input.active,
    working: input.working,
    visibleWorking: input.visibleWorking,
    placeOf: (key) => placeOf(key) ?? extraCategories.get(key) ?? null,
    categoryOf: (key) => categoryByKey.get(key) ?? extraCategories.get(key) ?? null,
  });
}
