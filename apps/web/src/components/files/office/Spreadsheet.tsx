import * as Schema from "effect/Schema";
import { resolveEventKeys } from "@t3tools/shared/keybindingMatching";
import { observeResize } from "~/lib/observeResize";
import { useMessages, msg, useGT, plural, part } from "gt-react";
import { useEffectEvent, useEffect, useRef, useState, type RefObject } from "react";

import { textDirection } from "~/textDirection";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import {
  cellAtPoint,
  normalizeRange,
  rangeRect,
  selectionKeyReducer,
  extendTo,
  safeExternalHyperlink,
  parseHyperlinkLocation,
  type Selection,
  type CellAddr,
  type CellRange,
} from "@betteroffice/xlsx/headless";
import {
  boundSpreadsheetCellsFetchRange,
  formatSpreadsheetA1Range,
  unionVisibleAnnotationRects,
} from "~/components/vibeboss/filePreviewAnnotation";
import {
  diffAndCacheSpreadsheetCells,
  getSpreadsheetTrackedRanges,
  getSpreadsheetViewState,
  saveSpreadsheetViewState,
  type SpreadsheetCellBatch,
  type SpreadsheetPersistenceConfig,
} from "~/components/vibeboss/filePreviewDiffCache";
import {
  type SpreadsheetAnnotationConfig,
  SpreadsheetAnnotationLayer,
  SpreadsheetSelectionBar,
  type SpreadsheetSelectionCommit,
} from "~/components/vibeboss/SpreadsheetAnnotationLayer";
import { FileSurfaceLoading, FileSurfaceNotice } from "../fileSurfaceChrome";
import type { WorkbookView } from "../officePreviewProtocol";
import { createWorkerClient, SupersededError } from "./worker-rpc";
import type { SheetLayout, SheetMethods, SheetFrameRequest, SheetTab } from "./sheet-protocol";
import {
  coverMerges,
  contains,
  extendSelection,
  lastCell,
  selectCell,
  settleMerges,
  skipHidden,
  columnName,
} from "./sheet-cells";
import {
  paintCells,
  paintHeaders,
  paintSelection,
  shiftGrid,
  headerHeight,
  type Painted,
} from "./sheet-paint";
import { externalUrl } from "./links";
import { bufferedViewport, cachedViewport, retainCachedViewport } from "./sheet-viewport";
import { isPressMove } from "~/lib/pressPointer";

const isSupersededError = Schema.is(SupersededError);

const DIFF_HIGHLIGHT_DURATION_MS = 5_000;

function paintChangedCells(
  context: CanvasRenderingContext2D,
  input: {
    readonly grid: ReturnType<typeof shiftGrid>;
    readonly ratio: number;
    readonly headers: { readonly width: number; readonly height: number };
    readonly width: number;
    readonly height: number;
    readonly cells: readonly CellAddr[];
  },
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
  input: {
    readonly grid: ReturnType<typeof shiftGrid>;
    readonly ratio: number;
    readonly headers: { readonly width: number; readonly height: number };
    readonly width: number;
    readonly height: number;
    readonly ranges: readonly SpreadsheetDraftRangeMark[];
  },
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

interface SpreadsheetDraftRangeMark {
  readonly range: CellRange;
  readonly label: string;
}

type Client = ReturnType<typeof createWorkerClient<SheetMethods>>;
type Opened = {
  engine: Client;
  tabs: readonly SheetTab[];
  layout: SheetLayout;
  target?: CellAddr | undefined;
  selection?: Selection | undefined;
  focusGrid?: boolean | undefined;
};
export default function Spreadsheet(props: {
  bytes: ArrayBuffer;
  view: WorkbookView;
  onDetails: (text: string) => void;
  onError: (cause: unknown) => void;
  annotation?: SpreadsheetAnnotationConfig | undefined;
  /** Workbook details shown at the end of the selection bar when annotation is on. */
  details?: string | undefined;
}) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const { onError, bytes: source, onDetails, view } = props;
  const persistence = props.annotation?.persistence;
  const readPersistence = useEffectEvent(() => persistence);
  const gt = useGT();
  const [preview, setPreview] = useState<{ opened: Opened; error?: string | undefined }>();
  const [highlightedCells, setHighlightedCells] = useState<{
    readonly sheet: number;
    readonly cells: readonly CellAddr[];
  }>({ sheet: -1, cells: [] });
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectionCommit, setSelectionCommit] = useState<SpreadsheetSelectionCommit | null>(null);
  const selectionCommitSeq = useRef(0);
  const [selectionSummary, setSelectionSummary] = useState<{
    readonly sheet: number;
    readonly range: CellRange;
    readonly text: string;
  } | null>(null);
  const summaryController = useRef<AbortController | null>(null);
  const picking = useRef<AbortController | null>(null);
  const sheetView = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<{ sheet: number; selection: Selection }>(undefined);
  const flashChangedCells = useEffectEvent((sheet: number, nextCells: readonly CellAddr[]) => {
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
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear pending highlight timer when the workbook unmounts.
  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
    };
  }, []);
  // A sheet switch that stopped the worker reopens the workbook in a new one, on the sheet to show.
  const [restart, setRestart] = useState<{
    source: ArrayBuffer;
    sheet: number;
    target?: CellAddr | undefined;
    error?: string | undefined;
  }>();
  const resume = restart?.source === source ? restart : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open the workbook worker and cancel workbook and sheet requests when the source changes or unmounts.
  useEffect(() => {
    const controller = new AbortController();
    const worker = new Worker(new URL("./spreadsheet.worker.ts", import.meta.url), {
      type: "module",
    });
    const engine = createWorkerClient<SheetMethods>(worker);
    const fail = (cause: unknown) => {
      if (!controller.signal.aborted) onError(cause);
    };
    worker.addEventListener("error", fail);
    worker.addEventListener("messageerror", fail);
    const bytes = source.slice(0);
    void engine
      .call("open", { bytes, view }, { transfer: [bytes], signal: controller.signal })
      .then(async (value) => {
        if (!value) throw new Error(readMessages()(msg("This workbook has no visible sheets.")));
        let opened: Opened = { ...value, engine };
        let error = resume?.error;
        const currentPersistence = readPersistence();
        const savedView =
          !resume && currentPersistence
            ? getSpreadsheetViewState(currentPersistence.documentKey)
            : null;
        if (resume?.sheet === value.layout.info.activeSheet)
          opened = { ...opened, target: resume.target };
        else if (resume) {
          const layout = await engine
            .call("show", { sheet: resume.sheet }, { signal: controller.signal })
            .catch(() => undefined);
          if (controller.signal.aborted) return;
          if (layout) opened = { ...opened, layout, target: resume.target };
          else {
            error = readMessages()(msg("This sheet could not be opened."));
            // The new worker stopped too: reopen once more on its default sheet, which needs no switch.
            if (engine.failed()) {
              setRestart({ source, sheet: value.layout.info.activeSheet, error });
              return;
            }
          }
        } else if (savedView) {
          const matchingTab =
            value.tabs.find((tab) => tab.name === savedView.sheetName) ??
            value.tabs.find((tab) => tab.index === savedView.sheetIndex);
          if (matchingTab && matchingTab.index !== value.layout.info.activeSheet) {
            const layout = await engine
              .call("show", { sheet: matchingTab.index }, { signal: controller.signal })
              .catch(() => undefined);
            if (controller.signal.aborted) return;
            if (layout) opened = { ...opened, layout };
          }
        }
        if (controller.signal.aborted) return;
        // A reopened workbook keeps the sheet still on screen where the reader has scrolled and selected it.
        const root = sheetView.current;
        const sheet = opened.layout.info.activeSheet;
        if (resume && !opened.target && root?.dataset.sheet === `${sheet}`)
          opened = {
            ...opened,
            selection:
              selectedRef.current?.sheet === sheet ? selectedRef.current.selection : undefined,
            layout: {
              ...opened.layout,
              info: {
                ...opened.layout.info,
                initialScrollX: root.scrollLeft,
                initialScrollY: root.scrollTop,
              },
            },
          };
        else if (savedView && !opened.target) {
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
        if (currentPersistence) {
          const sheetName = opened.layout.info.sheetNames[sheet] ?? String(sheet);
          const trackedRanges = getSpreadsheetTrackedRanges(
            currentPersistence.documentKey,
            sheetName,
          );
          if (trackedRanges.length > 0) {
            const batches: SpreadsheetCellBatch[] = [];
            for (const tracked of trackedRanges) {
              const bounded = boundSpreadsheetCellsFetchRange(
                tracked,
                opened.layout.used,
              ).fetchRange;
              const rows = await engine
                .call("cells", { sheet, range: bounded }, { signal: controller.signal })
                .catch(() => null);
              if (controller.signal.aborted) return;
              if (rows) batches.push({ top: bounded.top, left: bounded.left, rows });
            }
            if (batches.length > 0) {
              const changed = diffAndCacheSpreadsheetCells(
                currentPersistence.documentKey,
                currentPersistence.revisionKey,
                sheetName,
                batches,
              );
              if (changed.length > 0) {
                flashChangedCells(sheet, changed);
              }
            }
          }
        }
        const focusGrid = opened.target !== undefined && root?.ownerDocument.activeElement === root;
        setPreview({ opened: { ...opened, focusGrid }, error });
        onDetails(
          readMessages()(
            msg`${plural(
              { count: value.tabs.length },
              {
                one: part`${{ count: value.tabs.length }} sheet`,
                other: part`${{ count: value.tabs.length }} sheets`,
              },
            )}`,
          ),
        );
      })
      .catch(fail);
    return () => {
      controller.abort();
      picking.current?.abort();
      engine.close();
    };
  }, [source, view, onDetails, onError, resume]);
  const show = (sheet: number, target?: CellAddr) => {
    if (!preview) return;
    setSelectionCommit(null);
    const { opened } = preview;
    picking.current?.abort();
    // The previous reply may have queued a state update that React has yet to commit.
    setPreview(preview);
    // A stopped worker is being replaced: the latest selection, the shown sheet too, is where it reopens.
    if (opened.engine.failed()) {
      setRestart({ source, sheet, target });
      return;
    }
    if (sheet === opened.layout.info.activeSheet) return;
    const controller = new AbortController();
    picking.current = controller;
    void opened.engine
      .call("show", { sheet }, { signal: controller.signal })
      .then((layout) => {
        if (!controller.signal.aborted) {
          const root = sheetView.current;
          const focusGrid = target !== undefined && root?.ownerDocument.activeElement === root;
          if (persistence) {
            const nextName = layout.info.sheetNames[layout.info.activeSheet] ?? String(sheet);
            saveSpreadsheetViewState(persistence.documentKey, {
              sheetName: nextName,
              sheetIndex: layout.info.activeSheet,
              scrollLeft: layout.info.initialScrollX,
              scrollTop: layout.info.initialScrollY,
            });
          }
          setPreview({ opened: { ...opened, layout, target, selection: undefined, focusGrid } });
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        const error = m(msg("This sheet could not be opened."));
        setPreview({ opened, error });
        if (opened.engine.failed())
          setRestart({ source, sheet: opened.layout.info.activeSheet, error });
      });
  };
  if (!preview) return <FileSurfaceLoading />;
  const { opened, error } = preview;
  const activeSheet = opened.layout.info.activeSheet;
  const activeSheetName = opened.layout.info.sheetNames[activeSheet] ?? "";
  const summary = selectionSummary?.sheet === activeSheet ? selectionSummary : null;
  const draftMarks = (props.annotation?.draftRanges ?? [])
    .filter((draft) => draft.sheetName === activeSheetName)
    .map((draft, index) => ({
      range: draft.range,
      label: m(msg`Annotation ${{ number: String(index + 1) }}`),
    }));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {props.annotation ? (
        <SpreadsheetSelectionBar
          rangeLabel={summary ? formatSpreadsheetA1Range(summary.range) : "A1"}
          text={
            summary
              ? `${activeSheetName ? `${activeSheetName}!` : ""}${formatSpreadsheetA1Range(summary.range)}${summary.text ? ` · ${summary.text}` : ""}`
              : gt`Click or drag cells to quote them or add an annotation`
          }
          details={props.details}
        />
      ) : null}
      {error ? <FileSurfaceNotice>{error}</FileSurfaceNotice> : null}
      <SpreadsheetGrid
        key={opened.layout.info.activeSheet}
        scroller={sheetView}
        engine={opened.engine}
        layout={opened.layout}
        initialCell={opened.target}
        initialSelection={opened.selection}
        initialFocus={opened.focusGrid}
        selectedRef={selectedRef}
        onNavigate={(name, cell) => {
          const tab = opened.tabs.find((tab) => tab.name.toLowerCase() === name.toLowerCase());
          if (tab) show(tab.index, cell);
        }}
        onSelectionCommit={
          props.annotation
            ? (commit) => {
                selectionCommitSeq.current += 1;
                setSelectionCommit({ ...commit, id: selectionCommitSeq.current });
              }
            : undefined
        }
        onSelectionClear={props.annotation ? () => setSelectionCommit(null) : undefined}
        onSelectionRead={
          props.annotation
            ? (sheet, range) => {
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
                void opened.engine
                  .call(
                    "cells",
                    {
                      sheet,
                      range: {
                        top: range.top,
                        left: range.left,
                        bottom: range.top,
                        right: range.left,
                      },
                    },
                    { key: "selection-summary", signal: controller.signal },
                  )
                  .then((rows) => {
                    if (controller.signal.aborted) return;
                    const text = rows[0]?.[0] ?? "";
                    setSelectionSummary((current) =>
                      current?.sheet === sheet && current.range === range
                        ? { ...current, text }
                        : current,
                    );
                  })
                  .catch(() => undefined);
              }
            : undefined
        }
        draftRanges={draftMarks.length > 0 ? draftMarks : undefined}
        persistence={persistence}
        highlightedCells={
          highlightedCells.sheet === opened.layout.info.activeSheet
            ? highlightedCells.cells
            : undefined
        }
        onDiffCells={
          persistence
            ? (cells) => flashChangedCells(opened.layout.info.activeSheet, cells)
            : undefined
        }
      />
      <SpreadsheetAnnotationLayer
        annotation={props.annotation}
        engine={opened.engine}
        commit={selectionCommit}
        onClear={() => setSelectionCommit(null)}
      />
      <div
        role="tablist"
        aria-label={gt`Sheets`}
        className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-t border-border px-2"
        onKeyDown={(event) => {
          if (
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          )
            return;
          // Focus moves before the worker confirms the selected sheet.
          const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
          const current = Array.from(buttons).findIndex((button) => button === event.target);
          const next =
            event.key === "ArrowRight"
              ? (current + 1) % opened.tabs.length
              : event.key === "ArrowLeft"
                ? (current + opened.tabs.length - 1) % opened.tabs.length
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? opened.tabs.length - 1
                    : -1;
          if (next < 0) return;
          event.preventDefault();
          const tab = opened.tabs[next];
          if (tab) show(tab.index);
          buttons[next]?.focus();
        }}
      >
        {opened.tabs.map((tab) => (
          <button
            key={tab.index}
            type="button"
            role="tab"
            aria-selected={tab.index === opened.layout.info.activeSheet}
            tabIndex={tab.index === opened.layout.info.activeSheet ? 0 : -1}
            onClick={() => show(tab.index)}
            dir={textDirection(tab.name)}
            className="h-7 shrink-0 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-accent aria-selected:bg-accent aria-selected:text-foreground forced-colors:aria-selected:outline-2 forced-colors:aria-selected:outline-solid forced-colors:aria-selected:-outline-offset-2 forced-colors:aria-selected:focus-visible:outline-4 forced-colors:aria-selected:focus-visible:-outline-offset-4"
          >
            {tab.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function SpreadsheetGrid(props: {
  scroller: RefObject<HTMLDivElement | null>;
  engine: Client;
  layout: SheetLayout;
  initialCell: CellAddr | undefined;
  initialSelection: Selection | undefined;
  initialFocus: boolean | undefined;
  selectedRef: RefObject<{ sheet: number; selection: Selection } | undefined>;
  onNavigate: (sheet: string, cell: CellAddr) => void;
  onSelectionCommit?: ((commit: Omit<SpreadsheetSelectionCommit, "id">) => void) | undefined;
  onSelectionClear?: (() => void) | undefined;
  onSelectionRead?: ((sheet: number, range: CellRange) => void) | undefined;
  draftRanges?: readonly SpreadsheetDraftRangeMark[] | undefined;
  persistence?: SpreadsheetPersistenceConfig | undefined;
  highlightedCells?: readonly CellAddr[] | undefined;
  onDiffCells?: ((cells: readonly CellAddr[]) => void) | undefined;
}) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const {
    onNavigate,
    onSelectionCommit,
    onSelectionClear,
    onSelectionRead,
    draftRanges,
    persistence,
    highlightedCells,
    onDiffCells,
    layout,
    engine,
    initialCell,
    initialSelection,
    initialFocus,
    selectedRef,
    scroller,
  } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const columnHeaderBand = useRef<HTMLDivElement>(null);
  const rowHeaderBand = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState("");
  const [reader, setReader] = useState<{ row: number; col: number; text: string }[]>([]);
  const [active, setActive] = useState({ row: 0, col: 0 });
  const navigate = useRef(onNavigate);
  const selectionCommitRef = useRef(onSelectionCommit);
  const selectionClearRef = useRef(onSelectionClear);
  const selectionReadRef = useRef(onSelectionRead);
  const draftRangesRef = useRef<readonly SpreadsheetDraftRangeMark[]>(draftRanges ?? []);
  const persistenceRef = useRef(persistence);
  const highlightedCellsRef = useRef<readonly CellAddr[]>(highlightedCells ?? []);
  const onDiffCellsRef = useRef(onDiffCells);
  const repaintRef = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the installed native pointer listener calling the latest navigation, annotation, and diff highlight callbacks without restarting the canvas engine.
  useEffect(() => {
    navigate.current = onNavigate;
    selectionCommitRef.current = onSelectionCommit;
    selectionClearRef.current = onSelectionClear;
    selectionReadRef.current = onSelectionRead;
    persistenceRef.current = persistence;
    onDiffCellsRef.current = onDiffCells;
    highlightedCellsRef.current = highlightedCells ?? [];
    draftRangesRef.current = draftRanges ?? [];
    repaintRef.current?.();
  }, [
    onNavigate,
    onSelectionCommit,
    onSelectionClear,
    onSelectionRead,
    persistence,
    onDiffCells,
    highlightedCells,
    draftRanges,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own canvas painting, worker requests, resize observation, and native scroll, keyboard, and pointer listeners for this sheet.
  useEffect(() => {
    const root = scroller.current;
    const target = canvas.current;
    const space = spacer.current;
    const columns = columnHeaderBand.current;
    const rows = rowHeaderBand.current;
    if (!root || !target || !space || !columns || !rows) return;
    const context = target.getContext("2d");
    if (!context) return;
    const controller = new AbortController();
    let info = layout.info;
    let chartWidth = layout.chartWidth;
    let chartHeight = layout.chartHeight;
    const sheet = info.activeSheet;
    const frozen = { rows: info.frozenRows, cols: info.frozenCols };
    const headers = { width: 44, height: headerHeight };
    let painted: Painted | undefined;
    let grid: ReturnType<typeof shiftGrid> | undefined;
    let raf = 0;
    let requested = "";
    let sent = 0;
    let received = 0;
    let drag = false;
    let resizing:
      | {
          axis: "row" | "column";
          pointerId: number;
          pointerType: string;
          index: number;
          start: number;
          edge: number;
          delta: number;
        }
      | undefined;
    let resizingPending = false;
    let header: "row" | "column" | "all" | undefined;
    let pressed: { row: number; col: number } | undefined;
    let end: { x: number; y: number } | undefined;
    let left = info.initialScrollX;
    let top = info.initialScrollY;
    let drawn = { x: left, y: top };
    let reachX = 0;
    let reachY = 0;
    let readController: AbortController | undefined;
    let revealController: AbortController | undefined;
    let snapshotController: AbortController | undefined;
    let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
    let lastSnapshotKey = "";
    const sheetName = info.sheetNames[sheet] ?? String(sheet);
    const persistView = () => {
      const currentPersistence = persistenceRef.current;
      if (!currentPersistence) return;
      saveSpreadsheetViewState(currentPersistence.documentKey, {
        sheetName,
        sheetIndex: sheet,
        scrollLeft: root.scrollLeft,
        scrollTop: root.scrollTop,
        selection,
      });
    };
    const scheduleVisibleSnapshot = (currentGrid: ReturnType<typeof shiftGrid>) => {
      const currentPersistence = persistenceRef.current;
      if (!currentPersistence) return;
      const rowCount = Math.max(0, currentGrid.rowOffsets.length - 1);
      const colCount = Math.max(0, currentGrid.colOffsets.length - 1);
      if (rowCount === 0 || colCount === 0) return;
      const top = currentGrid.rowIndices?.[0] ?? currentGrid.startRow;
      const bottom = currentGrid.rowIndices?.[rowCount - 1] ?? currentGrid.startRow + rowCount - 1;
      const leftCol = currentGrid.colIndices?.[0] ?? currentGrid.startCol;
      const rightCol =
        currentGrid.colIndices?.[colCount - 1] ?? currentGrid.startCol + colCount - 1;
      const bounded = boundSpreadsheetCellsFetchRange(
        {
          top: Math.max(0, top),
          bottom: Math.max(top, bottom),
          left: Math.max(0, leftCol),
          right: Math.max(leftCol, rightCol),
        },
        layout.used,
      ).fetchRange;
      const snapshotKey = `${currentPersistence.revisionKey}:${bounded.top}:${bounded.bottom}:${bounded.left}:${bounded.right}`;
      if (snapshotKey === lastSnapshotKey) return;
      if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
      snapshotTimer = setTimeout(() => {
        snapshotTimer = undefined;
        if (controller.signal.aborted) return;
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
            if (controller.signal.aborted) return;
            const changed = diffAndCacheSpreadsheetCells(
              currentPersistence.documentKey,
              currentPersistence.revisionKey,
              sheetName,
              [{ top: bounded.top, left: bounded.left, rows }],
            );
            if (changed.length > 0) onDiffCellsRef.current?.(changed);
          })
          .catch(() => undefined);
      }, 120);
    };
    const at = (cell: CellAddr) => selectCell(cell, layout.merges, layout.hidden);
    let selection = initialCell ? at(initialCell) : (initialSelection ?? at({ row: 0, col: 0 }));
    const range = () => coverMerges(normalizeRange(selection), layout.merges);
    const extend = (from: Selection, cell: CellAddr) => extendSelection(from, cell, layout.merges);
    const schedule = () => {
      if (raf || controller.signal.aborted) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        paint();
      });
    };
    repaintRef.current = schedule;
    const resizeArea = () => {
      const width = Math.min(
        (end?.x ?? Infinity) + (painted?.frame.frozen.width ?? 0),
        Math.max(info.contentWidth, chartWidth, reachX, left + root.clientWidth) + root.clientWidth,
      );
      const height = Math.min(
        (end?.y ?? Infinity) + (painted?.frame.frozen.height ?? 0),
        Math.max(info.contentHeight, chartHeight, reachY, top + root.clientHeight) +
          root.clientHeight,
      );
      space.style.width = `${headers.width + width}px`;
      space.style.height = `${headers.height + height}px`;
    };
    const paint = () => {
      const ratio = window.devicePixelRatio || 1;
      const width = root.clientWidth;
      const height = root.clientHeight;
      const size = { width: width - headers.width, height: height - headers.height };
      if (size.width <= 0 || size.height <= 0) return;
      columns.style.width = `${size.width}px`;
      rows.style.height = `${size.height}px`;
      left = root.scrollLeft;
      top = root.scrollTop;
      resizeArea();
      const viewport = { x: left, y: top, ...size };
      drawn = painted ? cachedViewport(painted.frame.viewport, viewport) : viewport;
      const input: SheetFrameRequest = {
        sheet,
        x: left,
        y: top,
        ...size,
        ratio,
        offset: { x: 0, y: 0 },
        wider: bufferedViewport(viewport),
      };
      const key = JSON.stringify(input);
      const needsFrame =
        !painted ||
        requested === "" ||
        drawn.x !== left ||
        drawn.y !== top ||
        painted.request.width !== size.width ||
        painted.request.height !== size.height ||
        painted.request.ratio !== ratio;
      if (needsFrame && key !== requested) {
        requested = key;
        sent += 1;
        const order = sent;
        void engine
          .call("frame", input, { key: "frame", signal: controller.signal })
          .then((reply) => {
            if (order < received || controller.signal.aborted) {
              reply?.bitmap.close();
              return;
            }
            received = order;
            if (!reply) {
              if (requested === key) requested = "";
              setNotice(
                readMessages()(
                  msg("These cells could not be drawn. Try scrolling to another area."),
                ),
              );
              return;
            }
            if (
              painted &&
              retainCachedViewport(painted.frame.viewport, reply.viewport, {
                x: root.scrollLeft,
                y: root.scrollTop,
                width: root.clientWidth - headers.width,
                height: root.clientHeight - headers.height,
              })
            ) {
              reply.bitmap.close();
              if (requested === key) requested = JSON.stringify(painted.request);
              return;
            }
            setNotice("");
            painted?.frame.bitmap.close();
            painted = { request: input, frame: reply };
            end = reply.end;
            schedule();
          })
          .catch((cause: unknown) => {
            if (!isSupersededError(cause) && !controller.signal.aborted) {
              if (requested === key) requested = "";
              setNotice(readMessages()(msg("These cells could not be drawn.")));
            }
          });
      }
      if (
        target.width !== Math.round(width * ratio) ||
        target.height !== Math.round(height * ratio)
      ) {
        target.width = Math.round(width * ratio);
        target.height = Math.round(height * ratio);
        target.style.width = `${width}px`;
        target.style.height = `${height}px`;
      }
      if (!painted) {
        context.fillStyle = "#fff";
        context.fillRect(0, 0, target.width, target.height);
        return;
      }
      paintCells(context, painted, { ratio, headers, ...drawn, ...size });
      grid =
        painted.frame.grid &&
        shiftGrid(painted.frame.grid, frozen, painted.frame.frozen, {
          x: painted.frame.viewport.x - drawn.x,
          y: painted.frame.viewport.y - drawn.y,
        });
      if (!grid) return;
      scheduleVisibleSnapshot(grid);
      if (highlightedCellsRef.current.length > 0) {
        paintChangedCells(context, {
          grid,
          ratio,
          headers,
          ...size,
          cells: highlightedCellsRef.current,
        });
      }
      if (draftRangesRef.current.length > 0) {
        paintAnnotationRanges(context, {
          grid,
          ratio,
          headers,
          ...size,
          ranges: draftRangesRef.current,
        });
      }
      const anchor = selection.anchor;
      paintSelection(context, {
        grid,
        ratio,
        headers,
        ...size,
        range: range(),
        active: coverMerges(
          { top: anchor.row, left: anchor.col, bottom: anchor.row, right: anchor.col },
          layout.merges,
        ),
      });
      paintHeaders(context, { grid, ratio, headers, width, height, selected: range() });
      if (resizing) {
        const edge = resizing.edge + resizing.delta;
        context.save();
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.strokeStyle = "#217346";
        context.lineWidth = 1;
        context.setLineDash([4, 3]);
        context.beginPath();
        if (resizing.axis === "column") {
          context.moveTo(edge + headers.width, 0);
          context.lineTo(edge + headers.width, height);
        } else {
          context.moveTo(0, edge + headers.height);
          context.lineTo(width, edge + headers.height);
        }
        context.stroke();
        context.restore();
      }
    };
    const read = () => {
      selectedRef.current = { sheet, selection };
      persistView();
      selectionReadRef.current?.(sheet, range());
      const focus = selection.focus;
      setActive(focus);
      readController?.abort();
      readController = new AbortController();
      const top = Math.max(0, focus.row - 5);
      const left = Math.max(0, focus.col - 3);
      const readerRange = {
        top,
        left,
        bottom: Math.min(lastCell.row, top + 10),
        right: Math.min(lastCell.col, left + 6),
      };
      void engine
        .call(
          "cells",
          { sheet, range: readerRange },
          { key: "reader", signal: readController.signal },
        )
        .then((rows) => {
          if (!controller.signal.aborted)
            setReader(
              rows.flatMap((row, r) =>
                row.map((text, c) => ({ row: top + r, col: left + c, text })),
              ),
            );
        })
        .catch(() => undefined);
    };
    const select = (next: Selection) => {
      // A newer selection replaces any jump still waiting for its cell position.
      revealController?.abort();
      selection = next;
      read();
      schedule();
    };
    const reveal = () => {
      const cell = selection.focus;
      const revealing = new AbortController();
      revealController = revealing;
      void engine
        .call("position", { sheet, cell }, { key: "position", signal: revealing.signal })
        .then((position) => {
          if (!position || revealing.signal.aborted) return;
          const panes = painted?.frame.frozen ?? { width: 0, height: 0 };
          const place = (start: number, next: number, current: number, visible: number) =>
            start < current ? start : next > current + visible ? next - visible : current;
          const x =
            cell.col < info.frozenCols
              ? left
              : place(
                  position.start.x,
                  position.next.x,
                  left,
                  root.clientWidth - headers.width - panes.width,
                );
          const y =
            cell.row < info.frozenRows
              ? top
              : place(
                  position.start.y,
                  position.next.y,
                  top,
                  root.clientHeight - headers.height - panes.height,
                );
          reachX = Math.max(reachX, x + root.clientWidth);
          reachY = Math.max(reachY, y + root.clientHeight);
          resizeArea();
          root.scrollTo({ left: Math.max(0, x), top: Math.max(0, y) });
          schedule();
        })
        .catch(() => undefined);
    };
    const hit = (event: PointerEvent) => {
      if (!grid) return;
      const rect = target.getBoundingClientRect();
      const x = event.clientX - rect.left - headers.width;
      const y = event.clientY - rect.top - headers.height;
      const frame = painted?.frame;
      if (
        frame &&
        ((x >= frame.frozen.width && x < frame.frozen.width + frame.viewport.x - drawn.x) ||
          (y >= frame.frozen.height && y < frame.frozen.height + frame.viewport.y - drawn.y))
      )
        return;
      const cell = cellAtPoint(
        grid,
        Math.max(0, Math.min(x, root.clientWidth - headers.width - 1)),
        Math.max(0, Math.min(y, root.clientHeight - headers.height - 1)),
      );
      return cell ? { cell, x, y } : undefined;
    };
    const resizeHit = (event: PointerEvent) => {
      if (!grid || resizingPending) return;
      const rect = target.getBoundingClientRect();
      const x = event.clientX - rect.left - headers.width;
      const y = event.clientY - rect.top - headers.height;
      const axis: "row" | "column" | undefined =
        x >= 0 && y < 0 ? "column" : y >= 0 && x < 0 ? "row" : undefined;
      if (!axis) return;
      const offsets = axis === "column" ? grid.colOffsets : grid.rowOffsets;
      const indices = axis === "column" ? grid.colIndices : grid.rowIndices;
      const start = axis === "column" ? grid.startCol : grid.startRow;
      const point = axis === "column" ? x : y;
      for (let i = 1; i < offsets.length; i++) {
        const edge = offsets[i]!;
        const size = edge - offsets[i - 1]!;
        if (edge > 0 && size > 0 && Math.abs(point - edge) <= 4)
          return {
            axis,
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            index: indices?.[i - 1] ?? start + i - 1,
            start: axis === "column" ? event.clientX : event.clientY,
            delta: 0,
            edge,
          } satisfies NonNullable<typeof resizing>;
      }
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || resizingPending || resizing) return;
      const rect = target.getBoundingClientRect();
      // Native scrollbars sit outside the client box; their presses belong to the browser.
      if (
        event.clientX >= rect.left + root.clientWidth ||
        event.clientY >= rect.top + root.clientHeight
      )
        return;
      const track = resizeHit(event);
      if (track) {
        event.preventDefault();
        root.focus({ preventScroll: true });
        root.setPointerCapture(event.pointerId);
        resizing = track;
        pressed = undefined;
        schedule();
        return;
      }
      const found = hit(event);
      if (!found) return;
      selectionClearRef.current?.();
      root.focus({ preventScroll: true });
      root.setPointerCapture(event.pointerId);
      drag = true;
      header = found.x < 0 ? (found.y < 0 ? "all" : "row") : found.y < 0 ? "column" : undefined;
      pressed = header || event.shiftKey ? undefined : found.cell;
      if (found.x < 0 && found.y < 0)
        select({ anchor: { row: lastCell.row, col: lastCell.col }, focus: { row: 0, col: 0 } });
      else if (found.x < 0)
        select({
          anchor: { row: found.cell.row, col: lastCell.col },
          focus: { row: found.cell.row, col: 0 },
        });
      else if (found.y < 0)
        select({
          anchor: { row: lastCell.row, col: found.cell.col },
          focus: { row: 0, col: found.cell.col },
        });
      else select(event.shiftKey ? extend(selection, found.cell) : at(found.cell));
    };
    const pointerMove = (event: PointerEvent) => {
      if (resizing) {
        if (!isPressMove(resizing, event)) return;
        const point = resizing.axis === "column" ? event.clientX : event.clientY;
        resizing.delta = Math.round(point - resizing.start);
        schedule();
        return;
      }
      const hovered = resizeHit(event);
      root.style.cursor = hovered ? (hovered.axis === "column" ? "col-resize" : "row-resize") : "";
      if (!drag) return;
      const found = hit(event);
      if (found && header !== "all")
        select(
          (header ? extendTo : extend)(selection, {
            row: header === "column" ? 0 : found.cell.row,
            col: header === "row" ? 0 : found.cell.col,
          }),
        );
    };
    const followLink = (selected: CellAddr) => {
      const merge = layout.merges.find((item) => contains(item, selected));
      const cell = merge ? { row: merge.top, col: merge.left } : selected;
      // A keyboard selection can be off the painted frame or ahead of its repaint,
      // so fall back to the sheet's metadata.
      const link =
        painted?.frame.hyperlinks.find((item) => contains(item, cell)) ??
        layout.hyperlinks.find((item) => contains(item, cell));
      if (!link) return;
      const url = safeExternalHyperlink(link);
      const safe = url && externalUrl(url);
      if (safe) {
        window.open(safe, "_blank", "noopener,noreferrer");
        return true;
      }
      const internal =
        link.location && parseHyperlinkLocation(link.location, info.sheetNames[sheet] ?? "");
      if (!internal) return;
      if (internal.sheetName.toLowerCase() !== (info.sheetNames[sheet] ?? "").toLowerCase())
        navigate.current(internal.sheetName, { row: internal.row, col: internal.col });
      else {
        select(at({ row: internal.row, col: internal.col }));
        reveal();
      }
      return true;
    };
    const pointerUp = (event: PointerEvent) => {
      if (resizing) {
        if (event.pointerId !== resizing.pointerId) return;
        const track = resizing;
        resizing = undefined;
        root.style.cursor = "";
        root.releasePointerCapture(event.pointerId);
        schedule();
        if (track.delta === 0) return;
        resizingPending = true;
        setNotice(readMessages()(msg("Resizing preview...")));
        void engine
          .call(
            "resize",
            { sheet, axis: track.axis, index: track.index, delta: track.delta },
            { signal: controller.signal },
          )
          .then((nextLayout) => {
            if (controller.signal.aborted) return;
            info = nextLayout.info;
            chartWidth = nextLayout.chartWidth;
            chartHeight = nextLayout.chartHeight;
            painted?.frame.bitmap.close();
            painted = undefined;
            grid = undefined;
            sent += 1;
            received = sent;
            requested = "";
            end = undefined;
            schedule();
          })
          .catch(() => {
            if (!controller.signal.aborted)
              setNotice(readMessages()(msg("This row or column could not be resized.")));
          })
          .finally(() => {
            resizingPending = false;
          });
        return;
      }
      const wasDragging = drag;
      drag = false;
      const start = pressed;
      pressed = undefined;
      const found = hit(event);
      const followed =
        found && start && found.cell.row === start.row && found.cell.col === start.col
          ? followLink(found.cell)
          : false;
      if (wasDragging && !followed && grid && selectionCommitRef.current) {
        const selected = range();
        const cellRect = rangeRect(grid, selected);
        if (cellRect && cellRect.w > 0 && cellRect.h > 0) {
          const canvasRect = target.getBoundingClientRect();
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
          if (selectionVisible) {
            const { fetchRange, truncated } = boundSpreadsheetCellsFetchRange(
              selected,
              layout.used,
            );
            selectionCommitRef.current({
              sheet,
              sheetName: info.sheetNames[sheet] ?? "",
              range: selected,
              fetchRange,
              truncated,
              selection: selectionVisible,
              bounds: visibleBounds,
            });
          }
        }
      }
    };
    const copy = () => {
      const used = layout.used;
      const selected = range();
      const clipped = {
        ...selected,
        bottom: Math.min(selected.bottom, Math.max(selected.top, used?.bottom ?? 0)),
        right: Math.min(selected.right, Math.max(selected.left, used?.right ?? 0)),
      };
      if ((clipped.bottom - clipped.top + 1) * (clipped.right - clipped.left + 1) > 200_000) {
        setNotice(readMessages()(msg("Select fewer than 200,000 cells to copy.")));
        return;
      }
      void engine
        .call("copy", { sheet, range: clipped }, { signal: controller.signal })
        .then((text) => {
          if (text === undefined) throw new Error("No cells");
          return writeTextToClipboard(text);
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setNotice(readMessages()(msg("The selected cells could not be copied.")));
        });
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && (resizing || event.repeat)) {
        event.preventDefault();
        event.stopPropagation();
        if (!resizing) return;
        root.releasePointerCapture(resizing.pointerId);
        resizing = undefined;
        root.style.cursor = "";
        schedule();
        return;
      }
      if (event.key === "Tab" || event.altKey || event.isComposing) return;
      const command = event.ctrlKey || event.metaKey;
      if (
        event.key === "Enter" &&
        !command &&
        !event.shiftKey &&
        !event.repeat &&
        selection.anchor.row === selection.focus.row &&
        selection.anchor.col === selection.focus.col &&
        followLink(selection.focus)
      ) {
        event.preventDefault();
        return;
      }
      if (command && !event.shiftKey && resolveEventKeys(event).has("c")) {
        event.preventDefault();
        copy();
        return;
      }
      const limits = {
        rows: Math.max((layout.used?.bottom ?? 0) + 1, selection.focus.row + 1),
        cols: Math.max((layout.used?.right ?? 0) + 1, selection.focus.col + 1),
        rowsPerPage: Math.max(1, Math.floor((root.clientHeight - headerHeight) / 20)),
      };
      const action = selectionKeyReducer(selection, event, limits);
      if (action.type !== "move") return;
      event.preventDefault();
      const jump =
        command && event.key !== "Enter" && event.key !== "PageDown" && event.key !== "PageUp";
      select(
        skipHidden(
          selection.focus,
          settleMerges(selection, action.selection, layout.merges, layout.hidden, !jump),
          layout.hidden,
          layout.merges,
          jump ? { row: limits.rows - 1, col: limits.cols - 1 } : undefined,
        ),
      );
      reveal();
    };
    const cancel = (event: PointerEvent) => {
      if (resizing && event.pointerId !== resizing.pointerId) return;
      drag = false;
      pressed = undefined;
      resizing = undefined;
      root.style.cursor = "";
      schedule();
    };
    const leave = () => {
      if (!drag && !resizing) root.style.cursor = "";
    };
    const onScroll = () => {
      selectionClearRef.current?.();
      persistView();
      schedule();
    };
    root.addEventListener("scroll", onScroll);
    root.addEventListener("keydown", key);
    root.addEventListener("pointerdown", pointerDown);
    root.addEventListener("pointermove", pointerMove);
    root.addEventListener("pointerup", pointerUp);
    root.addEventListener("pointercancel", cancel);
    root.addEventListener("lostpointercapture", cancel);
    root.addEventListener("pointerleave", leave);
    const unobserve = observeResize(root, schedule);
    window.addEventListener("resize", schedule);
    resizeArea();
    root.scrollTo({ left, top });
    if (initialCell) reveal();
    if (initialFocus) root.focus({ preventScroll: true });
    read();
    schedule();
    return () => {
      repaintRef.current = null;
      controller.abort();
      readController?.abort();
      revealController?.abort();
      snapshotController?.abort();
      if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
      cancelAnimationFrame(raf);
      unobserve();
      window.removeEventListener("resize", schedule);
      painted?.frame.bitmap.close();
      root.removeEventListener("scroll", onScroll);
      root.removeEventListener("keydown", key);
      root.removeEventListener("pointerdown", pointerDown);
      root.removeEventListener("pointermove", pointerMove);
      root.removeEventListener("pointerup", pointerUp);
      root.removeEventListener("pointercancel", cancel);
      root.removeEventListener("lostpointercapture", cancel);
      root.removeEventListener("pointerleave", leave);
    };
  }, [engine, layout, initialCell, initialSelection, initialFocus, selectedRef, scroller]);
  return (
    <div className="relative flex min-h-0 flex-1">
      <div
        ref={scroller}
        dir="ltr"
        tabIndex={0}
        aria-keyshortcuts="Space Shift+Space"
        role="grid"
        aria-label={layout.info.sheetNames[layout.info.activeSheet]}
        data-sheet={layout.info.activeSheet}
        data-highlighted-cells={highlightedCells?.length ? highlightedCells.length : undefined}
        aria-readonly="true"
        aria-multiselectable="true"
        aria-rowcount={lastCell.row + 1}
        aria-colcount={lastCell.col + 1}
        aria-activedescendant={`office-cell-${active.row}-${active.col}`}
        // The sheet is white in every theme, so its scrollbars keep the light theme's thumb.
        className="relative min-h-0 min-w-0 flex-1 select-none overflow-auto bg-white scheme-light outline-none [--app-scrollbar-thumb-hover:rgb(191_191_191)] [--app-scrollbar-thumb:rgb(217_217_217)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div
          ref={spacer}
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0"
        />
        <div aria-hidden="true" className="sticky left-0 top-0 h-0 w-0">
          <canvas ref={canvas} className="absolute left-0 top-0 block" />
          <div ref={columnHeaderBand} className="absolute left-11 top-0 h-5 touch-none" />
          <div ref={rowHeaderBand} className="absolute left-0 top-5 w-11 touch-none" />
        </div>
        <div className="sr-only">
          {[...new Set(reader.map((cell) => cell.row))].map((row) => (
            <div key={row} role="row" aria-rowindex={row + 1}>
              {reader
                .filter((cell) => cell.row === row)
                .map((cell) => (
                  <span
                    key={cell.col}
                    role="gridcell"
                    id={`office-cell-${cell.row}-${cell.col}`}
                    aria-colindex={cell.col + 1}
                    aria-label={`${columnName(cell.col)}${cell.row + 1}`}
                  >
                    {cell.text}
                  </span>
                ))}
            </div>
          ))}
        </div>
      </div>
      {notice ? (
        <div
          role="status"
          className="absolute inset-x-3 bottom-3 rounded-md bg-background p-2 text-xs text-foreground shadow-md"
        >
          {notice}
        </div>
      ) : null}
    </div>
  );
}
