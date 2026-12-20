import type { PreviewAnnotationPayload } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { ScanIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { nextFileCommentId } from "~/components/files/fileCommentAnnotations";
import { Button } from "~/components/ui/button";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { observeSelectionActions } from "~/lib/selectionActions";
import type { ReviewCommentContext } from "~/reviewCommentContext";

import {
  type FileAnnotationAnchor,
  FileAnnotationPopover,
  FileAnnotationToolbar,
} from "./FileAnnotationOverlay";
import {
  buildPdfRegionPreviewAnnotation,
  buildPdfTextReviewComment,
  cropPdfCanvasRegion,
  type FileAnnotationRect,
  nextPdfRegionAnnotationId,
  normalizePdfSelectionText,
  type PdfRegionBoxPct,
  unionVisibleAnnotationRects,
} from "./filePreviewAnnotation";
import { FileAnnotationDetailPopover } from "./FileAnnotationDetailCard";

const MIN_REGION_SIZE_PX = 12;

export interface PdfDraftRegionMarker {
  readonly id: string;
  readonly pageNumber: number;
  readonly box: PdfRegionBoxPct;
  readonly comment?: string | undefined;
  readonly imageUrl?: string | null | undefined;
}

export interface PdfAnnotationConfig {
  readonly filePath: string;
  readonly onAddReviewComment: (comment: ReviewCommentContext) => void;
  readonly onAddRegionAnnotation: (annotation: PreviewAnnotationPayload) => void | Promise<void>;
  readonly draftRegions?: ReadonlyArray<PdfDraftRegionMarker>;
}

export interface PdfRegionMarquee {
  readonly pageIndex: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface PendingPdfTextSelection {
  readonly startPage: number;
  readonly endPage: number;
  readonly selectedText: string;
  readonly selection: FileAnnotationRect;
  readonly bounds: FileAnnotationRect;
}

type PendingPdfPopover =
  | {
      readonly kind: "text";
      readonly startPage: number;
      readonly endPage: number;
      readonly selectedText: string;
      readonly anchor: FileAnnotationAnchor;
    }
  | {
      readonly kind: "region";
      readonly pageNumber: number;
      readonly box: PdfRegionBoxPct;
      readonly cssRect: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
      readonly screenshot: {
        readonly dataUrl: string;
        readonly width: number;
        readonly height: number;
      } | null;
      readonly anchor: FileAnnotationAnchor;
    };

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).at(-1) || filePath;
}

function closestPdfPage(node: Node | null): HTMLElement | null {
  if (!node) return null;
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return element?.closest<HTMLElement>("[data-pdf-page-index]") ?? null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !isElementOfAnyWindow(target)) return false;
  if (target.matches("input, textarea, select")) return true;
  if ((target as HTMLElement).isContentEditable) return true;
  return target.closest("[contenteditable='true'], [contenteditable='']") !== null;
}

function resolvePdfTextSelection(
  scrollContainer: HTMLElement,
  view: Window,
): PendingPdfTextSelection | null {
  const selection = view.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (
    !scrollContainer.contains(range.startContainer) ||
    !scrollContainer.contains(range.endContainer)
  ) {
    return null;
  }
  const startPageEl = closestPdfPage(range.startContainer);
  const endPageEl = closestPdfPage(range.endContainer) ?? startPageEl;
  if (!startPageEl) return null;
  const startRaw = Number(startPageEl.dataset.pdfPageIndex);
  const endRaw = Number(endPageEl?.dataset.pdfPageIndex ?? startRaw);
  if (!Number.isInteger(startRaw) || startRaw < 0) return null;
  const startPage =
    Math.min(startRaw, Number.isInteger(endRaw) && endRaw >= 0 ? endRaw : startRaw) + 1;
  const endPage =
    Math.max(startRaw, Number.isInteger(endRaw) && endRaw >= 0 ? endRaw : startRaw) + 1;
  const normalizedText = normalizePdfSelectionText(selection.toString());
  if (normalizedText.length === 0) return null;
  const rects = Array.from(range.getClientRects());
  const bounds = scrollContainer.getBoundingClientRect();
  const selectionRect = unionVisibleAnnotationRects(
    bounds,
    rects.length > 0 ? rects : [range.getBoundingClientRect()],
  );
  if (!selectionRect) return null;
  return { startPage, endPage, selectedText: normalizedText, selection: selectionRect, bounds };
}

export function PdfRegionToolbarButton(props: {
  readonly active: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <>
      <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
      <Button
        type="button"
        size="xs"
        variant={props.active ? "default" : "outline"}
        aria-pressed={props.active}
        aria-keyshortcuts="R"
        data-pdf-region-toggle=""
        onClick={props.onToggle}
      >
        <ScanIcon className="size-3.5" aria-hidden="true" />
        <span>{props.active ? gt`Drawing region (Esc to exit)` : gt`Box annotate`}</span>
      </Button>
    </>
  );
}

export function PdfPageAnnotationOverlay(props: {
  readonly pageIndex: number;
  readonly marquee: PdfRegionMarquee | null;
  readonly draftRegions?: ReadonlyArray<PdfDraftRegionMarker> | undefined;
}) {
  const gt = useGT();
  const pageNumber = props.pageIndex + 1;
  const activeMarquee = props.marquee?.pageIndex === props.pageIndex ? props.marquee : null;
  const pageRegions = (props.draftRegions ?? []).filter(
    (region) => region.pageNumber === pageNumber,
  );
  if (!activeMarquee && pageRegions.length === 0) return null;

  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {pageRegions.map((region, idx) => (
        <button
          type="button"
          key={region.id}
          data-pdf-region-pin=""
          data-pdf-region-pin-id={region.id}
          aria-label={gt`Annotation ${{ number: String(idx + 1) }} details`}
          className="pointer-events-auto absolute cursor-pointer rounded border border-dashed border-(--context-chip-preview-annotation) bg-(--context-chip-preview-annotation)/10 focus-visible:outline-2 focus-visible:outline-(--context-chip-preview-annotation)"
          style={{
            left: `${region.box.left}%`,
            top: `${region.box.top}%`,
            width: `${region.box.width}%`,
            height: `${region.box.height}%`,
          }}
        >
          <span className="absolute -top-2.5 -left-2.5 grid size-4.5 place-items-center rounded-full bg-(--context-chip-preview-annotation) text-3xs font-bold text-white shadow-xs">
            {idx + 1}
          </span>
        </button>
      ))}
      {activeMarquee ? (
        <div
          data-pdf-region-marquee=""
          className="absolute rounded-xs border-2 border-primary bg-primary/12"
          style={{
            left: activeMarquee.left,
            top: activeMarquee.top,
            width: activeMarquee.width,
            height: activeMarquee.height,
          }}
        >
          <span className="absolute -top-5.5 left-0 rounded bg-primary px-1.5 py-0.5 text-3xs font-semibold whitespace-nowrap text-primary-foreground shadow-xs">
            {activeMarquee.width >= MIN_REGION_SIZE_PX || activeMarquee.height >= MIN_REGION_SIZE_PX
              ? `${Math.round(activeMarquee.width)} × ${Math.round(activeMarquee.height)}`
              : gt`Region`}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function PdfAnnotationController(props: {
  readonly annotation: PdfAnnotationConfig;
  readonly scrollContainer: HTMLDivElement | null;
  readonly regionMode: boolean;
  readonly findOpen: boolean;
  readonly onRegionModeChange: (next: boolean) => void;
  readonly onMarqueeChange: (marquee: PdfRegionMarquee | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const view = useOwnerWindow();
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [pendingToolbar, setPendingToolbar] = useState<PendingPdfTextSelection | null>(null);
  const [pendingPopover, setPendingPopover] = useState<PendingPdfPopover | null>(null);
  const [openPin, setOpenPin] = useState<{
    readonly id: string;
    readonly anchor: FileAnnotationAnchor;
  } | null>(null);

  const clearNativeSelection = () => {
    view.getSelection()?.removeAllRanges();
  };

  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    const container = props.scrollContainer;
    if (!container || container.offsetParent === null) return;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      if (pendingPopover) {
        event.preventDefault();
        event.stopPropagation();
        setPendingPopover(null);
        return;
      }
      if (pendingToolbar) {
        event.preventDefault();
        event.stopPropagation();
        setPendingToolbar(null);
        return;
      }
      if (props.regionMode) {
        event.preventDefault();
        event.stopPropagation();
        props.onMarqueeChange(null);
        props.onRegionModeChange(false);
      }
      return;
    }
    if (props.findOpen || pendingPopover !== null) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;
    if (event.key.toLowerCase() !== "r") return;
    event.preventDefault();
    event.stopPropagation();
    setPendingToolbar(null);
    setPendingPopover(null);
    clearNativeSelection();
    props.onMarqueeChange(null);
    props.onRegionModeChange(!props.regionMode);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for R shortcut and Escape on the owner window while the workspace PDF viewer is visible
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleShortcut(event);
    view.document.addEventListener("keydown", onKeyDown);
    return () => view.document.removeEventListener("keydown", onKeyDown);
  }, [view]);

  const readSelection = useEffectEvent(() => {
    const container = props.scrollContainer;
    if (!container || props.regionMode || pendingPopover !== null) return;
    setPendingToolbar(resolvePdfTextSelection(container, view));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes PDF text layer selections inside the scroll container when not in region mode
  useEffect(() => {
    const container = props.scrollContainer;
    if (!container || props.regionMode || pendingPopover !== null) {
      // oxlint-disable-next-line react/set-state-in-effect -- hide the text toolbar while drawing a region or editing a comment
      setPendingToolbar(null);
      return;
    }
    const clear = () => setPendingToolbar(null);
    const actions = observeSelectionActions({
      element: container,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: readSelection,
      onDismiss: clear,
    });
    view.document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      view.document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
    };
  }, [props.scrollContainer, props.regionMode, pendingPopover, view]);

  const finishRegionDrag = useEffectEvent(
    (
      pageEl: HTMLElement,
      pageIndex: number,
      pageRect: DOMRect,
      cssRect: { x: number; y: number; width: number; height: number },
    ) => {
      props.onMarqueeChange(null);
      if (cssRect.width < MIN_REGION_SIZE_PX || cssRect.height < MIN_REGION_SIZE_PX) return;
      const canvasEl = pageEl.querySelector<HTMLCanvasElement>("canvas");
      const screenshot = canvasEl
        ? cropPdfCanvasRegion(canvasEl, cssRect, {
            width: pageRect.width,
            height: pageRect.height,
          })
        : null;
      const box: PdfRegionBoxPct = {
        left: (cssRect.x / pageRect.width) * 100,
        top: (cssRect.y / pageRect.height) * 100,
        width: (cssRect.width / pageRect.width) * 100,
        height: (cssRect.height / pageRect.height) * 100,
      };
      props.onRegionModeChange(false);
      setPendingPopover({
        kind: "region",
        pageNumber: pageIndex + 1,
        box,
        cssRect,
        screenshot,
        anchor: {
          x: pageRect.left + cssRect.x + cssRect.width / 2,
          y: pageRect.top + cssRect.y + cssRect.height,
        },
      });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks pointer drags across a PDF page to draw a crop region when region mode is active
  useEffect(() => {
    const container = props.scrollContainer;
    if (!container || !props.regionMode) {
      props.onMarqueeChange(null);
      return;
    }
    let activeDrag: {
      pageEl: HTMLElement;
      pageIndex: number;
      pageRect: DOMRect;
      pointerId: number;
      startX: number;
      startY: number;
      curX: number;
      curY: number;
    } | null = null;

    const onPointerMove = (event: PointerEvent) => {
      if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
      activeDrag.curX = Math.max(
        0,
        Math.min(activeDrag.pageRect.width, event.clientX - activeDrag.pageRect.left),
      );
      activeDrag.curY = Math.max(
        0,
        Math.min(activeDrag.pageRect.height, event.clientY - activeDrag.pageRect.top),
      );
      props.onMarqueeChange({
        pageIndex: activeDrag.pageIndex,
        left: Math.min(activeDrag.startX, activeDrag.curX),
        top: Math.min(activeDrag.startY, activeDrag.curY),
        width: Math.abs(activeDrag.curX - activeDrag.startX),
        height: Math.abs(activeDrag.curY - activeDrag.startY),
      });
    };

    const stopDragListeners = () => {
      view.removeEventListener("pointermove", onPointerMove);
      view.removeEventListener("pointerup", onPointerUp);
      view.removeEventListener("pointercancel", onPointerCancel);
    };

    const onPointerCancel = (event: PointerEvent) => {
      if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
      activeDrag = null;
      stopDragListeners();
      props.onMarqueeChange(null);
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
      const finished = activeDrag;
      activeDrag = null;
      stopDragListeners();
      finishRegionDrag(finished.pageEl, finished.pageIndex, finished.pageRect, {
        x: Math.min(finished.startX, finished.curX),
        y: Math.min(finished.startY, finished.curY),
        width: Math.abs(finished.curX - finished.startX),
        height: Math.abs(finished.curY - finished.startY),
      });
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary) return;
      const pageEl = closestPdfPage(event.target as Node | null);
      if (!pageEl || !container.contains(pageEl)) return;
      const pageIndex = Number(pageEl.dataset.pdfPageIndex);
      if (!Number.isInteger(pageIndex) || pageIndex < 0) return;
      event.preventDefault();
      setPendingToolbar(null);
      setPendingPopover(null);
      const pageRect = pageEl.getBoundingClientRect();
      const startX = Math.max(0, Math.min(pageRect.width, event.clientX - pageRect.left));
      const startY = Math.max(0, Math.min(pageRect.height, event.clientY - pageRect.top));
      activeDrag = {
        pageEl,
        pageIndex,
        pageRect,
        pointerId: event.pointerId,
        startX,
        startY,
        curX: startX,
        curY: startY,
      };
      props.onMarqueeChange({ pageIndex, left: startX, top: startY, width: 0, height: 0 });
      view.addEventListener("pointermove", onPointerMove);
      view.addEventListener("pointerup", onPointerUp);
      view.addEventListener("pointercancel", onPointerCancel);
    };

    container.addEventListener("pointerdown", onPointerDown);
    return () => {
      container.removeEventListener("pointerdown", onPointerDown);
      stopDragListeners();
      props.onMarqueeChange(null);
    };
  }, [props, view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the draft region detail card when its numbered mark in the page is clicked
  useEffect(() => {
    const container = props.scrollContainer;
    if (!container) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!target || !isElementOfAnyWindow(target)) return;
      const pin = target.closest<HTMLElement>("[data-pdf-region-pin-id]");
      if (!pin || !container.contains(pin)) return;
      event.preventDefault();
      const rect = pin.getBoundingClientRect();
      setPendingToolbar(null);
      setOpenPin({
        id: pin.dataset.pdfRegionPinId ?? "",
        anchor: { x: rect.left + rect.width / 2, y: rect.bottom },
      });
    };
    container.addEventListener("click", onClick);
    return () => container.removeEventListener("click", onClick);
  }, [props.scrollContainer]);

  const fileName = basename(props.annotation.filePath);
  const openPinMarker =
    openPin === null
      ? null
      : (props.annotation.draftRegions?.find((region) => region.id === openPin.id) ?? null);

  const handleQuoteText = () => {
    const current = pendingToolbar;
    setPendingToolbar(null);
    clearNativeSelection();
    if (!current) return;
    const comment = buildPdfTextReviewComment({
      id: nextFileCommentId(),
      filePath: props.annotation.filePath,
      startPage: current.startPage,
      endPage: current.endPage,
      selectedText: current.selectedText,
      comment: "",
    });
    if (comment) props.annotation.onAddReviewComment(comment);
  };

  const handleAnnotateText = () => {
    const current = pendingToolbar;
    setPendingToolbar(null);
    if (!current) return;
    setPendingPopover({
      kind: "text",
      startPage: current.startPage,
      endPage: current.endPage,
      selectedText: current.selectedText,
      anchor: {
        x: (current.selection.left + current.selection.right) / 2,
        y: current.selection.bottom,
      },
    });
  };

  const handleSubmitPopover = (commentText: string) => {
    const current = pendingPopover;
    setPendingPopover(null);
    clearNativeSelection();
    if (!current) return;
    if (current.kind === "text") {
      const comment = buildPdfTextReviewComment({
        id: nextFileCommentId(),
        filePath: props.annotation.filePath,
        startPage: current.startPage,
        endPage: current.endPage,
        selectedText: current.selectedText,
        comment: commentText,
      });
      if (comment) props.annotation.onAddReviewComment(comment);
      return;
    }
    const payload = buildPdfRegionPreviewAnnotation({
      id: nextPdfRegionAnnotationId(),
      filePath: props.annotation.filePath,
      pageNumber: current.pageNumber,
      box: current.box,
      cssRect: current.cssRect,
      comment: commentText,
      screenshot: current.screenshot,
    });
    void props.annotation.onAddRegionAnnotation(payload);
  };

  const popoverLocationLabel =
    pendingPopover === null
      ? ""
      : pendingPopover.kind === "region"
        ? m(msg`Page ${{ page: String(pendingPopover.pageNumber) }} · Region`)
        : pendingPopover.startPage === pendingPopover.endPage
          ? m(msg`Page ${{ page: String(pendingPopover.startPage) }}`)
          : m(
              msg`Pages ${{ start: String(pendingPopover.startPage) }}–${{ end: String(pendingPopover.endPage) }}`,
            );

  const popoverExcerpt =
    pendingPopover === null
      ? ""
      : pendingPopover.kind === "region"
        ? gt`Page region (${{ width: String(Math.round(pendingPopover.cssRect.width)) }}×${{ height: String(Math.round(pendingPopover.cssRect.height)) }})`
        : pendingPopover.selectedText.replace(/\s+/g, " ");

  return (
    <>
      {pendingToolbar && !pendingPopover ? (
        <FileAnnotationToolbar
          selection={pendingToolbar.selection}
          bounds={pendingToolbar.bounds}
          onToolbarNode={(node) => {
            toolbarRef.current = node;
          }}
          onQuote={handleQuoteText}
          onAnnotate={handleAnnotateText}
          onDismiss={() => setPendingToolbar(null)}
        />
      ) : null}
      {pendingPopover ? (
        <FileAnnotationPopover
          anchor={pendingPopover.anchor}
          fileName={fileName}
          locationLabel={popoverLocationLabel}
          excerpt={popoverExcerpt}
          thumbUrl={
            pendingPopover.kind === "region" ? (pendingPopover.screenshot?.dataUrl ?? null) : null
          }
          onSubmit={handleSubmitPopover}
          onCancel={() => {
            setPendingPopover(null);
            clearNativeSelection();
          }}
        />
      ) : null}
      {openPin && openPinMarker && !pendingPopover ? (
        <FileAnnotationDetailPopover
          anchor={openPin.anchor}
          fileName={fileName}
          location={m(msg`Page ${{ page: String(openPinMarker.pageNumber) }} · Region`)}
          imageUrl={openPinMarker.imageUrl}
          comment={openPinMarker.comment}
          onClose={() => setOpenPin(null)}
        />
      ) : null}
    </>
  );
}
