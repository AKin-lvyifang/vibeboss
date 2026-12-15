import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

/** Statuses that hold an agent up or show it at work; memory waiting on the user comes after. */
const AHEAD: ReadonlySet<ThreadListStatus> = new Set([
  "preparing",
  "working",
  "waiting",
  "approval",
  "input",
  "request",
  "action",
]);

/** VibeBoss: whether a sidebar row shows that memory waits for the user to confirm. */
export function showsMemoryToConfirm(
  status: ThreadListStatus,
  pendingMemoryItemCount: number | undefined,
): boolean {
  return (pendingMemoryItemCount ?? 0) > 0 && !AHEAD.has(status);
}
