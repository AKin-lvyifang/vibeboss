import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { syncShelfDockScrollMargins } from "./SidebarShelfDock";

const SPLIT_THREAD_VIEWPORT = "[data-vibeboss-split-viewport]";
const ROW_SELECTOR = "[data-sidebar-row]";
const SELECTED_ROW = `${ROW_SELECTOR}[aria-current="page"]`;
const BUFFER_PX = 128;
const ROW_GAP_PX = 1;
export const SPLIT_WINDOW_MINIMUM_ROWS = 24;
const GAP_SELECTOR = "[data-split-row-gap]";
const TAB_SELECTOR = `${GAP_SELECTOR}, [tabindex], button, a[href], input, select, textarea, summary, [contenteditable]`;
const THREAD_LIST_SELECTOR = "[data-vibeboss-thread-list]";
const DOCK_SELECTOR = "[data-sidebar-dock]";

export interface SplitWindowRow {
  readonly key: string;
  readonly estimateRem: number;
  readonly parentKey?: string | undefined;
  /** Non-scrolling markers, or controls whose state and focus must stay mounted. */
  readonly keepMounted?: boolean;
  readonly render: () => ReactNode;
}

const INITIAL_VIEWPORT = { top: 0, height: 640, width: 0, rem: 16 };
type Viewport = typeof INITIAL_VIEWPORT;

function rowKey(node: Element | null) {
  return (
    node?.closest<HTMLElement>("[data-sidebar-row], [data-sidebar-action-for]")?.dataset
      .sidebarRow ??
    node?.closest<HTMLElement>("[data-sidebar-action-for]")?.dataset.sidebarActionFor
  );
}

function firstIntersectingRow(offsets: readonly number[], offset: number) {
  let start = 0;
  let end = offsets.length - 1;
  while (start < end) {
    const center = (start + end) >>> 1;
    if (offsets[center + 1]! <= offset) start = center + 1;
    else end = center;
  }
  return start;
}

function buildWindow(
  rows: readonly SplitWindowRow[],
  heights: ReadonlyMap<string, number> | undefined,
  rem: number,
) {
  const offsets = [0];
  const retained: number[] = [];
  const indexByKey = new Map<string, number>();
  const firstChildByParent = new Map<string, string>();
  let position = 0;
  for (const [index, row] of rows.entries()) {
    indexByKey.set(row.key, index);
    if (row.parentKey !== undefined && !firstChildByParent.has(row.parentKey)) {
      firstChildByParent.set(row.parentKey, row.key);
    }
    if (row.keepMounted) retained.push(index);
    position +=
      row.estimateRem === 0 ? 0 : (heights?.get(row.key) ?? row.estimateRem * rem) + ROW_GAP_PX;
    offsets.push(position);
  }
  // Native Tab can enter the column in either direction from a different surface.
  const first = rows.findIndex((row) => row.estimateRem > 0);
  const last = rows.findLastIndex((row) => row.estimateRem > 0);
  if (first >= 0) retained.push(first);
  if (last >= 0) retained.push(last);
  return { offsets, retained, indexByKey, firstChildByParent };
}

const windowLayouts = new WeakMap<
  readonly SplitWindowRow[],
  {
    readonly heights: ReadonlyMap<string, number> | undefined;
    readonly rem: number;
    readonly layout: ReturnType<typeof buildWindow>;
  }
>();

function windowLayout(
  rows: readonly SplitWindowRow[],
  heights: ReadonlyMap<string, number> | undefined,
  rem: number,
) {
  const previous = windowLayouts.get(rows);
  if (previous && previous.heights === heights && previous.rem === rem) return previous.layout;
  const layout = buildWindow(rows, heights, rem);
  windowLayouts.set(rows, { heights, rem, layout });
  return layout;
}

function windowIndices(
  { offsets, retained, indexByKey }: ReturnType<typeof buildWindow>,
  viewport: Viewport,
  retainedKeys: ReadonlyArray<string | null>,
) {
  const [first, end] = windowRange(offsets, viewport);
  const indices = new Set(retained);
  for (const key of retainedKeys) {
    const index = key === null ? undefined : indexByKey.get(key);
    if (index !== undefined) indices.add(index);
  }
  for (let index = first; index < end; index += 1) indices.add(index);
  return [...indices].sort((a, b) => a - b);
}

function windowRange(offsets: readonly number[], viewport: Viewport) {
  return [
    firstIntersectingRow(offsets, viewport.top - BUFFER_PX),
    Math.min(
      offsets.length - 1,
      firstIntersectingRow(offsets, viewport.top + viewport.height + BUFFER_PX) + 1,
    ),
  ] as const;
}

function sameViewport(a: Viewport, b: Viewport) {
  return a.top === b.top && a.height === b.height && a.width === b.width && a.rem === b.rem;
}

function spacer(key: string, height: number, first: string, last: string) {
  return (
    <li
      key={key}
      role="presentation"
      aria-hidden
      data-split-row-gap={first}
      data-split-row-last={last}
      className="pointer-events-none shrink-0 list-none [overflow-anchor:none]"
      style={{ height: Math.max(0, height - ROW_GAP_PX) }}
    />
  );
}

function nextTabGap(event: KeyboardEvent, column: HTMLElement) {
  if (!(event.target instanceof HTMLElement)) return undefined;
  const nodes = Array.from(column.querySelectorAll<HTMLElement>(TAB_SELECTOR));
  const index = nodes.indexOf(event.target);
  if (index < 0) return undefined;
  const step = event.shiftKey ? -1 : 1;
  for (let i = index + step; i >= 0 && i < nodes.length; i += step) {
    const candidate = nodes[i]!;
    if (candidate.matches(GAP_SELECTOR)) {
      return event.shiftKey ? candidate.dataset.splitRowLast : candidate.dataset.splitRowGap;
    }
    if (
      candidate.tabIndex >= 0 &&
      !candidate.matches(":disabled") &&
      !candidate.closest("[inert], [hidden]") &&
      (candidate.checkVisibility?.({ visibilityProperty: true }) ??
        (candidate.getClientRects().length > 0 &&
          getComputedStyle(candidate).visibility === "visible"))
    )
      return undefined;
  }
  return undefined;
}

function observeWindowResize(
  nodes: readonly Element[],
  onResize: (entries: readonly ResizeObserverEntry[]) => void,
) {
  let observing = true;
  // Measuring can change a spacer and thus the measured list. Let delivery finish before updating it.
  const stop = observeResize(nodes, (entries) => {
    queueMicrotask(() => {
      if (observing) onResize(entries);
    });
  });
  return () => {
    observing = false;
    stop();
  };
}

/** A normal-flow window keeps mounted rows as siblings of the original list and its drag markers. */
export function VibeBossSplitThreadWindow(props: {
  rows: readonly SplitWindowRow[];
  layoutKey: object;
  activeKey: string | null;
  renamingKey: string | null;
  /** Sortable's drag projection and the action sweep both read the complete DOM. */
  interacting: boolean;
}) {
  const { rows, layoutKey, activeKey, renamingKey } = props;
  const anchor = useRef<HTMLLIElement | null>(null);
  const [viewport, setViewport] = useState(INITIAL_VIEWPORT);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [tabNeighborKey, setTabNeighborKey] = useState<string | null>(null);
  const [measurements, setMeasurements] = useState<{
    layoutKey: object;
    width: number;
    rem: number;
    heights: ReadonlyMap<string, number>;
  }>();
  const heights =
    measurements?.layoutKey === layoutKey &&
    measurements.width === viewport.width &&
    measurements.rem === viewport.rem
      ? measurements.heights
      : undefined;
  const windowed = !props.interacting && rows.length > SPLIT_WINDOW_MINIMUM_ROWS;
  const layout = windowLayout(rows, heights, viewport.rem);
  const indices = windowed
    ? windowIndices(layout, viewport, [activeKey, renamingKey, focusedKey, tabNeighborKey])
    : null;

  const onNavigation = useStableCallback(
    (event: KeyboardEvent, list: HTMLElement, column: HTMLElement) => {
      if (!windowed || event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Tab") {
        const key = nextTabGap(event, column);
        // Insert the missing neighbor before the browser picks its native focus target.
        if (key !== undefined && layout.indexByKey.has(key))
          flushSync(() => setTabNeighborKey(key));
        return;
      }
      const row = event.target;
      if (event.shiftKey || !(row instanceof HTMLElement) || !row.matches(ROW_SELECTOR)) return;
      let key: string | undefined;
      if (event.key === "ArrowLeft" && row.getAttribute("aria-expanded") !== "true") {
        const parentKey = row.dataset.sidebarParent;
        if (parentKey && layout.indexByKey.has(parentKey)) key = parentKey;
      } else if (event.key === "ArrowRight" && row.getAttribute("aria-expanded") === "true") {
        const parent = row.dataset.sidebarRow;
        key = parent === undefined ? undefined : layout.firstChildByParent.get(parent);
      } else if (
        event.key === "ArrowUp" ||
        event.key === "ArrowDown" ||
        event.key === "Home" ||
        event.key === "End"
      ) {
        const segments = Array.from(
          list.querySelectorAll<HTMLElement>(`${ROW_SELECTOR}, ${GAP_SELECTOR}`),
        ).filter(
          (segment) =>
            segment.hasAttribute("data-split-row-gap") ||
            (!segment.matches(":disabled") &&
              !segment.closest('[hidden], [inert], [aria-hidden="true"]')),
        );
        const index = segments.indexOf(row);
        if (index < 0) return;
        const target =
          event.key === "Home"
            ? segments[0]
            : event.key === "End"
              ? segments.at(-1)
              : segments[index + (event.key === "ArrowUp" ? -1 : 1)];
        const edge =
          event.key === "ArrowUp" || event.key === "End"
            ? target?.dataset.splitRowLast
            : target?.dataset.splitRowGap;
        key = edge;
      }
      if (key === undefined || !layout.indexByKey.has(key)) return;
      const selector = `[data-sidebar-row="${CSS.escape(key)}"]`;
      if (list.querySelector(selector)) return; // The existing tree handles mounted rows.
      event.preventDefault();
      event.stopPropagation();
      flushSync(() => setFocusedKey(key));
      const target = list.querySelector<HTMLElement>(selector);
      target?.scrollIntoView({ block: "nearest" });
      target?.focus({ preventScroll: true });
    },
  );

  const updateViewport = useStableCallback((next: Viewport) => {
    setViewport((current) => {
      if (sameViewport(current, next)) return current;
      if (
        windowed &&
        current.width === next.width &&
        current.height === next.height &&
        current.rem === next.rem
      ) {
        const [oldFirst, oldEnd] = windowRange(layout.offsets, current);
        const [newFirst, newEnd] = windowRange(layout.offsets, next);
        if (oldFirst === newFirst && oldEnd === newEnd) return current;
      }
      return next;
    });
  });

  const attachAnchor = (node: HTMLLIElement) => {
    const scrollNode = node.closest<HTMLElement>(SPLIT_THREAD_VIEWPORT);
    const list = node.parentElement;
    const rootList = node.closest<HTMLElement>(THREAD_LIST_SELECTOR);
    const column = scrollNode?.parentElement;
    if (!scrollNode || !list || !rootList || !column) return;
    const dock = node.closest<HTMLElement>(DOCK_SELECTOR);
    anchor.current = node;
    let previousHeight = 0;
    const update = () => {
      const bounds = node.getBoundingClientRect();
      const outer = scrollNode.getBoundingClientRect();
      const inner =
        dock && getComputedStyle(dock).overflowY !== "visible"
          ? dock.getBoundingClientRect()
          : outer;
      const top = Math.max(outer.top, inner.top);
      const bottom = Math.min(outer.bottom, inner.bottom);
      const overlaidShelfHeight = dock
        ? 0
        : Number.parseFloat(scrollNode.style.getPropertyValue("--shelf-dock-height")) || 0;
      const next = {
        top: Math.floor((top - bounds.top) / 16) * 16,
        height: Math.max(0, bottom - top - overlaidShelfHeight),
        width: (dock ?? scrollNode).clientWidth,
        rem: bounds.width || 16,
      };
      const lost = previousHeight - next.height;
      previousHeight = next.height;
      if (lost > 0 && next.height > 0) {
        const row = list.querySelector<HTMLElement>(SELECTED_ROW);
        if (row && row.closest(DOCK_SELECTOR) === dock) {
          const edge = dock
            ? bottom
            : Math.min(
                bottom,
                list.querySelector(DOCK_SELECTOR)?.getBoundingClientRect().top ?? bottom,
              );
          const rowBottom = row.getBoundingClientRect().bottom;
          // A shorter window can hide the selection. Leave it alone if the user scrolled away.
          if (rowBottom > edge && rowBottom <= edge + lost + 1) {
            row.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        }
      }
      updateViewport(next);
    };
    const onFocusIn = (event: FocusEvent) => {
      setFocusedKey(rowKey(event.target instanceof Element ? event.target : null) ?? null);
      setTabNeighborKey(null);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && list.contains(event.relatedTarget)) return;
      setFocusedKey(null);
      setTabNeighborKey(null);
    };
    const onScroll = (event: Event) => {
      if (event.target === scrollNode || event.target === dock) update();
    };
    const onKeyDown = (event: KeyboardEvent) => onNavigation(event, rootList, column);
    const stopResize = observeWindowResize(
      dock ? [scrollNode, dock, node, list] : [scrollNode, node, list],
      update,
    );
    scrollNode.addEventListener("scroll", onScroll, { capture: true, passive: true });
    column.addEventListener("keydown", onKeyDown, true);
    list.addEventListener("focusin", onFocusIn);
    list.addEventListener("focusout", onFocusOut);
    return () => {
      anchor.current = null;
      stopResize();
      scrollNode.removeEventListener("scroll", onScroll, true);
      column.removeEventListener("keydown", onKeyDown, true);
      list.removeEventListener("focusin", onFocusIn);
      list.removeEventListener("focusout", onFocusOut);
    };
  };

  const recordSizes = useStableCallback((entries: readonly ResizeObserverEntry[]) => {
    const nextSizes = new Map<string, number>();
    for (const { target, borderBoxSize } of entries) {
      const key =
        (target as HTMLElement).dataset.threadItem ??
        target.querySelector<HTMLElement>(ROW_SELECTOR)?.dataset.sidebarRow;
      const height = borderBoxSize[0]?.blockSize;
      if (key !== undefined && height !== undefined && height > 0) nextSizes.set(key, height);
    }
    if (nextSizes.size === 0) return;
    setMeasurements((current) => {
      const prior =
        current?.layoutKey === layoutKey &&
        current.width === viewport.width &&
        current.rem === viewport.rem
          ? current.heights
          : undefined;
      let changed: Map<string, number> | undefined;
      for (const [key, size] of nextSizes) {
        const index = layout.indexByKey.get(key);
        const estimate = index === undefined ? undefined : rows[index]!.estimateRem * viewport.rem;
        if (!estimate || prior?.get(key) === size) continue;
        const matchesEstimate = Math.abs(estimate - size) < 0.5;
        if (matchesEstimate && !prior?.has(key)) continue;
        changed = changed ?? new Map(prior);
        if (matchesEstimate) changed.delete(key);
        else changed.set(key, size);
      }
      return changed === undefined
        ? current
        : { layoutKey, width: viewport.width, rem: viewport.rem, heights: changed };
    });
  });
  const measurementKey =
    indices === null
      ? null
      : JSON.stringify([viewport.width, viewport.rem, ...indices.map((index) => rows[index]!.key)]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures only mounted rows, updating the reserved height of each gap
  useLayoutEffect(() => {
    const start = anchor.current;
    if (measurementKey === null || !start) return;
    const dock = start.closest<HTMLElement>(DOCK_SELECTOR);
    if (dock) syncShelfDockScrollMargins(dock);
    const nodes: HTMLElement[] = [];
    for (
      let node = start.nextElementSibling;
      node instanceof HTMLElement;
      node = node.nextElementSibling
    ) {
      if (node.hasAttribute("data-sidebar-dock")) break;
      if (node.dataset.threadItem || node.querySelector(ROW_SELECTOR)) nodes.push(node);
    }
    return observeWindowResize(nodes, recordSizes);
  }, [measurementKey, recordSizes]);

  const content: ReactNode[] = [];
  if (indices === null) {
    for (const row of rows)
      content.push(<Fragment key={`row:${row.key}`}>{row.render()}</Fragment>);
  } else {
    const { offsets } = layout;
    let next = 0;
    for (const index of indices) {
      const row = rows[index]!;
      if (index > next) {
        content.push(
          spacer(
            `gap:${row.key}`,
            offsets[index]! - offsets[next]!,
            rows[next]!.key,
            rows[index - 1]!.key,
          ),
        );
      }
      content.push(<Fragment key={`row:${row.key}`}>{row.render()}</Fragment>);
      next = index + 1;
    }
    if (next < rows.length) {
      content.push(
        spacer("tail", offsets.at(-1)! - offsets[next]!, rows[next]!.key, rows.at(-1)!.key),
      );
    }
  }
  return (
    <>
      <li
        ref={attachAnchor}
        role="presentation"
        aria-hidden
        className="-mb-px h-0 w-4 shrink-0 list-none [overflow-anchor:none]"
      />
      {content}
    </>
  );
}

export function VibeBossSplitThreadViewport(props: { viewKey: string; children: ReactNode }) {
  const scrollNode = useRef<HTMLDivElement | null>(null);
  const offsets = useRef(new Map<string, number>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the browser scroll offset when the existing split viewport changes lists
  useLayoutEffect(() => {
    const node = scrollNode.current;
    if (!node) return;
    const saved = offsets.current.get(props.viewKey);
    if (saved !== undefined) {
      node.scrollTop = saved;
      return;
    }
    // Switching columns or scopes keeps the route, so its normal navigation reveal has already run.
    const selected = node.querySelector<HTMLElement>(SELECTED_ROW);
    if (selected) selected.scrollIntoView({ block: "nearest", inline: "nearest" });
    else node.scrollTop = 0;
  }, [props.viewKey]);

  return (
    <div
      ref={scrollNode}
      data-vibeboss-split-viewport
      className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto px-1 py-2 scroll-pt-2 scroll-pb-3"
      onScroll={(event) => {
        const saved = offsets.current;
        saved.delete(props.viewKey);
        saved.set(props.viewKey, event.currentTarget.scrollTop);
        if (saved.size > 32) saved.delete(saved.keys().next().value!);
      }}
    >
      {props.children}
    </div>
  );
}
