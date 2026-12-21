import { describe, expect, it } from "vite-plus/test";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";

import {
  buildMessageContext,
  previewAnnotationContextReference,
  reviewCommentContextReference,
} from "~/lib/composerContextRecords";
import {
  boundSpreadsheetCellsFetchRange,
  buildPdfRegionPreviewAnnotation,
  buildPdfTextReviewComment,
  buildSpreadsheetReviewComment,
  formatPdfPageRangeLabel,
  formatPdfRegionPageUrl,
  formatSpreadsheetA1Range,
  formatSpreadsheetRangeLabel,
  formatSpreadsheetRowsAsTsv,
  isPdfTextReviewComment,
  isSpreadsheetReviewComment,
  parseSpreadsheetRangeLabel,
  resolveFileAnnotationPopoverPosition,
  resolveFileAnnotationToolbarPosition,
  parsePdfPageRangeLabel,
  parsePdfRegionAnnotationLocation,
  summarizeSpreadsheetRowsForPopover,
} from "./filePreviewAnnotation";

describe("filePreviewAnnotation", () => {
  it("builds PDF text review comments with file: sectionId, page rangeLabel, and text fence", () => {
    const comment = buildPdfTextReviewComment({
      id: "pdf-comment-1",
      filePath: "docs/华东五日高星行程方案.pdf",
      startPage: 2,
      selectedText: "  成团前 15 天可免费取消  \r\n  出发前 7 天内不退房费 ",
      comment: "放宽到提前 10 天免费取消",
    });

    expect(comment).toEqual({
      id: "pdf-comment-1",
      sectionId: "file:docs/华东五日高星行程方案.pdf",
      sectionTitle: "File comment",
      filePath: "docs/华东五日高星行程方案.pdf",
      startIndex: 1,
      endIndex: 1,
      rangeLabel: "Page 2",
      text: "放宽到提前 10 天免费取消",
      diff: "成团前 15 天可免费取消\n出发前 7 天内不退房费",
      fenceLanguage: "text",
    });
    expect(isPdfTextReviewComment(comment!)).toBe(true);
    expect(isSpreadsheetReviewComment(comment!)).toBe(false);
  });

  it("marks empty-comment PDF text selections as File excerpt", () => {
    const excerpt = buildPdfTextReviewComment({
      id: "pdf-quote-1",
      filePath: "docs/plan.pdf",
      startPage: 1,
      endPage: 2,
      selectedText: "跨页摘录内容",
      comment: "   ",
    });

    expect(excerpt?.sectionTitle).toBe("File excerpt");
    expect(excerpt?.rangeLabel).toBe("Page 1 to 2");
    expect(excerpt?.startIndex).toBe(0);
    expect(excerpt?.endIndex).toBe(1);
    expect(parsePdfPageRangeLabel(excerpt!.rangeLabel)).toEqual({ startPage: 1, endPage: 2 });
    expect(formatPdfPageRangeLabel(3, 1)).toBe("Page 1 to 3");
  });

  it("builds spreadsheet review comments with sheet!range label and tsv fence", () => {
    const comment = buildSpreadsheetReviewComment({
      id: "xlsx-comment-1",
      filePath: "pricing/2026Q3_华东合作酒店报价单.xlsx",
      sheetName: "报价明细",
      range: { top: 2, left: 1, bottom: 7, right: 3 },
      rows: [
        ["杭州", "¥2,680", "¥3,280"],
        ["嘉兴", "¥1,680", "¥2,180"],
      ],
      comment: "结算价统一下浮 8%",
    });

    expect(comment).toEqual({
      id: "xlsx-comment-1",
      sectionId: "file:pricing/2026Q3_华东合作酒店报价单.xlsx",
      sectionTitle: "File comment",
      filePath: "pricing/2026Q3_华东合作酒店报价单.xlsx",
      startIndex: 2,
      endIndex: 7,
      rangeLabel: "报价明细!B3:D8",
      text: "结算价统一下浮 8%",
      diff: "杭州\t¥2,680\t¥3,280\n嘉兴\t¥1,680\t¥2,180",
      fenceLanguage: "tsv",
    });
    expect(isSpreadsheetReviewComment(comment)).toBe(true);
    expect(isPdfTextReviewComment(comment)).toBe(false);
    expect(formatSpreadsheetA1Range({ top: 0, left: 0, bottom: 0, right: 0 })).toBe("A1");
    expect(formatSpreadsheetRangeLabel("报价明细", { top: 2, left: 1, bottom: 2, right: 1 })).toBe(
      "报价明细!B3",
    );
  });

  it("bounds giant spreadsheet selections and sanitizes TSV cells", () => {
    const bounded = boundSpreadsheetCellsFetchRange(
      { top: 0, left: 0, bottom: 1_048_575, right: 0 },
      { top: 0, left: 0, bottom: 15, right: 5 },
    );
    expect(bounded).toEqual({
      fetchRange: { top: 0, left: 0, bottom: 15, right: 0 },
      truncated: false,
    });

    const capped = boundSpreadsheetCellsFetchRange(
      { top: 0, left: 0, bottom: 250, right: 40 },
      undefined,
    );
    expect(capped).toEqual({
      fetchRange: { top: 0, left: 0, bottom: 99, right: 29 },
      truncated: true,
    });

    expect(formatSpreadsheetRowsAsTsv([["a\nb", "c\td"]], true)).toBe("a b\tc d\n…");
    expect(
      summarizeSpreadsheetRowsForPopover([
        ["杭州", "¥2,680", ""],
        ["苏州", "¥2,280", "含单早"],
      ]),
    ).toBe("杭州 | ¥2,680 / 苏州 | ¥2,280 | 含单早");
  });

  it("builds and parses PDF region preview annotations and projects full context for providers", () => {
    const annotation = buildPdfRegionPreviewAnnotation({
      id: "pdf-region-1",
      filePath: "docs/plan.pdf",
      pageNumber: 1,
      box: { left: 12.34, top: 25.67, width: 60.12, height: 30.89 },
      cssRect: { x: 70, y: 180, width: 340, height: 220 },
      comment: "把预算柱状图数值下调 8%",
      screenshot: {
        dataUrl:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
        width: 680,
        height: 440,
      },
    });

    expect(annotation.pageUrl).toBe(
      formatPdfRegionPageUrl("docs/plan.pdf", 1, {
        left: 12.3,
        top: 25.7,
        width: 60.1,
        height: 30.9,
      }),
    );
    expect(parsePdfRegionAnnotationLocation(annotation.pageUrl)).toEqual({
      filePath: "docs/plan.pdf",
      pageNumber: 1,
      box: { left: 12.3, top: 25.7, width: 60.1, height: 30.9 },
    });

    const pdfText = buildPdfTextReviewComment({
      id: "pdf-text-1",
      filePath: "docs/plan.pdf",
      startPage: 1,
      selectedText: "每团 12–16 人",
      comment: "改成 8–12 人",
    })!;
    const excelCells = buildSpreadsheetReviewComment({
      id: "xlsx-1",
      filePath: "pricing/quotes.xlsx",
      sheetName: "报价明细",
      range: { top: 2, left: 1, bottom: 4, right: 3 },
      rows: [["杭州", "¥2,680", "¥3,280"]],
      comment: "核对价格",
    });

    const refs = [
      reviewCommentContextReference(pdfText),
      previewAnnotationContextReference(annotation),
      reviewCommentContextReference(excelCells),
    ];
    const messageText = refs
      .map((ref) => `[${ref.label}](t3-context://v1/${ref.kind}/${ref.contextId})`)
      .join(" ");
    const context = buildMessageContext({
      terminalContexts: [],
      reviewComments: [pdfText, excelCells],
      previewAnnotations: [annotation],
      attachments: [
        {
          attachment: {
            type: "image",
            id: annotation.id,
            name: `preview-annotation-${annotation.id}.png`,
            mimeType: "image/png",
            sizeBytes: 70,
            previewUrl: annotation.screenshot!.dataUrl,
            file: null,
          },
          attachmentId: annotation.id,
        },
      ],
    });

    const providerText = projectComposerContextForProvider({
      text: messageText,
      records: context?.records ?? [],
    });

    expect(providerText).toContain("file: docs/plan.pdf");
    expect(providerText).toContain("range: Page 1 (0-0)");
    expect(providerText).toContain("改成 8–12 人");
    expect(providerText).toContain("每团 12–16 人");
    expect(providerText).toContain("docs/plan.pdf#page=1&region=12.3%,25.7%,60.1%,30.9%");
    expect(providerText).toContain("x=12.3%, y=25.7%, w=60.1%, h=30.9%");
    expect(providerText).toContain("把预算柱状图数值下调 8%");
    expect(providerText).toContain(`screenshot: ref=image_${annotation.id}`);
    expect(providerText).toContain("file: pricing/quotes.xlsx");
    expect(providerText).toContain("range: 报价明细!B3:D5 (2-4)");
    expect(providerText).toContain("tsv:");
    expect(providerText).toContain("杭州\t¥2,680\t¥3,280");
    expect(providerText).toContain("核对价格");
  });
});

describe("annotation placement", () => {
  const bounds = { left: 0, top: 0, right: 800, bottom: 600 };
  const viewport = { width: 1000, height: 700 };
  const size = { width: 120, height: 30 };

  it("centers the toolbar under the selection and flips above when there is no room", () => {
    const below = resolveFileAnnotationToolbarPosition({
      selection: { left: 200, top: 100, right: 400, bottom: 120 },
      bounds,
      size,
      viewport,
    });
    expect(below).toEqual({ x: 240, y: 128 });
    const above = resolveFileAnnotationToolbarPosition({
      selection: { left: 200, top: 540, right: 400, bottom: 580 },
      bounds,
      size,
      viewport,
    });
    expect(above).toEqual({ x: 240, y: 502 });
  });

  it("centers the card on the anchor and keeps it inside the window", () => {
    expect(
      resolveFileAnnotationPopoverPosition({
        anchor: { x: 300, y: 120 },
        size: { width: 344, height: 200 },
        viewport,
      }),
    ).toEqual({ x: 128, y: 128 });
    expect(
      resolveFileAnnotationPopoverPosition({
        anchor: { x: 20, y: 120 },
        size: { width: 344, height: 200 },
        viewport,
      }).x,
    ).toBe(12);
  });

  it("reads a sheet range label back into a cell range", () => {
    expect(parseSpreadsheetRangeLabel("Sheet 1!B3:D5")).toEqual({
      sheetName: "Sheet 1",
      range: { top: 2, left: 1, bottom: 4, right: 3 },
    });
    expect(parseSpreadsheetRangeLabel("nonsense")).toBeNull();
  });
});
