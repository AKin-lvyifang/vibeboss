import type { LegendListRef } from "@legendapp/list/react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useMemoryProposalStore } from "../../vibebossMemoryProposalStore";
import type { MessagesTimelineHistoryControls } from "../chat/MessagesTimeline";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import type { TimelineViewport } from "../chat/timelineViewport";
import { measuredEndOffset, settleListScroll } from "../chat/useTimelinePositionRestore";

type Jump = NonNullable<ReturnType<typeof useMemoryProposalStore.getState>["jump"]>;
type PageRequest = ReturnType<MessagesTimelineHistoryControls["onLoadEarlier"]>;

function finish(jump: Jump) {
  if (useMemoryProposalStore.getState().jump === jump)
    useMemoryProposalStore.setState({ jump: null });
}

function pageKey(
  history: MessagesTimelineHistoryControls,
  rows: ReadonlyArray<MessagesTimelineRow>,
) {
  return (
    history.jumpCursor?.() ??
    JSON.stringify([
      history.gaps?.at(-1)?.seamItemId ?? rows[0]?.id,
      ...rows.flatMap((row) =>
        row.kind === "turn-fold" || row.kind === "attempt-fold"
          ? (row.deferredWorkItemIds ?? [])
          : [],
      ),
    ])
  );
}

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
  const active = useRef<Jump | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retire a request when its timeline goes away, except during React's immediate effect replay
  useEffect(() => {
    if (!jump) return;
    active.current = jump;
    return () => {
      active.current = null;
      queueMicrotask(() => {
        if (active.current !== jump) finish(jump);
      });
    };
  }, [jump]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manual navigation also cancels a jump while awaiting history
  useEffect(() => {
    if (!jump || !viewport || (index >= 0 && ready)) return;
    return viewport.subscribe((event) => {
      if (event.source !== "command" || ready) finish(jump);
    });
  }, [jump, viewport, index, ready]);

  const paging = useRef<{
    jump: Jump;
    seen: Set<string>;
    loading: boolean;
    request: PageRequest;
  } | null>(null);
  const [completed, setCompleted] = useState<PageRequest>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advance the targeted history read only as pages or deferred turns are consumed
  useEffect(() => {
    if (!jump || !ready || index >= 0) return;
    if (!history) return finish(jump);
    if (paging.current?.jump !== jump)
      paging.current = { jump, seen: new Set(), loading: false, request: undefined };
    const attempt = paging.current;
    if (history.loading) {
      attempt.loading = true;
      return;
    }
    if (attempt.seen.size && history.error) return finish(jump);
    // Expanding the last fold can publish a new cursor before the page request
    // finishes. Only its result can tell us whether to continue or stop.
    if (attempt.request && attempt.request !== completed) return;
    const cursor = pageKey(history, rows);
    if (attempt.seen.has(cursor)) {
      if (attempt.loading || attempt.request) finish(jump);
      return;
    }
    attempt.seen.add(cursor);
    attempt.loading = false;
    const request = history.onLoadEarlier(jump.proposalId, undefined, true);
    attempt.request = request;
    if (request)
      void request.then(
        (result) => {
          if (result === "noop" || result === "error") finish(jump);
          else if (useMemoryProposalStore.getState().jump === jump) setCompleted(request);
        },
        () => finish(jump),
      );
  }, [jump, ready, index, rows, history, completed]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- position the virtual list once its pinned card is measured
  useEffect(() => {
    const list = listRef.current;
    if (!jump || !ready || !list || !viewport || index < 0) return;
    viewport.navigate({ releasesFollow: true });
    const release = viewport.holdProgrammaticScroll();
    let cancelled = false;
    const stop = () => {
      if (!cancelled) finish(jump);
    };
    const unsubscribe = viewport.subscribe(stop);
    const inactive = () => cancelled || useMemoryProposalStore.getState().jump !== jump;
    const card = () =>
      viewport.scrollNode.querySelector<HTMLElement>(
        `[data-memory-proposal="${CSS.escape(jump.proposalId)}"]`,
      );
    const position = async () => {
      await list.scrollToIndex({ index, animated: false, viewOffset: 48 });
      await settleListScroll(
        {
          getScrollableNode: () => list.getScrollableNode(),
          scrollToOffset: async (options) => {
            try {
              await list.scrollToOffset(options);
            } catch {
              stop();
            }
          },
        },
        (element) => {
          const target = card();
          if (!target) return undefined;
          const top = target.getBoundingClientRect().top - element.getBoundingClientRect().top;
          return Math.max(0, Math.min(measuredEndOffset(element), element.scrollTop + top - 48));
        },
        inactive,
      );
      if (inactive()) return;
      card()?.animate(
        [
          { outline: "2px solid var(--primary)", outlineOffset: "-2px", offset: 0 },
          { outline: "2px solid var(--primary)", outlineOffset: "-2px", offset: 0.75 },
          { outline: "2px solid transparent", outlineOffset: "-2px" },
        ],
        2500,
      );
    };
    void position().then(stop, stop);
    return () => {
      cancelled = true;
      unsubscribe();
      release();
    };
  }, [index, jump, ready, listRef, viewport]);
  return index >= 0 ? jump?.proposalId : undefined;
}
