// VibeBoss: everything the spreadsheet preview needs for quoting and annotating cells, kept out of the
// upstream `Spreadsheet.tsx` so it only wires these hooks in. Covers the selection bar, the floating
// Quote/Annotate layer, the numbered dashed frames for pending annotations, the green flash on cells that
// changed since the reader last saw them, and the saved sheet, scroll and selection restored on reopen.
import {
  rangeRect,
  type CellAddr,
  type CellRange,
  type Selection,
} from "@betteroffice/xlsx/headless";
import { msg, useGT, useMessages } from "gt-react";
import { type RefObject, useEffect, useRef, useState } from "react";

import type { SheetLayout, SheetMethods, SheetTab } from "~/components/files/office/sheet-protocol";
import type { shiftGrid } from "~/components/files/office/sheet-paint";
import type { createWorkerClient } from "~/components/files/office/worker-rpc";

import {
  boundSpreadsheetCellsFetchRange,
  formatSpreadsheetA1Range,
  unionVisibleAnnotationRects,
} from "./filePreviewAnnotation";
import {
  diffAndCacheSpreadsheetCells,
  getSpreadsheetTrackedRanges,
  getSpreadsheetViewState,
  saveSpreadsheetViewState,
  type SpreadsheetCellBatch,
  type SpreadsheetPersistenceConfig,
} from "./filePreviewDiffCache";
import {
  type SpreadsheetAnnotationConfig,
  SpreadsheetAnnotationLayer,
  SpreadsheetSelectionBar,
  type SpreadsheetSelectionCommit,
} from "./SpreadsheetAnnotationLayer";

type SheetEngine = ReturnType<typeof createWorkerClient<SheetMethods>>;
type Grid = ReturnType<typeof shiftGrid>;
type Headers = { readonly width: number; readonly height: number };
type PaintArea = {
  readonly grid: Grid;
  readonly ratio: number;
  readonly headers: Headers;
  readonly width: number;
  readonly height: number;
};

const DIFF_HIGHLIGHT_DURATION_MS = 5_000;

interface SpreadsheetDraftRangeMark {
  readonly range: CellRange;
  readonly label: string;
}

/** What the sheet grid needs from the workbook: callbacks and marks, read through a link so the canvas engine never restarts for them. */
export interface SpreadsheetGridAnnotation {
  readonly selecting?: boolean;
  readonly onSelectionCommit?:
    | ((commit: Omit<SpreadsheetSelectionCommit, "id">) => void)
    | undefined;
  readonly onSelectionClear?: (() => void) | undefined;
  readonly onSelectionRead?: ((sheet: number, range: CellRange) => void) | undefined;
  readonly draftRanges?: readonly SpreadsheetDraftRangeMark[] | undefined;
  readonly persistence?: SpreadsheetPersistenceConfig | undefined;
  readonly highlightedCells?: readonly CellAddr[] | undefined;
  readonly onDiffCells?: ((cells: readonly CellAddr[]) => void) | undefined;
}

/** The parts of an opened workbook these hooks read; `Spreadsheet.tsx` keeps its own fuller type. */
interface OpenedWorkbook {
  readonly engine: SheetEngine;
  readonly layout: SheetLayout;
  readonly tabs: readonly SheetTab[];
  readonly selection?: Selection | undefined;
  readonly target?: CellAddr | undefined;
}

function paintChangedCells(
  context: CanvasRenderingContext2D,
  input: PaintArea & { readonly cells: readonly CellAddr[] },
) {
  if (input.cells.length === 0) return;
  context.save();
  context.setTransform(input.ratio, 0, 0, input.ratio, 0, 0);
  context.beginPath();
  context.rect(input.headers.width, input.headers.height, input.width, input.height);
  context.clip();
  context.fillStyle = "rgba(16, 185, 129, 0.22)";
  context.strokeStyle = "rgba(16, 185, 129, 0.65)";
  context.lineWidth = 1;
  for (const cell of input.cells) {
    const rect = rangeRect(input.grid, {
      top: cell.row,
      bottom: cell.row,
      left: cell.col,
      right: cell.col,
    });
    if (!rect || rect.w <= 0 || rect.h <= 0) continue;
    const x = input.headers.width + rect.x;
    const y = input.headers.height + rect.y;
    context.fillRect(x, y, rect.w, rect.h);
    context.strokeRect(x + 0.5, y + 0.5, Math.max(0, rect.w - 1), Math.max(0, rect.h - 1));
  }
  context.restore();
}

/** The composer's pending annotations on this sheet: a dashed frame with its number in the corner. */
function paintAnnotationRanges(
  context: CanvasRenderingContext2D,
  input: PaintArea & { readonly ranges: readonly SpreadsheetDraftRangeMark[] },
) {
  if (input.ranges.length === 0) return;
  context.save();
  context.setTransform(input.ratio, 0, 0, input.ratio, 0, 0);
  context.beginPath();
  context.rect(input.headers.width, input.headers.height, input.width, input.height);
  context.clip();
  context.font = "600 9.5px system-ui, -apple-system, sans-serif";
  context.textBaseline = "middle";
  for (const mark of input.ranges) {
    const rect = rangeRect(input.grid, mark.range);
    if (!rect || rect.w <= 0 || rect.h <= 0) continue;
    const x = input.headers.width + rect.x;
    const y = input.headers.height + rect.y;
    context.fillStyle = "rgba(33, 115, 70, 0.06)";
    context.fillRect(x, y, rect.w, rect.h);
    context.strokeStyle = "#217346";
    context.lineWidth = 1.5;
    context.setLineDash([4, 3]);
    context.strokeRect(x + 0.75, y + 0.75, Math.max(0, rect.w - 1.5), Math.max(0, rect.h - 1.5));
    context.setLineDash([]);
    const tagWidth = Math.ceil(context.measureText(mark.label).width) + 8;
    const tagHeight = 13;
    const tagX = x + rect.w - tagWidth;
    context.fillStyle = "#217346";
    context.beginPath();
    context.roundRect(tagX, y, tagWidth, tagHeight, [0, 0, 0, 4]);
    context.fill();
    context.fillStyle = "#fff";
    context.fillText(mark.label, tagX + 4, y + tagHeight / 2 + 0.5);
  }
  context.restore();
}

/** Workbook level: selection state, changed-cell flash, saved view, and the bar and layer around the grid. */
export function useSpreadsheetAnnotation(
  annotation: SpreadsheetAnnotationConfig | undefined,
  details: string | undefined,
) {
  const m = useMessages();
  const gt = useGT();
  const persistence = annotation?.persistence;
  const [highlightedCells, setHighlightedCells] = useState<{
    readonly sheet: number;
    readonly cells: readonly CellAddr[];
  }>({ sheet: -1, cells: [] });
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectionCommit, setSelectionCommit] = useState<SpreadsheetSelectionCommit | null>(null);
  const selectionCommitSeq = useRef(0);
  const [selectionSummary, setSelectionSummary] = useState<{
    readonly sheet: number;
    readonly range: CellRange;
    readonly text: string;
  } | null>(null);
  const summaryController = useRef<AbortController | null>(null);

  const flashChangedCells = (sheet: number, nextCells: readonly CellAddr[]) => {
    if (nextCells.length === 0) return;
    setHighlightedCells((current) => {
      const existing = current.sheet === sheet ? current.cells : [];
      const seen = new Set(existing.map((cell) => `${cell.row}:${cell.col}`));
      const merged = [...existing];
      for (const cell of nextCells) {
        const key = `${cell.row}:${cell.col}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(cell);
        }
      }
      return { sheet, cells: merged };
    });
    if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedCells({ sheet: -1, cells: [] });
    }, DIFF_HIGHLIGHT_DURATION_MS);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear pending highlight timer when the workbook unmounts.
  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  /**
   * Called (through `useEffectEvent`) from the workbook's open effect once the sheet to show is settled. A fresh open returns to the
   * saved sheet, scroll and selection; every open flashes annotated cells that changed since last seen.
   */
  const restoreView = async <T extends OpenedWorkbook>(
    opened: T,
    input: { readonly resumed: boolean; readonly signal: AbortSignal },
  ): Promise<T> => {
    const currentPersistence = persistence;
    if (!currentPersistence) return opened;
    const { engine } = opened;
    const savedView = input.resumed
      ? null
      : getSpreadsheetViewState(currentPersistence.documentKey);
    if (savedView && !opened.target) {
      const matchingTab =
        opened.tabs.find((tab) => tab.name === savedView.sheetName) ??
        opened.tabs.find((tab) => tab.index === savedView.sheetIndex);
      if (matchingTab && matchingTab.index !== opened.layout.info.activeSheet) {
        const layout = await engine
          .call("show", { sheet: matchingTab.index }, { signal: input.signal })
          .catch(() => undefined);
        if (input.signal.aborted) return opened;
        if (layout) opened = { ...opened, layout };
      }
      opened = {
        ...opened,
        selection: savedView.selection,
        layout: {
          ...opened.layout,
          info: {
            ...opened.layout.info,
            initialScrollX: savedView.scrollLeft,
            initialScrollY: savedView.scrollTop,
          },
        },
      };
    }
    const sheet = opened.layout.info.activeSheet;
    const sheetName = opened.layout.info.sheetNames[sheet] ?? String(sheet);
    const trackedRanges = getSpreadsheetTrackedRanges(currentPersistence.documentKey, sheetName);
    const batches: SpreadsheetCellBatch[] = [];
    for (const tracked of trackedRanges) {
      const bounded = boundSpreadsheetCellsFetchRange(tracked, opened.layout.used).fetchRange;
      const rows = await engine
        .call("cells", { sheet, range: bounded }, { signal: input.signal })
        .catch(() => null);
      if (input.signal.aborted) return opened;
      if (rows) batches.push({ top: bounded.top, left: bounded.left, rows });
    }
    if (batches.length > 0) {
      const changed = diffAndCacheSpreadsheetCells(
        currentPersistence.documentKey,
        currentPersistence.revisionKey,
        sheetName,
        batches,
      );
      if (changed.length > 0) flashChangedCells(sheet, changed);
    }
    return opened;
  };

  const clearSelection = () => setSelectionCommit(null);

  /** A tab switch: drop the floating toolbar and remember the sheet now shown. */
  const showSheet = (layout: SheetLayout) => {
    setSelecting(false);
    if (!persistence) return;
    saveSpreadsheetViewState(persistence.documentKey, {
      sheetName: layout.info.sheetNames[layout.info.activeSheet] ?? String(layout.info.activeSheet),
      sheetIndex: layout.info.activeSheet,
      scrollLeft: layout.info.initialScrollX,
      scrollTop: layout.info.initialScrollY,
    });
  };

  const readSelection = (engine: SheetEngine, sheet: number, range: CellRange) => {
    summaryController.current?.abort();
    const controller = new AbortController();
    summaryController.current = controller;
    setSelectionSummary((current) => ({
      sheet,
      range,
      text:
        current?.sheet === sheet &&
        current.range.top === range.top &&
        current.range.left === range.left
          ? current.text
          : "",
    }));
    void engine
      .call(
        "cells",
        {
          sheet,
          range: { top: range.top, left: range.left, bottom: range.top, right: range.left },
        },
        { key: "selection-summary", signal: controller.signal },
      )
      .then((rows) => {
        if (controller.signal.aborted) return;
        const text = rows[0]?.[0] ?? "";
        setSelectionSummary((current) =>
          current?.sheet === sheet && current.range === range ? { ...current, text } : current,
        );
      })
      .catch(() => undefined);
  };

  const activeSheetName = (layout: SheetLayout) =>
    layout.info.sheetNames[layout.info.activeSheet] ?? "";

  /** Above the grid: the selected range and its first value. */
  const selectionBar = (layout: SheetLayout) => {
    if (!annotation) return null;
    const activeSheet = layout.info.activeSheet;
    const sheetName = activeSheetName(layout);
    const summary = selectionSummary?.sheet === activeSheet ? selectionSummary : null;
    return (
      <SpreadsheetSelectionBar
        selecting={selecting}
        onToggle={() => {
          clearSelection();
          setSelecting((value) => !value);
        }}
        rangeLabel={summary ? formatSpreadsheetA1Range(summary.range) : "A1"}
        text={
          summary
            ? `${sheetName ? `${sheetName}!` : ""}${formatSpreadsheetA1Range(summary.range)}${summary.text ? ` · ${summary.text}` : ""}`
            : gt`Click or drag cells to quote them or add an annotation`
        }
        details={details}
      />
    );
  };

  /** What the grid reads for the active sheet; undefined leaves the grid exactly as upstream. */
  const grid = (opened: Pick<OpenedWorkbook, "engine" | "layout">): SpreadsheetGridAnnotation => {
    const activeSheet = opened.layout.info.activeSheet;
    const sheetName = activeSheetName(opened.layout);
    const draftMarks = (annotation?.draftRanges ?? [])
      .filter((draft) => draft.sheetName === sheetName)
      .map((draft, index) => ({
        range: draft.range,
        label: m(msg`Annotation ${{ number: String(index + 1) }}`),
      }));
    return {
      selecting,
      onSelectionCommit: annotation
        ? (commit) => {
            setSelecting(false);
            selectionCommitSeq.current += 1;
            setSelectionCommit({ ...commit, id: selectionCommitSeq.current });
          }
        : undefined,
      onSelectionClear: annotation ? clearSelection : undefined,
      onSelectionRead: annotation
        ? (sheet, range) => readSelection(opened.engine, sheet, range)
        : undefined,
      draftRanges: draftMarks.length > 0 ? draftMarks : undefined,
      persistence,
      highlightedCells: highlightedCells.sheet === activeSheet ? highlightedCells.cells : undefined,
      onDiffCells: persistence ? (cells) => flashChangedCells(activeSheet, cells) : undefined,
    };
  };

  /** Over the grid: the Quote / Annotate toolbar and the annotation popover. */
  const layer = (engine: SheetEngine) => (
    <SpreadsheetAnnotationLayer
      annotation={annotation}
      engine={engine}
      commit={selectionCommit}
      onClear={clearSelection}
    />
  );

  return { restoreView, clearSelection, showSheet, selectionBar, grid, layer };
}

/** What the grid's canvas effect reads the latest annotation props through. */
interface SpreadsheetGridAnnotationLink {
  annotation: SpreadsheetGridAnnotation | undefined;
  repaint: (() => void) | null;
}

export function useSpreadsheetGridAnnotationLink(
  annotation: SpreadsheetGridAnnotation | undefined,
) {
  const linkRef = useRef<SpreadsheetGridAnnotationLink>({ annotation, repaint: null });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the installed native listeners reading the latest annotation callbacks and marks without restarting the canvas engine.
  useEffect(() => {
    linkRef.current.annotation = annotation;
    linkRef.current.repaint?.();
  }, [annotation]);
  return linkRef;
}

/**
 * Sheet level, inside the grid's canvas effect: saves the view, snapshots visible cells for the changed-cell
 * flash, paints the marks, and turns a finished drag into a selection commit. `dispose` with the effect.
 */
export function attachSpreadsheetGridAnnotation(
  linkRef: RefObject<SpreadsheetGridAnnotationLink>,
  input: {
    readonly root: HTMLElement;
    readonly canvas: HTMLCanvasElement;
    readonly engine: SheetEngine;
    readonly layout: SheetLayout;
    readonly sheet: number;
    readonly headers: Headers;
    readonly signal: AbortSignal;
    readonly schedule: () => void;
    readonly selection: () => Selection;
    readonly range: () => CellRange;
  },
) {
  const { root, canvas, engine, layout, sheet, headers, signal } = input;
  const link = linkRef.current;
  const sheetName = layout.info.sheetNames[sheet] ?? String(sheet);
  let snapshotController: AbortController | undefined;
  let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSnapshotKey = "";

  const persistView = () => {
    const persistence = link.annotation?.persistence;
    if (!persistence) return;
    saveSpreadsheetViewState(persistence.documentKey, {
      sheetName,
      sheetIndex: sheet,
      scrollLeft: root.scrollLeft,
      scrollTop: root.scrollTop,
      selection: input.selection(),
    });
  };

  const scheduleVisibleSnapshot = (grid: Grid) => {
    const persistence = link.annotation?.persistence;
    if (!persistence) return;
    const rowCount = Math.max(0, grid.rowOffsets.length - 1);
    const colCount = Math.max(0, grid.colOffsets.length - 1);
    if (rowCount === 0 || colCount === 0) return;
    const top = grid.rowIndices?.[0] ?? grid.startRow;
    const bottom = grid.rowIndices?.[rowCount - 1] ?? grid.startRow + rowCount - 1;
    const leftCol = grid.colIndices?.[0] ?? grid.startCol;
    const rightCol = grid.colIndices?.[colCount - 1] ?? grid.startCol + colCount - 1;
    const bounded = boundSpreadsheetCellsFetchRange(
      {
        top: Math.max(0, top),
        bottom: Math.max(top, bottom),
        left: Math.max(0, leftCol),
        right: Math.max(leftCol, rightCol),
      },
      layout.used,
    ).fetchRange;
    const snapshotKey = `${persistence.revisionKey}:${bounded.top}:${bounded.bottom}:${bounded.left}:${bounded.right}`;
    if (snapshotKey === lastSnapshotKey) return;
    if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(() => {
      snapshotTimer = undefined;
      if (signal.aborted) return;
      lastSnapshotKey = snapshotKey;
      snapshotController?.abort();
      snapshotController = new AbortController();
      void engine
        .call(
          "cells",
          { sheet, range: bounded },
          { key: "diff-snapshot", signal: snapshotController.signal },
        )
        .then((rows) => {
          if (signal.aborted) return;
          const changed = diffAndCacheSpreadsheetCells(
            persistence.documentKey,
            persistence.revisionKey,
            sheetName,
            [{ top: bounded.top, left: bounded.left, rows }],
          );
          if (changed.length > 0) link.annotation?.onDiffCells?.(changed);
        })
        .catch(() => undefined);
    }, 120);
  };

  const onScroll = () => {
    link.annotation?.onSelectionClear?.();
    persistView();
  };
  link.repaint = input.schedule;
  root.addEventListener("scroll", onScroll);

  return {
    /** After the cells are painted and before the selection: the changed-cell flash and pending annotation frames. */
    paint(context: CanvasRenderingContext2D, area: PaintArea) {
      scheduleVisibleSnapshot(area.grid);
      const cells = link.annotation?.highlightedCells ?? [];
      if (cells.length > 0) paintChangedCells(context, { ...area, cells });
      const ranges = link.annotation?.draftRanges ?? [];
      if (ranges.length > 0) paintAnnotationRanges(context, { ...area, ranges });
    },
    /** The selection moved. */
    read() {
      persistView();
      link.annotation?.onSelectionRead?.(sheet, input.range());
    },
    /** A press on the cells starts a new selection, so the old toolbar goes. */
    press() {
      link.annotation?.onSelectionClear?.();
    },
    /** A drag ended on `grid`: offer Quote / Annotate for the visible part of the selection. */
    commit(grid: Grid) {
      const onCommit = link.annotation?.onSelectionCommit;
      if (!onCommit) return;
      const selected = input.range();
      const cellRect = rangeRect(grid, selected);
      if (!cellRect || cellRect.w <= 0 || cellRect.h <= 0) return;
      const canvasRect = canvas.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      const visibleBounds = new DOMRect(
        rootRect.left + headers.width,
        rootRect.top + headers.height,
        Math.max(0, root.clientWidth - headers.width),
        Math.max(0, root.clientHeight - headers.height),
      );
      const selectionRect = new DOMRect(
        canvasRect.left + headers.width + cellRect.x,
        canvasRect.top + headers.height + cellRect.y,
        cellRect.w,
        cellRect.h,
      );
      const selectionVisible = unionVisibleAnnotationRects(visibleBounds, [selectionRect]);
      if (!selectionVisible) return;
      const { fetchRange, truncated } = boundSpreadsheetCellsFetchRange(selected, layout.used);
      onCommit({
        sheet,
        sheetName: layout.info.sheetNames[sheet] ?? "",
        range: selected,
        fetchRange,
        truncated,
        selection: selectionVisible,
        bounds: visibleBounds,
      });
    },
    dispose() {
      link.repaint = null;
      root.removeEventListener("scroll", onScroll);
      snapshotController?.abort();
      if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
    },
  };
}
