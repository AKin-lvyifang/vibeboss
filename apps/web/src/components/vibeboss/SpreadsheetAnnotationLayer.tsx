import { useGT } from "gt-react";
import { ScanIcon } from "lucide-react";
import type { CellRange } from "@betteroffice/xlsx/headless";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { nextFileCommentId } from "~/components/files/fileCommentAnnotations";
import type { SheetMethods } from "~/components/files/office/sheet-protocol";
import type { createWorkerClient } from "~/components/files/office/worker-rpc";
import { useOwnerWindow } from "~/lib/ownerWindow";
import type { ReviewCommentContext } from "~/reviewCommentContext";

import {
  type FileAnnotationAnchor,
  FileAnnotationPopover,
  FileAnnotationToolbar,
} from "./FileAnnotationOverlay";
import {
  buildSpreadsheetReviewComment,
  type FileAnnotationRect,
  type SpreadsheetDraftRange,
  formatSpreadsheetRangeLabel,
  summarizeSpreadsheetRowsForPopover,
} from "./filePreviewAnnotation";
import {
  diffAndCacheSpreadsheetCells,
  recordSpreadsheetAnnotatedRange,
  type SpreadsheetPersistenceConfig,
} from "./filePreviewDiffCache";

type SheetEngineClient = ReturnType<typeof createWorkerClient<SheetMethods>>;

export interface SpreadsheetAnnotationConfig {
  readonly filePath: string;
  readonly active?: boolean | undefined;
  readonly persistence?: SpreadsheetPersistenceConfig | undefined;
  readonly onAddReviewComment: (comment: ReviewCommentContext) => void;
  /** Pending composer annotations on this workbook, drawn as numbered dashed frames. */
  readonly draftRanges?: ReadonlyArray<SpreadsheetDraftRange> | undefined;
}

export interface SpreadsheetSelectionCommit {
  readonly id: number;
  readonly sheet: number;
  readonly sheetName: string;
  readonly range: CellRange;
  readonly fetchRange: CellRange;
  readonly truncated: boolean;
  /** The selected cells in viewport coordinates, clipped to the visible grid. */
  readonly selection: FileAnnotationRect;
  readonly bounds: FileAnnotationRect;
}

interface PendingSpreadsheetComment {
  readonly commit: SpreadsheetSelectionCommit;
  readonly rows: readonly (readonly string[])[];
  readonly anchor: FileAnnotationAnchor;
}

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).at(-1) || filePath;
}

export function SpreadsheetAnnotationLayer(props: {
  readonly annotation: SpreadsheetAnnotationConfig | undefined;
  readonly engine: SheetEngineClient;
  readonly commit: SpreadsheetSelectionCommit | null;
  readonly onClear: () => void;
}) {
  const view = useOwnerWindow();
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [pendingComment, setPendingComment] = useState<PendingSpreadsheetComment | null>(null);
  const [loadedCells, setLoadedCells] = useState<{
    readonly commitId: number;
    readonly rows: readonly (readonly string[])[];
  } | null>(null);
  const activeFetchRef = useRef<{
    readonly commitId: number;
    /** Null when the read failed or a newer selection's read replaced it in the worker queue. */
    readonly promise: Promise<readonly (readonly string[])[] | null>;
  } | null>(null);

  const active = props.annotation !== undefined && props.annotation.active !== false;
  const commit = active ? props.commit : null;

  if (!active && pendingComment !== null) {
    setPendingComment(null);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preloads the selected range display values from spreadsheet.worker so Quote and Annotate respond immediately
  useEffect(() => {
    if (!commit) {
      activeFetchRef.current = null;
      return;
    }
    // Not aborted on cleanup: Quote and Annotate clear the selection first and still wait for these rows.
    // The shared key lets a newer selection's read replace this one while it is still queued.
    let current = true;
    const promise = props.engine
      .call("cells", { sheet: commit.sheet, range: commit.fetchRange }, { key: "annotation-cells" })
      .then((rows) => {
        if (current) setLoadedCells({ commitId: commit.id, rows });
        return rows;
      })
      .catch(() => null);
    activeFetchRef.current = { commitId: commit.id, promise };
    return () => {
      current = false;
    };
  }, [commit, props.engine]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses the floating toolbar on outside clicks or Escape
  useEffect(() => {
    if (!commit || pendingComment !== null) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && toolbarRef.current?.contains(target)) return;
      props.onClear();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        props.onClear();
      }
    };
    view.document.addEventListener("pointerdown", onPointerDown, true);
    view.document.addEventListener("keydown", onKeyDown, true);
    return () => {
      view.document.removeEventListener("pointerdown", onPointerDown, true);
      view.document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [commit, pendingComment, props, view]);

  if (!active || !props.annotation) return null;
  const annotation = props.annotation;

  const fetchRows = (target: SpreadsheetSelectionCommit) =>
    props.engine
      .call("cells", { sheet: target.sheet, range: target.fetchRange }, { key: "annotation-cells" })
      .catch(() => [] as readonly (readonly string[])[]);

  const resolveRows = async (target: SpreadsheetSelectionCommit) => {
    if (loadedCells?.commitId === target.id) return loadedCells.rows;
    if (activeFetchRef.current?.commitId === target.id) {
      return (await activeFetchRef.current.promise) ?? fetchRows(target);
    }
    return fetchRows(target);
  };

  const recordAnnotatedCells = (
    target: SpreadsheetSelectionCommit,
    rows: readonly (readonly string[])[],
  ) => {
    const persistence = annotation.persistence;
    if (!persistence) return;
    recordSpreadsheetAnnotatedRange(persistence.documentKey, target.sheetName, target.fetchRange);
    diffAndCacheSpreadsheetCells(
      persistence.documentKey,
      persistence.revisionKey,
      target.sheetName,
      [{ top: target.fetchRange.top, left: target.fetchRange.left, rows }],
    );
  };

  const handleQuote = () => {
    if (!commit) return;
    const target = commit;
    props.onClear();
    void resolveRows(target).then((rows) => {
      recordAnnotatedCells(target, rows);
      annotation.onAddReviewComment(
        buildSpreadsheetReviewComment({
          id: nextFileCommentId(),
          filePath: annotation.filePath,
          sheetName: target.sheetName,
          range: target.range,
          rows,
          truncated: target.truncated,
          comment: "",
        }),
      );
    });
  };

  const handleAnnotate = () => {
    if (!commit) return;
    const target = commit;
    props.onClear();
    const initialRows = loadedCells?.commitId === target.id ? loadedCells.rows : [];
    const anchor: FileAnnotationAnchor = {
      x: (target.selection.left + target.selection.right) / 2,
      y: target.selection.bottom,
    };
    setPendingComment({ commit: target, rows: initialRows, anchor });
    if (loadedCells?.commitId !== target.id) {
      void resolveRows(target).then((rows) => {
        setPendingComment((current) =>
          current?.commit.id === target.id ? { ...current, rows } : current,
        );
      });
    }
  };

  const handleSubmitComment = (commentText: string) => {
    const current = pendingComment;
    setPendingComment(null);
    if (!current) return;
    recordAnnotatedCells(current.commit, current.rows);
    annotation.onAddReviewComment(
      buildSpreadsheetReviewComment({
        id: nextFileCommentId(),
        filePath: annotation.filePath,
        sheetName: current.commit.sheetName,
        range: current.commit.range,
        rows: current.rows,
        truncated: current.commit.truncated,
        comment: commentText,
      }),
    );
  };

  return (
    <>
      {commit && !pendingComment ? (
        <FileAnnotationToolbar
          selection={commit.selection}
          bounds={commit.bounds}
          onToolbarNode={(node) => {
            toolbarRef.current = node;
          }}
          onQuote={handleQuote}
          onAnnotate={handleAnnotate}
          onDismiss={props.onClear}
        />
      ) : null}
      {pendingComment ? (
        <FileAnnotationPopover
          anchor={pendingComment.anchor}
          fileName={basename(annotation.filePath)}
          locationLabel={formatSpreadsheetRangeLabel(
            pendingComment.commit.sheetName,
            pendingComment.commit.range,
          )}
          excerpt={summarizeSpreadsheetRowsForPopover(pendingComment.rows)}
          onSubmit={handleSubmitComment}
          onCancel={() => setPendingComment(null)}
        />
      ) : null}
    </>
  );
}

/** Above the grid: the selected range, its sheet and first value, and the workbook details. */
export function SpreadsheetSelectionBar(props: {
  readonly selecting: boolean;
  readonly onToggle: () => void;
  readonly rangeLabel: string;
  readonly text: string;
  readonly details?: string | undefined;
}) {
  const gt = useGT();
  return (
    <div
      data-spreadsheet-selection-bar=""
      className="@container/selection flex h-8.5 shrink-0 items-center gap-2 border-b border-border/75 bg-background px-3 text-xs"
    >
      <span className="min-w-17 shrink-0 rounded-sm pointer-coarse:min-w-0 pointer-coarse:shrink pointer-coarse:truncate border border-border bg-muted px-2 py-0.5 text-center font-mono text-2xs font-semibold text-foreground">
        {props.rangeLabel}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground" aria-live="polite">
        {props.text}
      </span>
      {props.details ? (
        <span className="shrink-0 text-2xs whitespace-nowrap text-muted-foreground pointer-coarse:@max-xs/selection:hidden">
          {props.details}
        </span>
      ) : null}
      <span className="hidden shrink-0 pointer-coarse:flex">
        <Button
          type="button"
          size="xs"
          variant={props.selecting ? "default" : "outline"}
          aria-pressed={props.selecting}
          onClick={props.onToggle}
        >
          <ScanIcon className="size-3.5" aria-hidden="true" />
          {gt({ context: "spreadsheet touch selection mode" })`Select range`}
        </Button>
      </span>
    </div>
  );
}
