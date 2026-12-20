import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  clearFilePreviewDiffCachesForTest,
  diffAndCachePdfPageTexts,
  diffAndCachePdfPageVisual,
  diffAndCacheSpreadsheetCells,
  getSpreadsheetTrackedRanges,
  getSpreadsheetViewState,
  recordSpreadsheetAnnotatedRange,
  saveSpreadsheetViewState,
} from "./filePreviewDiffCache";

describe("filePreviewDiffCache", () => {
  beforeEach(() => {
    clearFilePreviewDiffCachesForTest();
  });

  it("preserves spreadsheet sheet and scroll view state across remounts", () => {
    saveSpreadsheetViewState("doc:quotes", {
      sheetName: "报价明细",
      sheetIndex: 1,
      scrollLeft: 48,
      scrollTop: 320,
    });
    expect(getSpreadsheetViewState("doc:quotes")).toEqual({
      sheetName: "报价明细",
      sheetIndex: 1,
      scrollLeft: 48,
      scrollTop: 320,
    });
  });

  it("highlights only changed cells on a new spreadsheet revision and ignores unchanged reloads", () => {
    const initial = diffAndCacheSpreadsheetCells("doc:quotes", "rev-1", "报价明细", [
      {
        top: 2,
        left: 1,
        rows: [
          ["嘉兴", "1680", "2180"],
          ["苏州", "2280", "2880"],
        ],
      },
    ]);
    expect(initial).toEqual([]);

    // Same revision (e.g. tab switch or re-paint) never produces false highlights.
    const sameRevision = diffAndCacheSpreadsheetCells("doc:quotes", "rev-1", "报价明细", [
      {
        top: 2,
        left: 1,
        rows: [
          ["嘉兴", "1680", "2180"],
          ["苏州", "2280", "2880"],
        ],
      },
    ]);
    expect(sameRevision).toEqual([]);

    // New revision where C3 and C4 changed (-8%) while other cells stayed identical.
    const nextRevision = diffAndCacheSpreadsheetCells("doc:quotes", "rev-2", "报价明细", [
      {
        top: 2,
        left: 1,
        rows: [
          ["嘉兴", "1546", "2180"],
          ["苏州", "2098", "2880"],
        ],
      },
    ]);
    expect(nextRevision).toEqual([
      { row: 2, col: 2 },
      { row: 3, col: 2 },
    ]);

    // A subsequent revision with no actual value changes yields no highlight.
    const unchangedRev3 = diffAndCacheSpreadsheetCells("doc:quotes", "rev-3", "报价明细", [
      {
        top: 2,
        left: 1,
        rows: [
          ["嘉兴", "1546", "2180"],
          ["苏州", "2098", "2880"],
        ],
      },
    ]);
    expect(unchangedRev3).toEqual([]);
  });

  it("tracks annotated ranges alongside visible bounds", () => {
    diffAndCacheSpreadsheetCells("doc:quotes", "rev-1", "报价明细", [
      { top: 0, left: 0, rows: [["A1"]] },
    ]);
    recordSpreadsheetAnnotatedRange("doc:quotes", "报价明细", {
      top: 2,
      bottom: 7,
      left: 1,
      right: 3,
    });
    expect(getSpreadsheetTrackedRanges("doc:quotes", "报价明细")).toEqual([
      { top: 0, bottom: 0, left: 0, right: 0 },
      { top: 2, bottom: 7, left: 1, right: 3 },
    ]);
  });

  it("highlights PDF pages only when text or visual digest actually changed on a new revision", () => {
    expect(
      diffAndCachePdfPageTexts(
        "doc:itinerary",
        "rev-1",
        2,
        new Map([
          [0, "Cancellation policy: 15 days prior."],
          [1, "Day 2 schedule"],
        ]),
      ),
    ).toEqual([]);

    // Same content on new revision -> no highlight.
    expect(
      diffAndCachePdfPageTexts(
        "doc:itinerary",
        "rev-2",
        2,
        new Map([
          [0, "Cancellation policy: 15 days prior."],
          [1, "Day 2 schedule"],
        ]),
      ),
    ).toEqual([]);

    // Text change on page 0 -> only page 0 highlighted.
    expect(
      diffAndCachePdfPageTexts(
        "doc:itinerary",
        "rev-3",
        2,
        new Map([
          [0, "Cancellation policy: 10 days prior."],
          [1, "Day 2 schedule"],
        ]),
      ),
    ).toEqual([0]);

    // Visual-only change (e.g. chart bar height updated) detected via canvas digest.
    expect(diffAndCachePdfPageVisual("doc:chart", "rev-1", 1, 0, "aaa111")).toBe(false);
    expect(diffAndCachePdfPageVisual("doc:chart", "rev-2", 1, 0, "aaa111")).toBe(false);
    expect(diffAndCachePdfPageVisual("doc:chart", "rev-3", 1, 0, "bbb222")).toBe(true);
  });
});
