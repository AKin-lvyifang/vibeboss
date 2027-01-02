import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { threadSearchRecency } from "@t3tools/client-runtime/state/thread-search";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { threadRecentUse } from "@t3tools/shared/paletteSearch";

import { RECENT_THREAD_LIMIT } from "../recentThreads/recentThreadVisits.logic";

/** Visible shells already exclude hidden tags and never contain client drafts. */
export function draftRecentThreads(
  threads: readonly EnvironmentThreadShell[],
  members: readonly ScopedProjectRef[],
) {
  const listed = filterVisibleThreadListThreads(threads, {
    scopedProjectKeys: new Set(members.map(scopedProjectKey)),
  });
  return listed
    .filter((thread) => thread.delegatedFrom == null && thread.handoff?.state !== "departed")
    .map((thread) => ({ thread, recentUse: threadRecentUse(threadSearchRecency(thread)) }))
    .sort((a, b) => b.recentUse - a.recentUse)
    .slice(0, RECENT_THREAD_LIMIT)
    .map(({ thread }) => thread);
}
