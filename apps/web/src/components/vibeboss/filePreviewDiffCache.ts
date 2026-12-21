import type { CellAddr, CellRange, Selection } from "@betteroffice/xlsx/headless";

const MAX_CACHED_DOCUMENTS = 20;
const MAX_CELLS_PER_WORKBOOK = 5_000;
const MAX_ANNOTATED_RANGES_PER_SHEET = 16;

export interface SpreadsheetPersistenceConfig {
  readonly documentKey: string;
  readonly revisionKey: string;
}

export interface SpreadsheetSavedViewState {
  readonly sheetName: string;
  readonly sheetIndex: number;
  readonly scrollLeft: number;
  readonly scrollTop: number;
  readonly selection?: Selection | undefined;
}

export interface SpreadsheetCellBatch {
  readonly top: number;
  readonly left: number;
  readonly rows: readonly (readonly string[])[];
}

interface SpreadsheetDocumentCache {
  viewState: SpreadsheetSavedViewState | null;
  currentRevisionKey: string | null;
  currentSheets: Map<string, Map<string, string>>;
  previousRevisionKey: string | null;
  previousSheets: Map<string, Map<string, string>> | null;
  lastBoundsBySheet: Map<string, CellRange>;
  annotatedRangesBySheet: Map<string, CellRange[]>;
  totalCachedCells: number;
}

const spreadsheetCaches = new Map<string, SpreadsheetDocumentCache>();

function touchSpreadsheetCache(documentKey: string): SpreadsheetDocumentCache {
  let entry = spreadsheetCaches.get(documentKey);
  if (entry) {
    spreadsheetCaches.delete(documentKey);
    spreadsheetCaches.set(documentKey, entry);
    return entry;
  }
  entry = {
    viewState: null,
    currentRevisionKey: null,
    currentSheets: new Map(),
    previousRevisionKey: null,
    previousSheets: null,
    lastBoundsBySheet: new Map(),
    annotatedRangesBySheet: new Map(),
    totalCachedCells: 0,
  };
  spreadsheetCaches.set(documentKey, entry);
  if (spreadsheetCaches.size > MAX_CACHED_DOCUMENTS) {
    const oldest = spreadsheetCaches.keys().next();
    if (!oldest.done) spreadsheetCaches.delete(oldest.value);
  }
  return entry;
}

export function getSpreadsheetViewState(documentKey: string): SpreadsheetSavedViewState | null {
  return spreadsheetCaches.get(documentKey)?.viewState ?? null;
}

export function saveSpreadsheetViewState(
  documentKey: string,
  state: SpreadsheetSavedViewState,
): void {
  const entry = touchSpreadsheetCache(documentKey);
  entry.viewState = state;
}

function sameRange(a: CellRange, b: CellRange): boolean {
  return a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right;
}

export function recordSpreadsheetAnnotatedRange(
  documentKey: string,
  sheetKey: string,
  range: CellRange,
): void {
  const entry = touchSpreadsheetCache(documentKey);
  const existing = entry.annotatedRangesBySheet.get(sheetKey) ?? [];
  if (existing.some((candidate) => sameRange(candidate, range))) return;
  const next = [...existing, range].slice(-MAX_ANNOTATED_RANGES_PER_SHEET);
  entry.annotatedRangesBySheet.set(sheetKey, next);
}

export function getSpreadsheetTrackedRanges(
  documentKey: string,
  sheetKey: string,
): readonly CellRange[] {
  const entry = spreadsheetCaches.get(documentKey);
  if (!entry) return [];
  const ranges: CellRange[] = [];
  const lastBounds = entry.lastBoundsBySheet.get(sheetKey);
  if (lastBounds) ranges.push(lastBounds);
  const annotated = entry.annotatedRangesBySheet.get(sheetKey);
  if (annotated) {
    for (const range of annotated) {
      if (!ranges.some((candidate) => sameRange(candidate, range))) {
        ranges.push(range);
      }
    }
  }
  return ranges;
}

function advanceSpreadsheetRevision(
  entry: SpreadsheetDocumentCache,
  nextRevisionKey: string,
): void {
  if (entry.currentRevisionKey === nextRevisionKey) return;
  if (entry.currentRevisionKey !== null) {
    entry.previousRevisionKey = entry.currentRevisionKey;
    entry.previousSheets = entry.currentSheets;
  }
  entry.currentRevisionKey = nextRevisionKey;
  entry.currentSheets = new Map();
  entry.totalCachedCells = 0;
}

export function diffAndCacheSpreadsheetCells(
  documentKey: string,
  revisionKey: string,
  sheetKey: string,
  batches: readonly SpreadsheetCellBatch[],
): CellAddr[] {
  const entry = touchSpreadsheetCache(documentKey);
  advanceSpreadsheetRevision(entry, revisionKey);

  let currentSheet = entry.currentSheets.get(sheetKey);
  if (!currentSheet) {
    currentSheet = new Map();
    entry.currentSheets.set(sheetKey, currentSheet);
  }
  const previousSheet =
    entry.previousRevisionKey !== null && entry.previousRevisionKey !== revisionKey
      ? (entry.previousSheets?.get(sheetKey) ?? null)
      : null;

  const changed: CellAddr[] = [];
  const seenChanged = new Set<string>();

  for (const batch of batches) {
    const rowCount = batch.rows.length;
    const colCount = batch.rows.reduce((max, row) => Math.max(max, row.length), 0);
    if (rowCount > 0 && colCount > 0) {
      entry.lastBoundsBySheet.set(sheetKey, {
        top: batch.top,
        bottom: batch.top + rowCount - 1,
        left: batch.left,
        right: batch.left + colCount - 1,
      });
    }
    for (let rOffset = 0; rOffset < batch.rows.length; rOffset += 1) {
      const row = batch.rows[rOffset]!;
      const rowIndex = batch.top + rOffset;
      for (let cOffset = 0; cOffset < row.length; cOffset += 1) {
        const colIndex = batch.left + cOffset;
        const cellKey = `${rowIndex}:${colIndex}`;
        const nextValue = row[cOffset] ?? "";
        const alreadyRecorded = currentSheet.has(cellKey);

        if (!alreadyRecorded && previousSheet !== null && previousSheet.has(cellKey)) {
          const prevValue = previousSheet.get(cellKey);
          if (prevValue !== nextValue && !seenChanged.has(cellKey)) {
            seenChanged.add(cellKey);
            changed.push({ row: rowIndex, col: colIndex });
          }
        }

        if (alreadyRecorded) {
          currentSheet.set(cellKey, nextValue);
        } else if (entry.totalCachedCells < MAX_CELLS_PER_WORKBOOK) {
          currentSheet.set(cellKey, nextValue);
          entry.totalCachedCells += 1;
        }
      }
    }
  }

  return changed;
}

interface PdfDocumentCache {
  currentRevisionKey: string | null;
  currentNumPages: number;
  currentTextByPage: Map<number, string>;
  currentVisualByPage: Map<number, string>;
  previousRevisionKey: string | null;
  previousNumPages: number;
  previousTextByPage: Map<number, string> | null;
  previousVisualByPage: Map<number, string> | null;
}

const pdfCaches = new Map<string, PdfDocumentCache>();

function touchPdfCache(documentKey: string): PdfDocumentCache {
  let entry = pdfCaches.get(documentKey);
  if (entry) {
    pdfCaches.delete(documentKey);
    pdfCaches.set(documentKey, entry);
    return entry;
  }
  entry = {
    currentRevisionKey: null,
    currentNumPages: 0,
    currentTextByPage: new Map(),
    currentVisualByPage: new Map(),
    previousRevisionKey: null,
    previousNumPages: 0,
    previousTextByPage: null,
    previousVisualByPage: null,
  };
  pdfCaches.set(documentKey, entry);
  if (pdfCaches.size > MAX_CACHED_DOCUMENTS) {
    const oldest = pdfCaches.keys().next();
    if (!oldest.done) pdfCaches.delete(oldest.value);
  }
  return entry;
}

function advancePdfRevision(
  entry: PdfDocumentCache,
  nextRevisionKey: string,
  numPages: number,
): void {
  if (entry.currentRevisionKey === nextRevisionKey) {
    if (numPages > 0) entry.currentNumPages = numPages;
    return;
  }
  if (entry.currentRevisionKey !== null) {
    entry.previousRevisionKey = entry.currentRevisionKey;
    entry.previousNumPages = entry.currentNumPages;
    entry.previousTextByPage = entry.currentTextByPage;
    entry.previousVisualByPage = entry.currentVisualByPage;
  }
  entry.currentRevisionKey = nextRevisionKey;
  entry.currentNumPages = numPages;
  entry.currentTextByPage = new Map();
  entry.currentVisualByPage = new Map();
}

function normalizePdfPageText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function diffAndCachePdfPageTexts(
  documentKey: string,
  revisionKey: string,
  numPages: number,
  textByPage: ReadonlyMap<number, string>,
): number[] {
  const entry = touchPdfCache(documentKey);
  advancePdfRevision(entry, revisionKey, numPages);

  const hasPrevious =
    entry.previousRevisionKey !== null && entry.previousRevisionKey !== revisionKey;
  const changed: number[] = [];

  for (const [pageIndex, rawText] of textByPage) {
    const normalized = normalizePdfPageText(rawText);
    const alreadyRecorded = entry.currentTextByPage.has(pageIndex);
    if (hasPrevious && !alreadyRecorded) {
      if (pageIndex >= entry.previousNumPages && entry.previousNumPages > 0) {
        changed.push(pageIndex);
      } else if (entry.previousTextByPage?.has(pageIndex)) {
        if (entry.previousTextByPage.get(pageIndex) !== normalized) {
          changed.push(pageIndex);
        }
      }
    }
    entry.currentTextByPage.set(pageIndex, normalized);
  }

  return changed;
}

export function diffAndCachePdfPageVisual(
  documentKey: string,
  revisionKey: string,
  numPages: number,
  pageIndex: number,
  visualDigest: string,
): boolean {
  const entry = touchPdfCache(documentKey);
  advancePdfRevision(entry, revisionKey, numPages);

  const alreadyRecorded = entry.currentVisualByPage.has(pageIndex);
  entry.currentVisualByPage.set(pageIndex, visualDigest);

  if (alreadyRecorded) return false;
  if (entry.previousRevisionKey === null || entry.previousRevisionKey === revisionKey) {
    return false;
  }
  const prevDigest = entry.previousVisualByPage?.get(pageIndex);
  if (prevDigest === undefined) return false;
  return prevDigest !== visualDigest;
}

/** Computes a lightweight 32x32 visual digest of a rendered PDF page canvas. */
export function computeCanvasVisualDigest(sourceCanvas: HTMLCanvasElement): string | null {
  if (sourceCanvas.width === 0 || sourceCanvas.height === 0) return null;
  const sampleSize = 32;
  const sample = sourceCanvas.ownerDocument.createElement("canvas");
  sample.width = sampleSize;
  sample.height = sampleSize;
  const ctx = sample.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(sourceCanvas, 0, 0, sampleSize, sampleSize);
  const data = ctx.getImageData(0, 0, sampleSize, sampleSize).data;
  let hash = 2166136261;
  for (let index = 0; index < data.length; index += 4) {
    // Quantize slightly so minor subpixel antialiasing differences do not produce false positives.
    const r = (data[index]! >> 3) & 0x1f;
    const g = (data[index + 1]! >> 3) & 0x1f;
    const b = (data[index + 2]! >> 3) & 0x1f;
    const pixel = (r << 10) | (g << 5) | b;
    hash ^= pixel;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  sample.width = 0;
  return hash.toString(16);
}

export function clearFilePreviewDiffCachesForTest(): void {
  spreadsheetCaches.clear();
  pdfCaches.clear();
}
