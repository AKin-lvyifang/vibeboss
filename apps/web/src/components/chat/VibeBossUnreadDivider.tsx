import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { LegendListRef } from "@legendapp/list/react";
import { useGT } from "gt-react";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  timelineRowEntries,
  timelineTurnFoldRunIdsByEntryId,
  type MessagesTimelineRow,
  type MessagesTimelineRowsInput,
} from "./MessagesTimeline.logic";
import { TimelineSystemDivider } from "./TimelineSystemDivider";
import type { TimelineViewport } from "./timelineViewport";
import { measuredEndOffset, settleListScroll } from "./useTimelinePositionRestore";
import {
  findUnreadDividerTarget,
  resolveUnreadDividerRowId,
  resolveUnreadDividerSnapshot,
  unreadDividerDismissedBySend,
  type UnreadDividerSnapshot,
} from "./vibebossUnreadDivider.logic";

/**
 * Takes the open's snapshot on the first render that has the thread's shell,
 * before the visit tracker moves the watermark. Reads the same watermark as
 * the sidebar's unread dot.
 */
export function useVibeBossUnreadSnapshot(
  threadKey: string,
  shell: Pick<EnvironmentThreadShell, "latestRun" | "runtime" | "lastVisitedAt"> | null,
): UnreadDividerSnapshot | null {
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const [snapshot, setSnapshot] = useState<UnreadDividerSnapshot | null>(null);
  if (snapshot?.threadKey === threadKey) return snapshot;
  if (shell === null) return null;
  const next = resolveUnreadDividerSnapshot(
    threadKey,
    shell,
    resolveThreadLastVisitedAt(shell.lastVisitedAt, localLastVisitedAt),
  );
  setSnapshot(next);
  return next;
}

type UnreadDividerRowsInput = Pick<
  MessagesTimelineRowsInput,
  | "timelineEntries"
  | "latestRun"
  | "isWorking"
  | "runlessWorkActive"
  | "runningRunId"
  | "toolCallVisibility"
  | "revealedMessageId"
  | "pendingApprovalRequestIds"
>;

interface UnreadDividerVisit {
  readonly snapshot: UnreadDividerSnapshot;
  readonly dismissed: boolean;
}

/**
 * The row the "New" divider sits above for this visit, or null. Recomputed as
 * the thread's rows load and folds open; only content from before the open
 * counts, so replies that arrive while the user watches never get a divider.
 */
export function useVibeBossUnreadDivider(input: {
  readonly snapshot: UnreadDividerSnapshot | null | undefined;
  readonly listIdentityKey: string;
  readonly rowsInput: UnreadDividerRowsInput;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  /** Another positioning owns the scroll, or the rows are still a cached copy. */
  readonly positioningBusy: boolean;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly viewportRef: RefObject<TimelineViewport | null>;
  readonly contentInsetEnd: number;
}): string | null {
  const { snapshot, rowsInput, rows } = input;
  const active =
    snapshot != null &&
    snapshot.since !== null &&
    snapshot.sentAfter !== null &&
    snapshot.threadKey === input.listIdentityKey;
  const [visit, setVisit] = useState<UnreadDividerVisit | null>(null);
  let current = active && visit?.snapshot === snapshot ? visit : null;
  if (active && current === null) {
    current = { snapshot, dismissed: false };
    setVisit(current);
  }
  if (
    current !== null &&
    !current.dismissed &&
    unreadDividerDismissedBySend(rowsInput.timelineEntries, current.snapshot.sentAfter!)
  ) {
    current = { ...current, dismissed: true };
    setVisit(current);
  }
  const target =
    current === null || current.dismissed || rows.length === 0
      ? null
      : findUnreadDividerTarget({
          shownEntries: timelineRowEntries(rowsInput),
          since: current.snapshot.since!,
          until: current.snapshot.sentAfter!,
          foldRunIdByEntryId: (entryId) =>
            timelineTurnFoldRunIdsByEntryId(rowsInput).get(entryId) ?? null,
        });
  const rowId =
    target === null
      ? null
      : resolveUnreadDividerRowId({ rows, timelineEntries: rowsInput.timelineEntries, target });

  const visitKey = current === null ? null : current.snapshot;
  const { listRef, viewportRef, contentInsetEnd, positioningBusy } = input;
  const rowIdRef = useRef<string | null>(null);
  const positionedVisitRef = useRef<UnreadDividerSnapshot | null>(null);
  const cancelPositioningRef = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls LegendList to the divider once per visit, after the list's own open positioning lands
  useLayoutEffect(() => {
    rowIdRef.current = rowId;
    if (visitKey === null || rowId === null || positioningBusy) return;
    if (positionedVisitRef.current === visitKey) return;
    const list = listRef.current;
    const viewport = viewportRef.current;
    if (!list || !viewport) return;
    positionedVisitRef.current = visitKey;
    cancelPositioningRef.current?.();
    cancelPositioningRef.current = positionAtUnreadDivider({
      list,
      viewport,
      readRowId: () => rowIdRef.current,
      contentInsetEnd,
    });
  }, [contentInsetEnd, listRef, positioningBusy, rowId, viewportRef, visitKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops a divider scroll still settling when the timeline unmounts
  useLayoutEffect(() => () => cancelPositioningRef.current?.(), []);

  return rowId;
}

const WATCH_MS = 800;

/**
 * Leaves the view alone when the divider already shows, as when the new
 * content fits on screen. Otherwise lets go of live follow and puts the
 * divider a quarter of the way down, with older content above it.
 */
function positionAtUnreadDivider({
  list,
  viewport,
  readRowId,
  contentInsetEnd,
}: {
  readonly list: LegendListRef;
  readonly viewport: TimelineViewport;
  /** Rows can still change while the thread finishes loading, moving the divider. */
  readonly readRowId: () => string | null;
  readonly contentInsetEnd: number;
}): () => void {
  let cancelled = false;
  let releaseHold: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;
  const stop = () => {
    cancelled = true;
    releaseHold?.();
    unsubscribe?.();
  };
  let frame = 0;
  // Replies keep laying out (code, images) after the open, and following the end pushes
  // the divider up as they grow, so watch briefly before deciding it fits.
  const deadline = performance.now() + WATCH_MS;
  const next = () => {
    frame = requestAnimationFrame(check);
  };
  const check = () => {
    if (cancelled) return;
    const rowId = readRowId();
    if (rowId === null) return stop();
    const state = list.getState();
    const index = state.indexByKey(rowId);
    const watching = performance.now() < deadline;
    if (index === undefined) return watching ? next() : stop();
    const element: HTMLElement | undefined = state.elementAtIndex(index);
    const scrollNode = viewport.scrollNode;
    const bounds = scrollNode.getBoundingClientRect();
    const top = element?.getBoundingClientRect().top;
    if (top !== undefined && top >= bounds.top && top < bounds.bottom - contentInsetEnd) {
      return watching ? next() : stop();
    }
    // Our own navigation would cancel us; listen again once it is sent.
    unsubscribe?.();
    viewport.navigate({ releasesFollow: true });
    releaseHold = viewport.holdProgrammaticScroll();
    unsubscribe = viewport.subscribe(stop);
    const offset = Math.round(scrollNode.clientHeight / 4);
    void list
      .scrollToIndex({ index, animated: false, viewPosition: 0, viewOffset: offset })
      .then(() =>
        settleListScroll(
          list,
          (node) => {
            const currentRowId = readRowId();
            const rowIndex =
              currentRowId === null ? undefined : list.getState().indexByKey(currentRowId);
            const row =
              rowIndex === undefined ? undefined : list.getState().elementAtIndex(rowIndex);
            if (!row) return undefined;
            return Math.max(
              0,
              Math.min(
                node.scrollTop +
                  row.getBoundingClientRect().top -
                  node.getBoundingClientRect().top -
                  offset,
                measuredEndOffset(node),
              ),
            );
          },
          () => cancelled,
        ),
      )
      .then(() => {
        if (!cancelled) stop();
      });
  };
  unsubscribe = viewport.subscribe(stop);
  next();
  return () => {
    cancelAnimationFrame(frame);
    stop();
  };
}

export function VibeBossUnreadDividerRow() {
  const gt = useGT();
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane">
        <TimelineSystemDivider
          tone="unread"
          label={gt({ context: "divider above messages the user has not read yet" })`New`}
        />
      </div>
    </div>
  );
}
