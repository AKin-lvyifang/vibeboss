import type { CellRange } from "@betteroffice/xlsx/headless";
import type { PreviewAnnotationPayload } from "@t3tools/contracts";
import {
  FILE_COMMENT_SECTION_TITLE,
  isFileReviewSectionId,
  resolveReviewCommentSectionTitle,
} from "@t3tools/shared/reviewCommentFormat";

import { columnName } from "~/components/files/office/sheet-cells";
import { documentChipKindForFileName } from "~/pierre-icons";
import type { ReviewCommentContext } from "~/reviewCommentContext";

export interface PdfRegionBoxPct {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ParsedPdfRegionLocation {
  readonly filePath: string;
  readonly pageNumber: number;
  readonly box: PdfRegionBoxPct;
}

const PDF_REGION_URL_PATTERN =
  /^(.+)#page=(\d+)&region=(\d+(?:\.\d+)?)%,(\d+(?:\.\d+)?)%,(\d+(?:\.\d+)?)%,(\d+(?:\.\d+)?)%$/u;

const PDF_PAGE_RANGE_PATTERN = /^Page (\d+)(?: to (\d+))?$/u;

const MAX_SPREADSHEET_EXCERPT_ROWS = 100;
const MAX_SPREADSHEET_EXCERPT_COLS = 30;
const MAX_SPREADSHEET_PREVIEW_ROWS = 3;
const MAX_SPREADSHEET_PREVIEW_COLS = 5;

let pdfRegionAnnotationSequence = 0;

export function nextPdfRegionAnnotationId(): string {
  pdfRegionAnnotationSequence += 1;
  return `pdf-region-${Date.now()}-${pdfRegionAnnotationSequence}`;
}

export function normalizePdfSelectionText(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

export function formatPdfPageRangeLabel(startPage: number, endPage = startPage): string {
  const first = Math.max(1, Math.trunc(Math.min(startPage, endPage)));
  const last = Math.max(first, Math.trunc(Math.max(startPage, endPage)));
  // oxlint-disable-next-line t3code/no-untranslated-copy -- stored in the review comment record sent to the agent
  return first === last ? `Page ${first}` : `Page ${first} to ${last}`;
}

export function parsePdfPageRangeLabel(
  rangeLabel: string,
): { readonly startPage: number; readonly endPage: number } | null {
  const match = PDF_PAGE_RANGE_PATTERN.exec(rangeLabel);
  if (!match) return null;
  const startPage = Number(match[1]);
  const endPage = match[2] === undefined ? startPage : Number(match[2]);
  if (!Number.isSafeInteger(startPage) || !Number.isSafeInteger(endPage) || startPage < 1) {
    return null;
  }
  return { startPage, endPage: Math.max(startPage, endPage) };
}

export function buildPdfTextReviewComment(input: {
  readonly id: string;
  readonly filePath: string;
  readonly startPage: number;
  readonly endPage?: number;
  readonly selectedText: string;
  readonly comment: string;
}): ReviewCommentContext | null {
  const normalized = normalizePdfSelectionText(input.selectedText);
  if (normalized.length === 0) return null;
  const firstPage = Math.max(
    1,
    Math.trunc(Math.min(input.startPage, input.endPage ?? input.startPage)),
  );
  const lastPage = Math.max(
    firstPage,
    Math.trunc(Math.max(input.startPage, input.endPage ?? input.startPage)),
  );
  const trimmedComment = input.comment.trim();
  const sectionId = `file:${input.filePath}`;
  return {
    id: input.id,
    sectionId,
    sectionTitle: resolveReviewCommentSectionTitle({
      sectionId,
      sectionTitle: FILE_COMMENT_SECTION_TITLE,
      text: trimmedComment,
    }),
    filePath: input.filePath,
    startIndex: firstPage - 1,
    endIndex: lastPage - 1,
    rangeLabel: formatPdfPageRangeLabel(firstPage, lastPage),
    text: trimmedComment,
    diff: normalized,
    fenceLanguage: "text",
  };
}

export function formatSpreadsheetA1Range(range: CellRange): string {
  const top = Math.max(0, Math.trunc(Math.min(range.top, range.bottom)));
  const bottom = Math.max(top, Math.trunc(Math.max(range.top, range.bottom)));
  const left = Math.max(0, Math.trunc(Math.min(range.left, range.right)));
  const right = Math.max(left, Math.trunc(Math.max(range.left, range.right)));
  const start = `${columnName(left)}${top + 1}`;
  if (top === bottom && left === right) return start;
  return `${start}:${columnName(right)}${bottom + 1}`;
}

export function formatSpreadsheetRangeLabel(sheetName: string, range: CellRange): string {
  const a1 = formatSpreadsheetA1Range(range);
  const trimmedSheet = sheetName.trim();
  return trimmedSheet.length > 0 ? `${trimmedSheet}!${a1}` : a1;
}

/** Bounds the worker `cells` query for huge selections (e.g. full column/row header clicks). */
export function boundSpreadsheetCellsFetchRange(
  selected: CellRange,
  used: CellRange | undefined,
): { readonly fetchRange: CellRange; readonly truncated: boolean } {
  const top = Math.max(0, Math.trunc(Math.min(selected.top, selected.bottom)));
  const left = Math.max(0, Math.trunc(Math.min(selected.left, selected.right)));
  let bottom = Math.max(top, Math.trunc(Math.max(selected.top, selected.bottom)));
  let right = Math.max(left, Math.trunc(Math.max(selected.left, selected.right)));

  const isWholeRowOrCol =
    bottom - top + 1 > MAX_SPREADSHEET_EXCERPT_ROWS * 4 ||
    right - left + 1 > MAX_SPREADSHEET_EXCERPT_COLS * 4;
  if (isWholeRowOrCol && used) {
    bottom = Math.min(bottom, Math.max(top, used.bottom));
    right = Math.min(right, Math.max(left, used.right));
  }

  const maxBottom = top + MAX_SPREADSHEET_EXCERPT_ROWS - 1;
  const maxRight = left + MAX_SPREADSHEET_EXCERPT_COLS - 1;
  const truncated = bottom > maxBottom || right > maxRight;
  return {
    fetchRange: {
      top,
      left,
      bottom: Math.min(bottom, maxBottom),
      right: Math.min(right, maxRight),
    },
    truncated,
  };
}

function sanitizeTsvCell(value: string): string {
  return value.replace(/\r\n|\r|\n|\t/g, " ");
}

export function formatSpreadsheetRowsAsTsv(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  truncated = false,
): string {
  const lines = rows.map((row) => row.map(sanitizeTsvCell).join("\t"));
  if (truncated) lines.push("…");
  return lines.join("\n");
}

export function summarizeSpreadsheetRowsForPopover(
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string {
  const previewLines: string[] = [];
  const rowLimit = Math.min(rows.length, MAX_SPREADSHEET_PREVIEW_ROWS);
  for (let r = 0; r < rowLimit; r += 1) {
    const row = rows[r] ?? [];
    const colLimit = Math.min(row.length, MAX_SPREADSHEET_PREVIEW_COLS);
    const cells = row
      .slice(0, colLimit)
      .map((cell) => sanitizeTsvCell(cell).trim())
      .filter((cell) => cell.length > 0);
    if (cells.length > 0) {
      previewLines.push(cells.join(" | "));
    }
  }
  return previewLines.join(" / ");
}

export function buildSpreadsheetReviewComment(input: {
  readonly id: string;
  readonly filePath: string;
  readonly sheetName: string;
  readonly range: CellRange;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly truncated?: boolean;
  readonly comment: string;
}): ReviewCommentContext {
  const top = Math.max(0, Math.trunc(Math.min(input.range.top, input.range.bottom)));
  const bottom = Math.max(top, Math.trunc(Math.max(input.range.top, input.range.bottom)));
  const trimmedComment = input.comment.trim();
  const sectionId = `file:${input.filePath}`;
  return {
    id: input.id,
    sectionId,
    sectionTitle: resolveReviewCommentSectionTitle({
      sectionId,
      sectionTitle: FILE_COMMENT_SECTION_TITLE,
      text: trimmedComment,
    }),
    filePath: input.filePath,
    startIndex: top,
    endIndex: bottom,
    rangeLabel: formatSpreadsheetRangeLabel(input.sheetName, input.range),
    text: trimmedComment,
    diff: formatSpreadsheetRowsAsTsv(input.rows, input.truncated === true),
    fenceLanguage: "tsv",
  };
}

export function isSpreadsheetReviewComment(comment: {
  readonly sectionId: string;
  readonly filePath: string;
  readonly fenceLanguage?: string | undefined;
}): boolean {
  return (
    isFileReviewSectionId(comment.sectionId) &&
    (comment.fenceLanguage === "tsv" ||
      documentChipKindForFileName(comment.filePath) === "doc-spreadsheet")
  );
}

export function isPdfTextReviewComment(comment: {
  readonly sectionId: string;
  readonly filePath: string;
  readonly rangeLabel: string;
}): boolean {
  return (
    isFileReviewSectionId(comment.sectionId) &&
    documentChipKindForFileName(comment.filePath) === "doc-pdf" &&
    parsePdfPageRangeLabel(comment.rangeLabel) !== null
  );
}

function roundPct(value: number): number {
  const clamped = Math.max(0, Math.min(100, value));
  return Math.round(clamped * 10) / 10;
}

export function formatPdfRegionPageUrl(
  filePath: string,
  pageNumber: number,
  box: PdfRegionBoxPct,
): string {
  const page = Math.max(1, Math.trunc(pageNumber));
  return `${filePath}#page=${page}&region=${roundPct(box.left)}%,${roundPct(box.top)}%,${roundPct(box.width)}%,${roundPct(box.height)}%`;
}

export function parsePdfRegionAnnotationLocation(pageUrl: string): ParsedPdfRegionLocation | null {
  const match = PDF_REGION_URL_PATTERN.exec(pageUrl);
  if (!match) return null;
  const pageNumber = Number(match[2]);
  const left = Number(match[3]);
  const top = Number(match[4]);
  const width = Number(match[5]);
  const height = Number(match[6]);
  if (
    !Number.isSafeInteger(pageNumber) ||
    pageNumber < 1 ||
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null;
  }
  return {
    filePath: match[1]!,
    pageNumber,
    box: { left, top, width, height },
  };
}

export function buildPdfRegionPreviewAnnotation(input: {
  readonly id: string;
  readonly filePath: string;
  readonly pageNumber: number;
  readonly box: PdfRegionBoxPct;
  readonly cssRect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly comment: string;
  readonly screenshot: {
    readonly dataUrl: string;
    readonly width: number;
    readonly height: number;
  } | null;
}): PreviewAnnotationPayload {
  const page = Math.max(1, Math.trunc(input.pageNumber));
  const box: PdfRegionBoxPct = {
    left: roundPct(input.box.left),
    top: roundPct(input.box.top),
    width: roundPct(input.box.width),
    height: roundPct(input.box.height),
  };
  const pageUrl = formatPdfRegionPageUrl(input.filePath, page, box);
  const pageTitle = `${input.filePath} · Page ${page} (x=${box.left}%, y=${box.top}%, w=${box.width}%, h=${box.height}%)`;
  const cropRect = {
    x: Math.round(input.cssRect.x),
    y: Math.round(input.cssRect.y),
    width: Math.max(1, Math.round(input.cssRect.width)),
    height: Math.max(1, Math.round(input.cssRect.height)),
  };
  return {
    id: input.id,
    pageUrl,
    pageTitle,
    comment: input.comment.trim(),
    elements: [],
    regions: [
      {
        id: `${input.id}-region`,
        rect: cropRect,
      },
    ],
    strokes: [],
    styleChanges: [],
    screenshot: input.screenshot
      ? {
          dataUrl: input.screenshot.dataUrl,
          width: input.screenshot.width,
          height: input.screenshot.height,
          cropRect,
        }
      : null,
    createdAt: new Date().toISOString(),
  };
}

/** Crops a region from a rendered PDF canvas using its actual backing pixel dimensions. */
export function cropPdfCanvasRegion(
  sourceCanvas: HTMLCanvasElement,
  cssRect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
  displaySize: { readonly width: number; readonly height: number },
): { readonly dataUrl: string; readonly width: number; readonly height: number } | null {
  if (
    sourceCanvas.width <= 0 ||
    sourceCanvas.height <= 0 ||
    displaySize.width <= 0 ||
    displaySize.height <= 0 ||
    cssRect.width <= 0 ||
    cssRect.height <= 0
  ) {
    return null;
  }
  const scaleX = sourceCanvas.width / displaySize.width;
  const scaleY = sourceCanvas.height / displaySize.height;
  const sx = Math.max(0, Math.min(sourceCanvas.width - 1, Math.round(cssRect.x * scaleX)));
  const sy = Math.max(0, Math.min(sourceCanvas.height - 1, Math.round(cssRect.y * scaleY)));
  const sw = Math.max(1, Math.min(sourceCanvas.width - sx, Math.round(cssRect.width * scaleX)));
  const sh = Math.max(1, Math.min(sourceCanvas.height - sy, Math.round(cssRect.height * scaleY)));
  const ownerDocument = sourceCanvas.ownerDocument ?? document;
  const cropCanvas = ownerDocument.createElement("canvas");
  cropCanvas.width = sw;
  cropCanvas.height = sh;
  const ctx = cropCanvas.getContext("2d", { alpha: false });
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, sw, sh);
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  try {
    const dataUrl = cropCanvas.toDataURL("image/png");
    if (!dataUrl.startsWith("data:image/png;base64,")) return null;
    return { dataUrl, width: sw, height: sh };
  } catch {
    return null;
  }
}

export interface FileAnnotationRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const ANNOTATION_EDGE_MARGIN_PX = 12;
const ANNOTATION_GAP_PX = 8;

/** The union of the selection's client rects that show inside `bounds`, clipped to it. */
export function unionVisibleAnnotationRects(
  bounds: FileAnnotationRect,
  rects: ReadonlyArray<FileAnnotationRect & { readonly width?: number; readonly height?: number }>,
): FileAnnotationRect | null {
  let union: { left: number; top: number; right: number; bottom: number } | null = null;
  for (const rect of rects) {
    if (rect.right <= rect.left && rect.bottom <= rect.top) continue;
    const left = Math.max(rect.left, bounds.left);
    const right = Math.min(rect.right, bounds.right);
    const top = Math.max(rect.top, bounds.top);
    const bottom = Math.min(rect.bottom, bounds.bottom);
    if (right < left || bottom < top) continue;
    if (union === null) {
      union = { left, top, right, bottom };
    } else {
      union.left = Math.min(union.left, left);
      union.top = Math.min(union.top, top);
      union.right = Math.max(union.right, right);
      union.bottom = Math.max(union.bottom, bottom);
    }
  }
  return union;
}

/**
 * Centers the Quote / Annotate toolbar under the selection; it flips above when the space below
 * runs out, and stays inside the visible document and the window.
 */
export function resolveFileAnnotationToolbarPosition(input: {
  readonly selection: FileAnnotationRect;
  readonly bounds: FileAnnotationRect;
  readonly size: { readonly width: number; readonly height: number };
  readonly viewport: { readonly width: number; readonly height: number };
}): { readonly x: number; readonly y: number } {
  const { selection, bounds, size, viewport } = input;
  const minLeft = Math.max(bounds.left, 0) + ANNOTATION_EDGE_MARGIN_PX;
  const maxLeft = Math.min(bounds.right, viewport.width) - ANNOTATION_EDGE_MARGIN_PX - size.width;
  const centered = (selection.left + selection.right) / 2 - size.width / 2;
  const x = Math.max(minLeft, Math.min(centered, maxLeft));
  const minTop = Math.max(bounds.top, 0) + ANNOTATION_GAP_PX;
  const maxTop = Math.min(bounds.bottom, viewport.height) - ANNOTATION_GAP_PX - size.height;
  const below = selection.bottom + ANNOTATION_GAP_PX;
  const above = selection.top - ANNOTATION_GAP_PX - size.height;
  const y = below <= maxTop ? below : above >= minTop ? above : Math.max(minTop, maxTop);
  return { x, y };
}

/** Centers the annotation card under the selection, kept inside the window. */
export function resolveFileAnnotationPopoverPosition(input: {
  readonly anchor: { readonly x: number; readonly y: number };
  readonly size: { readonly width: number; readonly height: number };
  readonly viewport: { readonly width: number; readonly height: number };
}): { readonly x: number; readonly y: number } {
  const { anchor, size, viewport } = input;
  const x = Math.max(
    ANNOTATION_EDGE_MARGIN_PX,
    Math.min(viewport.width - size.width - ANNOTATION_EDGE_MARGIN_PX, anchor.x - size.width / 2),
  );
  const y = Math.max(
    ANNOTATION_EDGE_MARGIN_PX,
    Math.min(
      viewport.height - size.height - ANNOTATION_EDGE_MARGIN_PX,
      anchor.y + ANNOTATION_GAP_PX,
    ),
  );
  return { x, y };
}

/** A sent PDF text or spreadsheet excerpt, which renders as an inline chip rather than a quote card. */
export function isDocumentExcerptContextRecord(record: {
  readonly kind: string;
  readonly sectionId?: unknown;
  readonly filePath?: unknown;
  readonly rangeLabel?: unknown;
  readonly fenceLanguage?: unknown;
}): boolean {
  if (record.kind !== "review-comment") return false;
  if (
    typeof record.sectionId !== "string" ||
    typeof record.filePath !== "string" ||
    typeof record.rangeLabel !== "string"
  ) {
    return false;
  }
  const comment = {
    sectionId: record.sectionId,
    filePath: record.filePath,
    rangeLabel: record.rangeLabel,
    fenceLanguage: typeof record.fenceLanguage === "string" ? record.fenceLanguage : undefined,
  };
  return isPdfTextReviewComment(comment) || isSpreadsheetReviewComment(comment);
}

function parseColumnName(letters: string): number {
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** Reads a stored "Sheet!B3:D5" label back into its sheet name and zero-based range. */
export function parseSpreadsheetRangeLabel(
  rangeLabel: string,
): { readonly sheetName: string; readonly range: CellRange } | null {
  const bang = rangeLabel.lastIndexOf("!");
  const sheetName = bang >= 0 ? rangeLabel.slice(0, bang) : "";
  const a1 = bang >= 0 ? rangeLabel.slice(bang + 1) : rangeLabel;
  const match = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/u.exec(a1.trim());
  if (!match) return null;
  const left = parseColumnName(match[1]!);
  const top = Number(match[2]) - 1;
  const right = match[3] === undefined ? left : parseColumnName(match[3]);
  const bottom = match[4] === undefined ? top : Number(match[4]) - 1;
  if (top < 0 || bottom < 0 || left < 0 || right < 0) return null;
  return {
    sheetName,
    range: {
      top: Math.min(top, bottom),
      bottom: Math.max(top, bottom),
      left: Math.min(left, right),
      right: Math.max(left, right),
    },
  };
}

export interface SpreadsheetDraftRange {
  readonly id: string;
  readonly sheetName: string;
  readonly range: CellRange;
}

/** The composer's pending spreadsheet annotations on one file, in the order they were added. */
export function spreadsheetDraftRangesForFile(
  comments: ReadonlyArray<ReviewCommentContext>,
  filePath: string,
): SpreadsheetDraftRange[] {
  return comments.flatMap((comment) => {
    if (comment.filePath !== filePath || !isSpreadsheetReviewComment(comment)) return [];
    const parsed = parseSpreadsheetRangeLabel(comment.rangeLabel);
    return parsed ? [{ id: comment.id, ...parsed }] : [];
  });
}

/** Pending PDF and spreadsheet annotations per open file, for the counts on the file tabs. */
export function countDraftFileAnnotations(input: {
  readonly reviewComments: ReadonlyArray<ReviewCommentContext>;
  readonly previewAnnotations: ReadonlyArray<PreviewAnnotationPayload>;
}): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  const add = (filePath: string) => counts.set(filePath, (counts.get(filePath) ?? 0) + 1);
  for (const comment of input.reviewComments) {
    if (isPdfTextReviewComment(comment) || isSpreadsheetReviewComment(comment)) {
      add(comment.filePath);
    }
  }
  for (const annotation of input.previewAnnotations) {
    const parsed = parsePdfRegionAnnotationLocation(annotation.pageUrl);
    if (parsed) add(parsed.filePath);
  }
  return counts;
}
