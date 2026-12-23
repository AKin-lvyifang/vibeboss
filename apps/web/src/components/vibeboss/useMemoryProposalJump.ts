import type { LegendListRef } from "@legendapp/list/react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useRef, type RefObject } from "react";
import { useMemoryProposalStore } from "../../vibebossMemoryProposalStore";
import type { MessagesTimelineHistoryControls } from "../chat/MessagesTimeline";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import type { TimelineViewport } from "../chat/timelineViewport";
import { measuredEndOffset, settleListScroll } from "../chat/useTimelinePositionRestore";

export function useMemoryProposalJump({
  thread,
  ready,
  rows,
  listRef,
  viewport,
  history,
}: {
  thread: ScopedThreadRef | null;
  ready: boolean;
  rows: ReadonlyArray<MessagesTimelineRow>;
  listRef: RefObject<LegendListRef | null>;
  viewport: TimelineViewport | null;
  history: MessagesTimelineHistoryControls | undefined;
}) {
  const jump = useMemoryProposalStore(({ jump }) =>
    jump && jump.environmentId === thread?.environmentId && jump.threadId === thread.threadId
      ? jump
      : null,
  );
  const index = jump
    ? rows.findIndex(
        (row) =>
          row.kind === "event" &&
          row.id === jump.proposalId &&
          row.projectedItem.item.type === "memory_proposal",
      )
    : -1;
  const lastPage = useRef<{ jump: typeof jump; cursor: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- request the page around a proposal absent from the loaded timeline
  useEffect(() => {
    if (!jump || !ready || index >= 0 || !history || history.loading) return;
    const cursor = `${rows[0]?.id}:${rows.length}:${history.gaps?.at(-1)?.seamItemId}`;
    if (lastPage.current?.jump === jump && lastPage.current.cursor === cursor) return;
    lastPage.current = { jump, cursor };
    history.onLoadEarlier(jump.proposalId);
  }, [jump, ready, index, rows, history]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- position the virtual list once its pinned card is measured
  useEffect(() => {
    const list = listRef.current;
    if (!jump || !ready || !list || !viewport || index < 0) return;
    viewport.navigate({ releasesFollow: true });
    const release = viewport.holdProgrammaticScroll();
    const finish = () => {
      if (useMemoryProposalStore.getState().jump === jump)
        useMemoryProposalStore.setState({ jump: null });
    };
    const unsubscribe = viewport.subscribe(finish);
    let cancelled = false;
    const card = () =>
      viewport.scrollNode.querySelector<HTMLElement>(
        `[data-memory-proposal="${CSS.escape(jump.proposalId)}"]`,
      );
    void list.scrollToIndex({ index, animated: false, viewOffset: 48 }).then(async () => {
      await settleListScroll(
        list,
        (element) => {
          const target = card();
          if (!target) return undefined;
          const top = target.getBoundingClientRect().top - element.getBoundingClientRect().top;
          return Math.max(0, Math.min(measuredEndOffset(element), element.scrollTop + top - 48));
        },
        () => cancelled,
      );
      if (cancelled || useMemoryProposalStore.getState().jump !== jump) return;
      card()?.animate(
        [
          { outline: "2px solid var(--primary)", outlineOffset: "-2px", offset: 0 },
          { outline: "2px solid var(--primary)", outlineOffset: "-2px", offset: 0.75 },
          { outline: "2px solid transparent", outlineOffset: "-2px" },
        ],
        2500,
      );
      finish();
    });
    return () => {
      cancelled = true;
      unsubscribe();
      release();
    };
  }, [index, jump, ready, listRef, viewport]);
  return index >= 0 ? jump?.proposalId : undefined;
}
