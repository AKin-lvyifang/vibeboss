import { isFileQuoteReviewComment } from "@t3tools/shared/reviewCommentFormat";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMarkdownSelectionExcerpt,
  markdownSelectionLineRange,
} from "./markdownSelectionQuote";

const DRAFT = [
  "# 第三节 产品定义",
  "",
  "行程中盯着，替用户**办到拿到回执**。",
  "",
  "- 出发当天起，提醒值机和登机口变化",
  "- 航班延误时主动改签",
  "",
  "结尾段落第一行",
  "接着第二行。",
].join("\n");

describe("markdownSelectionLineRange", () => {
  it("maps rendered lines with bold and list markers back to their source lines", () => {
    expect(
      markdownSelectionLineRange(
        DRAFT,
        "行程中盯着，替用户办到拿到回执。\n\n出发当天起，提醒值机和登机口变化",
      ),
    ).toEqual({ startLine: 3, endLine: 5 });
  });

  it("keeps angle brackets the reader selected instead of treating them as HTML tags", () => {
    expect(
      markdownSelectionLineRange("Read &lt;warning&gt; now\n\nRead now", "Read <warning> now"),
    ).toEqual({ startLine: 1, endLine: 1 });
  });

  it("covers every source line of a wrapped paragraph and part of one line", () => {
    expect(markdownSelectionLineRange(DRAFT, "结尾段落第一行 接着第二行。")).toEqual({
      startLine: 8,
      endLine: 9,
    });
    expect(markdownSelectionLineRange("# 价格\n\n今天的价格是 100 元。", "价格是 100")).toEqual({
      startLine: 3,
      endLine: 3,
    });
    expect(markdownSelectionLineRange("第一行写到这里\n第二行再继续", "到这里 第二行")).toEqual({
      startLine: 1,
      endLine: 2,
    });
    expect(markdownSelectionLineRange("- 上海：出发\n- 北京：出发", "出发")).toBeNull();
    expect(markdownSelectionLineRange(DRAFT, "延误时")).toEqual({ startLine: 6, endLine: 6 });
  });
});

describe("buildMarkdownSelectionExcerpt", () => {
  it("builds a file excerpt carrying the path and the source lines", () => {
    const excerpt = buildMarkdownSelectionExcerpt({
      id: "file-comment-1",
      filePath: "docs/draft.md",
      contents: DRAFT,
      selectedText: "替用户办到拿到回执。",
    });
    expect(excerpt).toMatchObject({
      filePath: "docs/draft.md",
      rangeLabel: "L3",
      diff: "行程中盯着，替用户**办到拿到回执**。",
    });
    expect(excerpt && isFileQuoteReviewComment(excerpt)).toBe(true);
  });

  it("sends text it cannot place as selected, without a line range", () => {
    expect(
      buildMarkdownSelectionExcerpt({
        id: "file-comment-2",
        filePath: "docs/draft.md",
        contents: DRAFT,
        selectedText: "渲染出来才有的文字",
      }),
    ).toMatchObject({ rangeLabel: "", diff: "渲染出来才有的文字" });
    expect(
      buildMarkdownSelectionExcerpt({
        id: "x",
        filePath: "a.md",
        contents: DRAFT,
        selectedText: " ",
      }),
    ).toBeNull();
  });
});
