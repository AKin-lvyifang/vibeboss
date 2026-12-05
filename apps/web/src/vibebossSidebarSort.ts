import { toSortableTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { SidebarThreadSummary } from "./types";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

const LIVE_STATUSES = new Set(["preparing", "working", "waiting", "approval", "input"]);

// Agent notices and wake-ups also land in latestUserMessageAt; only what the user wrote counts,
// falling back to it on older servers that omit latestUserAuthoredMessageAt.
function activityMs(thread: SidebarThreadSummary): number {
  const userAt =
    thread.latestUserAuthoredMessageAt !== undefined
      ? thread.latestUserAuthoredMessageAt
      : thread.latestUserMessageAt;
  const candidates = [
    userAt,
    thread.latestRun?.requestedAt,
    thread.latestRun?.startedAt,
    thread.latestRun?.completedAt,
  ].map((value) => toSortableTimestamp(value ?? undefined) ?? Number.NEGATIVE_INFINITY);
  const latest = Math.max(...candidates);
  return Number.isFinite(latest) ? latest : (toSortableTimestamp(thread.createdAt) ?? 0);
}

/** Boring sidebar folders: live and needs-you threads first, then newest activity. */
export function sortFolderThreadsByLiveActivity<T extends SidebarThreadSummary>(
  threads: readonly T[],
): T[] {
  const keys = new Map(
    threads.map((thread) => [
      thread,
      {
        live: LIVE_STATUSES.has(resolveThreadListStatus(thread)) ? 1 : 0,
        at: activityMs(thread),
      },
    ]),
  );
  return [...threads].sort((left, right) => {
    const l = keys.get(left)!;
    const r = keys.get(right)!;
    return (
      r.live - l.live ||
      r.at - l.at ||
      left.id.localeCompare(right.id) ||
      left.environmentId.localeCompare(right.environmentId)
    );
  });
}
