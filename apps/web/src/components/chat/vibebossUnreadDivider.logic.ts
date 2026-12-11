import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { RunAttemptId, RunId } from "@t3tools/contracts";

import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

/**
 * VibeBoss: what a thread looked like when it was opened. The visit watermark
 * moves to "now" right after the open, so the divider works from this copy.
 */
export interface UnreadDividerSnapshot {
  readonly threadKey: string;
  /** The watermark at the open; null when the thread opened without its unread dot. */
  readonly since: string | null;
  /** The unseen run's completion; a user message after it means the user sent one. */
  readonly sentAfter: string | null;
}

export function resolveUnreadDividerSnapshot(
  threadKey: string,
  shell: Pick<EnvironmentThreadShell, "latestRun" | "runtime">,
  lastVisitedAt: string | undefined,
): UnreadDividerSnapshot {
  const completedAt = shell.latestRun?.completedAt ?? null;
  const unread =
    completedAt !== null &&
    lastVisitedAt !== undefined &&
    hasUnseenCompletion({ latestRun: shell.latestRun, lastVisitedAt }) &&
    // Mark unread rewinds the watermark to 1 ms before the completion, which names no place.
    Date.parse(lastVisitedAt) !== Date.parse(completedAt) - 1 &&
    !threadRuntimeIsActive(shell.runtime);
  return {
    threadKey,
    since: unread ? lastVisitedAt : null,
    sentAfter: unread ? completedAt : null,
  };
}

function isAfter(value: string | undefined, sinceMs: number): boolean {
  if (value === undefined) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > sinceMs;
}

/** New content: created after the watermark, or a reply still being written when the user left. */
function entryIsUnseen(entry: TimelineEntry, sinceMs: number): boolean {
  if (isAfter(entry.createdAt, sinceMs)) return true;
  return (
    entry.kind === "message" &&
    entry.message.role === "assistant" &&
    isAfter(entry.message.updatedAt, sinceMs)
  );
}

function entryIsTypedByUser(entry: TimelineEntry): boolean {
  if (entry.kind !== "message" || entry.message.role !== "user") return false;
  const { message } = entry;
  return (
    (message.createdBy === undefined || message.createdBy === "user") &&
    (message.creationSource === undefined ||
      message.creationSource === "web" ||
      message.creationSource === "mobile") &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined
  );
}

/** Where the divider goes. */
export interface UnreadDividerTarget {
  readonly entryId: string;
  /** The turn fold that hides the entry while collapsed. */
  readonly foldRunId: RunId | null;
  /** The superseded attempt fold that hides the entry while collapsed. */
  readonly attemptId: RunAttemptId | null;
  /** The watermark, moved up to the last message the user typed. */
  readonly sinceMs: number;
}

/**
 * `shownEntries` are the entries rows are built from, after tool-call
 * visibility. Only entries from before `until`, the unseen run's completion,
 * count: anything later arrived while the user was watching.
 */
export function findUnreadDividerTarget(input: {
  readonly shownEntries: ReadonlyArray<TimelineEntry>;
  readonly since: string;
  readonly until: string;
  readonly foldRunIdByEntryId: (entryId: string) => RunId | null;
}): UnreadDividerTarget | null {
  let sinceMs = Date.parse(input.since);
  const untilMs = Date.parse(input.until);
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs)) return null;
  const candidates = input.shownEntries.filter((entry) => !isAfter(entry.createdAt, untilMs));
  // The watermark lags while a run streams; a message the user typed proves they saw everything before it.
  for (const candidate of candidates) {
    if (!entryIsTypedByUser(candidate)) continue;
    const typedAtMs = Date.parse(candidate.createdAt);
    if (Number.isFinite(typedAtMs) && typedAtMs > sinceMs) sinceMs = typedAtMs;
  }
  const entry = candidates.find((candidate) => entryIsUnseen(candidate, sinceMs));
  if (entry === undefined) return null;
  return {
    entryId: entry.id,
    foldRunId: input.foldRunIdByEntryId(entry.id),
    attemptId: entry.attempt?.status === "superseded" ? entry.attempt.id : null,
    sinceMs,
  };
}

/** The entry a top-level row starts at; rows that only follow another row have none. */
function rowAnchorEntryId(row: MessagesTimelineRow): string | null {
  switch (row.kind) {
    case "work-live":
      return row.id.slice("work-live:".length);
    case "work-toggle":
      return row.id.slice("work-toggle:".length);
    case "work":
      return row.isExpandedToolGroup ? null : row.id;
    case "message":
    case "event":
    case "context-compaction":
    case "proposed-plan":
    case "html-render":
    case "sent-message":
    case "vibeboss-rules":
    case "mcp-app":
      return row.id;
    default:
      return null;
  }
}

function isFoldRow(
  row: MessagesTimelineRow | undefined,
): row is Extract<MessagesTimelineRow, { kind: "turn-fold" | "attempt-fold" }> {
  return row?.kind === "turn-fold" || row?.kind === "attempt-fold";
}

/**
 * The top-level row the divider sits above. A target hidden in a collapsed
 * fold or tool group puts the divider above that block; a fold header that
 * itself starts after the watermark is new too, so the divider goes above it.
 */
export function resolveUnreadDividerRowId(input: {
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly target: UnreadDividerTarget;
}): string | null {
  const { rows, target } = input;
  let index = -1;
  const foldRowId =
    target.foldRunId !== null
      ? `turn-fold:${target.foldRunId}`
      : target.attemptId !== null
        ? `attempt-fold:${target.attemptId}`
        : null;
  if (foldRowId !== null) {
    const foldIndex = rows.findIndex((row) => row.id === foldRowId);
    const fold = rows[foldIndex];
    if (isFoldRow(fold) && !fold.expanded) index = foldIndex;
  }
  if (index === -1) {
    const entryIndexById = new Map(input.timelineEntries.map((entry, at) => [entry.id, at]));
    const targetEntryIndex = entryIndexById.get(target.entryId);
    if (targetEntryIndex === undefined) return null;
    // Rows follow entry order, so the last row starting at or before the target holds it.
    for (const [rowIndex, row] of rows.entries()) {
      const anchor = rowAnchorEntryId(row);
      const anchorIndex = anchor === null ? undefined : entryIndexById.get(anchor);
      if (anchorIndex === undefined) continue;
      if (anchorIndex > targetEntryIndex) break;
      index = rowIndex;
    }
  }
  if (index === -1) return null;
  while (index > 0) {
    const previous = rows[index - 1];
    if (!isFoldRow(previous) || !isAfter(previous.createdAt, target.sinceMs)) break;
    index -= 1;
  }
  return rows[index]?.id ?? null;
}

/** The user sent a message after opening; scans back from the newest entry. */
export function unreadDividerDismissedBySend(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  sentAfter: string,
): boolean {
  const sentAfterMs = Date.parse(sentAfter);
  if (!Number.isFinite(sentAfterMs)) return false;
  for (let index = timelineEntries.length - 1; index >= 0; index -= 1) {
    const entry = timelineEntries[index]!;
    const createdAtMs = Date.parse(entry.createdAt);
    if (createdAtMs <= sentAfterMs) return false;
    if (entry.kind === "message" && entry.message.role === "user") return true;
  }
  return false;
}
