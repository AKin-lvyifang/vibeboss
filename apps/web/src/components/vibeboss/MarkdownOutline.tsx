import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type MouseEvent } from "react";

import {
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapMarkCount,
  resolveTimelineMinimapMarkIndex,
  resolveTimelineMinimapTopPercent,
} from "~/components/chat/MessagesTimeline.logic";
import { onMouseButtonsReleased } from "~/components/chat/TimelineMinimap";
import { useClientSettings } from "~/hooks/useSettings";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { wordsHast } from "~/markdown/wordsHast";
import {
  collectPieceHeadings,
  headingPlace,
  mayHaveHeadings,
  OUTLINE_TARGET_OFFSET,
  type OutlineHeading,
  type OutlineView,
  type PieceHeading,
  resolveOutlineView,
} from "./markdownOutline.logic";

const MIN_HEADINGS = 2;
const MARK_SPACING_PX = 8;
// The wide layout's lines start at 32px, and their hit area must end before the text does.
const WIDE_GUTTER_PX = 64;
const WIDE_LEFT_PX = 32;
const WIDE_HIT_WIDTH_PX = 40;
// Long files are parsed in slices this long, so opening one stays responsive.
const SLICE_MS = 8;
// Rows mounted by a jump are measured over the next frames, which can move the target. A fold it
// opens grows for longer, and until then the end of a file may not scroll far enough.
const SETTLE_FRAMES = 4;
const MAX_SETTLE_FRAMES = 60;

const WIDE_LENGTHS = ["w-6", "w-4", "w-2.5", "w-1.5"];
const NARROW_LENGTHS = ["w-3.5", "w-2.5", "w-1.5", "w-1"];

const FOLD = "[data-markdown-details]";
const FOLD_CONTENT = "[data-markdown-details-content]";

/** The matches in a piece or in a fold's content, without those in the folds inside it. */
function queryOutsideFolds(scope: Element, selector: string): HTMLElement[] {
  const content = scope.matches(FOLD_CONTENT) ? scope : null;
  return [...scope.querySelectorAll<HTMLElement>(selector)].filter(
    (element) => element.closest(FOLD_CONTENT) === content,
  );
}

function openFoldContent(fold: HTMLElement): Element | null {
  return fold.dataset.markdownDetailsOpen === "true" ? fold.querySelector(FOLD_CONTENT) : null;
}

/** A mounted piece's headings by place, without those in closed folds. */
function shownHeadings(row: Element): Map<string, HTMLElement> {
  const shown = new Map<string, HTMLElement>();
  const visit = (scope: Element, folds: readonly number[]) => {
    for (const [nth, heading] of queryOutsideFolds(scope, "h1,h2,h3,h4,h5,h6")
      .filter((element) => !element.classList.contains("sr-only"))
      .entries()) {
      shown.set(headingPlace(folds, nth), heading);
    }
    for (const [index, fold] of queryOutsideFolds(scope, FOLD).entries()) {
      const content = openFoldContent(fold);
      if (content) visit(content, [...folds, index]);
    }
  };
  visit(row, []);
  return shown;
}

/** Opens the closed folds around a heading, outermost first, as each mounts the next. */
async function openFolds(
  row: HTMLElement,
  folds: readonly number[],
  signal: AbortSignal,
): Promise<void> {
  let scope: Element = row;
  for (const index of folds) {
    // The first click swaps the closed fold for a new element, so look it up again each time.
    const findFold = () => queryOutsideFolds(scope, FOLD)[index];
    const readContent = () => {
      const fold = findFold();
      return fold ? openFoldContent(fold) : null;
    };
    const closed = findFold();
    if (closed && closed.dataset.markdownDetailsOpen !== "true") {
      closed.querySelector<HTMLElement>("[data-markdown-details-summary]")?.click();
    }
    for (let frame = 0; frame < SETTLE_FRAMES && !readContent(); frame += 1) {
      await nextFrame(row);
    }
    const content = readContent();
    if (!content || signal.aborted) return;
    scope = content;
  }
}

function nextFrame(node: HTMLElement): Promise<void> {
  const view = node.ownerDocument.defaultView ?? window;
  return new Promise((resolve) => view.requestAnimationFrame(() => resolve()));
}

/**
 * Short lines beside rendered Markdown, one per heading, longer for higher levels. It draws over
 * its positioned parent. Pieces are the elements with `data-markdown-find-row`, mounted or not.
 */
export function MarkdownOutline<Piece>({
  pieces,
  loading = false,
  readHeadings,
  getScroller,
  pieceOffset,
  showPiece,
}: {
  readonly pieces: readonly Piece[];
  /** More text is still to come; the outline waits for it. */
  readonly loading?: boolean;
  readonly readHeadings: (piece: Piece, index: number) => readonly PieceHeading[];
  readonly getScroller: (root: HTMLElement) => HTMLElement | null;
  /** Where a piece outside the DOM starts, from the top of the scroller's view. */
  readonly pieceOffset?: (piece: number) => number;
  readonly showPiece?: (piece: number) => Promise<void> | void;
}) {
  const gt = useGT();
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [headings, setHeadings] = useState<readonly OutlineHeading[]>([]);
  const [shown, setShown] = useState<OutlineView>({ current: 0, inView: [] });
  const [gutter, setGutter] = useState(0);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [railHeight, setRailHeight] = useState(0);
  const [passThrough, setPassThrough] = useState(false);
  const pressedRef = useRef(false);
  const jumpRef = useRef<AbortController | null>(null);

  const readPiece = useEffectEvent(readHeadings);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- parses the file's pieces in timed slices, so a long file does not block the page
  useEffect(() => {
    if (loading) return;
    const found: OutlineHeading[] = [];
    let index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      const deadline = performance.now() + SLICE_MS;
      while (index < pieces.length && performance.now() < deadline) {
        for (const heading of readPiece(pieces[index]!, index)) {
          found.push({ ...heading, piece: index });
        }
        index += 1;
      }
      if (index < pieces.length) timer = setTimeout(run, 0);
      else setHeadings(found);
    };
    run();
    return () => clearTimeout(timer);
  }, [pieces, loading]);

  const refresh = useEffectEvent((scroller: HTMLElement) => {
    if (!root) return;
    const view = scroller.getBoundingClientRect();
    const mounted = new Map<number, Map<string, HTMLElement>>();
    for (const row of scroller.querySelectorAll<HTMLElement>("[data-markdown-find-row]")) {
      mounted.set(Number(row.dataset.markdownFindRow), shownHeadings(row));
    }
    const tops = headings.map(({ piece, folds, nth, startsHidden }) => {
      const row = mounted.get(piece);
      if (row) return row.get(headingPlace(folds, nth))?.getBoundingClientRect().top ?? null;
      // A piece mounts with its folds as they start.
      return startsHidden || !pieceOffset ? null : view.top + pieceOffset(piece);
    });
    const next = resolveOutlineView(tops, view.top, view.bottom);
    setShown((last) =>
      last.current === next.current && last.inView.join() === next.inView.join() ? last : next,
    );
    const text = scroller.querySelector(".chat-markdown");
    if (text) {
      setGutter(
        Math.floor(
          text.getBoundingClientRect().left +
            Number.parseFloat(getComputedStyle(text).paddingLeft) -
            root.getBoundingClientRect().left,
        ),
      );
    }
  });
  const findScroller = useEffectEvent(getScroller);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the scroller's position, size and mounted rows, which change outside React
  useEffect(() => {
    if (!root || headings.length < MIN_HEADINGS) return;
    const scroller = findScroller(root);
    if (!scroller) return;
    const view = scroller.ownerDocument.defaultView ?? window;
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = view.requestAnimationFrame(() => {
        frame = null;
        refresh(scroller);
      });
    };
    schedule();
    scroller.addEventListener("scroll", schedule, { passive: true });
    const stopResize = observeResize([scroller, ...scroller.children], schedule);
    const mutations = new MutationObserver(schedule);
    mutations.observe(scroller, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-markdown-details-open"],
    });
    return () => {
      if (frame !== null) view.cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      stopResize();
      mutations.disconnect();
    };
  }, [root, headings]);

  const jumpTo = async ({ piece, folds, nth }: OutlineHeading) => {
    const scroller = root && getScroller(root);
    if (!scroller) return;
    jumpRef.current?.abort();
    const jump = new AbortController();
    jumpRef.current = jump;
    // Scrolling or pressing anywhere in the preview takes over from a jump still settling.
    const preview = root.parentElement ?? scroller;
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      preview.addEventListener(
        type,
        (event) => {
          // Keys on the outline only pick a heading.
          if (type !== "keydown" || !root.contains(event.target as Node)) jump.abort();
        },
        { capture: true, passive: true, signal: jump.signal },
      );
    }
    const findRow = () =>
      scroller.querySelector<HTMLElement>(`[data-markdown-find-row="${piece}"]`);
    if (!findRow()) await showPiece?.(piece);
    if (jump.signal.aborted) return;
    const row = findRow();
    if (row) await openFolds(row, folds, jump.signal);
    for (let frame = 0; frame < MAX_SETTLE_FRAMES; frame += 1) {
      if (jump.signal.aborted) return;
      const mounted = findRow();
      // Any fold still moving can shift the target, such as one an earlier jump opened above it.
      const moving = scroller
        .getAnimations({ subtree: true })
        .some(
          ({ effect }) =>
            (effect as KeyframeEffect | null)?.target?.getAttribute("data-slot") ===
            "collapsible-panel",
        );
      const heading = mounted && shownHeadings(mounted).get(headingPlace(folds, nth));
      if (heading) {
        const distance =
          heading.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          OUTLINE_TARGET_OFFSET;
        if (Math.abs(distance) >= 1) scroller.scrollBy(0, distance);
      }
      if (frame >= SETTLE_FRAMES && !moving) break;
      await nextFrame(scroller);
    }
    jump.abort();
  };

  const railRef = (node: HTMLDivElement | null) => {
    if (!node) return;
    setRailHeight(node.getBoundingClientRect().height);
    return observeResize(node, ([entry]) => {
      if (entry) setRailHeight(entry.contentRect.height);
    });
  };

  if (headings.length < MIN_HEADINGS) return null;

  const count = headings.length;
  const hovered = activeIndex !== null && activeIndex < count ? activeIndex : null;
  const wide = gutter >= WIDE_GUTTER_PX;
  const current = Math.min(shown.current, count - 1);
  const inView = new Set(shown.inView);
  const markCount = resolveTimelineMinimapMarkCount(count, railHeight);
  const marks = Array.from({ length: markCount }, () => ({ level: 6, inView: false }));
  for (const [index, heading] of headings.entries()) {
    const mark = marks[resolveTimelineMinimapMarkIndex(index, count, markCount)];
    if (!mark) continue;
    mark.level = Math.min(mark.level, heading.level);
    if (inView.has(index)) mark.inView = true;
  }
  const hoveredMark =
    hovered === null ? null : resolveTimelineMinimapMarkIndex(hovered, count, markCount);
  const lengths = wide ? WIDE_LENGTHS : NARROW_LENGTHS;
  const height = `min(${(count - 1) * MARK_SPACING_PX}px, max(4rem, calc(100% - 5rem)))`;

  const indexAt = (event: MouseEvent<HTMLElement>) => {
    const rail = event.currentTarget.getBoundingClientRect();
    return resolveTimelineMinimapIndexFromPointer({
      itemCount: count,
      railTop: rail.top,
      railHeight: rail.height,
      pointerY: event.clientY,
    });
  };
  const move = (delta: number) =>
    setActiveIndex((index) => Math.max(0, Math.min(count - 1, (index ?? current) + delta)));

  return (
    <div
      ref={setRoot}
      className="pointer-events-none absolute inset-0 z-10 select-none"
      data-testid="markdown-outline"
    >
      <div
        ref={railRef}
        className={cn(
          "absolute top-1/2 -translate-y-1/2",
          wide ? "left-8" : "left-0 w-5.5",
          !passThrough && "pointer-events-auto",
        )}
        style={{
          height,
          ...(wide && { width: Math.min(WIDE_HIT_WIDTH_PX, gutter - WIDE_LEFT_PX) }),
        }}
        onWheel={(event) => {
          if (event.ctrlKey || !root) return;
          getScroller(root)?.scrollBy(event.deltaX, event.deltaY);
        }}
        onMouseDown={(event) => {
          if (pressedRef.current) return;
          pressedRef.current = true;
          onMouseButtonsReleased(event.currentTarget, () => {
            pressedRef.current = false;
          });
        }}
        // A text selection dragged over the lines goes on to the text beneath them.
        onMouseMove={(event) => {
          if (event.buttons === 0 || pressedRef.current || passThrough) return;
          setPassThrough(true);
          onMouseButtonsReleased(event.currentTarget, () => setPassThrough(false));
        }}
      >
        <button
          type="button"
          aria-label={gt`Jump to heading: ${{ text: headings[hovered ?? current]?.text ?? "" }}`}
          className="absolute inset-0 cursor-pointer before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          onMouseDown={(event) => event.preventDefault()}
          onMouseMove={(event) => {
            if (event.buttons === 0 || pressedRef.current) setActiveIndex(indexAt(event));
          }}
          onMouseLeave={() => setActiveIndex(null)}
          onFocus={() => setActiveIndex((index) => index ?? current)}
          onBlur={() => setActiveIndex(null)}
          onClick={(event) => {
            const withoutPointer = event.detail === 0;
            const heading = headings[withoutPointer ? (hovered ?? current) : (indexAt(event) ?? 0)];
            if (heading) void jumpTo(heading);
            if (!withoutPointer) event.currentTarget.blur();
          }}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key === "ArrowDown") move(1);
            else if (event.key === "ArrowUp") move(-1);
            else if (event.key === "Home") setActiveIndex(0);
            else if (event.key === "End") setActiveIndex(count - 1);
            else if (event.key === "Escape" && hovered !== null) {
              event.stopPropagation();
              setActiveIndex(null);
            } else return;
            event.preventDefault();
          }}
        >
          {marks.map((mark, index) => {
            const hot = index === hoveredMark;
            return (
              <span
                // oxlint-disable-next-line react/no-array-index-key -- a line is its place on the rail
                key={index}
                aria-hidden="true"
                data-in-view={mark.inView}
                data-level={mark.level}
                className={cn(
                  "pointer-events-none absolute h-0.5 -translate-y-1/2 rounded-full transition-[width,background-color] duration-150",
                  wide ? "left-0" : "left-1.5",
                  hot ? (wide ? "w-6" : "w-4") : lengths[Math.min(mark.level, 4) - 1],
                  hot
                    ? "bg-foreground"
                    : mark.inView
                      ? "bg-foreground/62"
                      : "bg-muted-foreground/35",
                )}
                style={{ top: `${resolveTimelineMinimapTopPercent(index, markCount)}%` }}
              />
            );
          })}
        </button>
      </div>
      {hovered === null ? null : (
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2" style={{ height }}>
          <span
            className={cn(
              "dropdown-glass absolute max-w-[min(20rem,calc(100%-4rem))] -translate-y-1/2 truncate rounded-xl px-3 py-2.5 text-sm leading-5 font-medium text-popover-foreground shadow-xl shadow-black/25",
              wide ? "left-16" : "left-6.5",
            )}
            style={{ top: `${resolveTimelineMinimapTopPercent(hovered, count)}%` }}
          >
            {headings[hovered]?.text}
          </span>
        </div>
      )}
    </div>
  );
}

/** The outline of Markdown rendered whole inside a `ScrollArea`, as attachments are. */
export function AttachmentMarkdownOutline({ text }: { readonly text: string }) {
  const math = useClientSettings((settings) => settings.mathRenderingEnabled);
  return (
    <MarkdownOutline
      pieces={[text]}
      readHeadings={() =>
        mayHaveHeadings(text)
          ? collectPieceHeadings(
              wordsHast(text, {
                math,
                breaks: false,
                escapeHtml: false,
                insights: false,
                extensions: {},
              }),
            )
          : []
      }
      getScroller={(root) =>
        root.parentElement?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? null
      }
    />
  );
}
