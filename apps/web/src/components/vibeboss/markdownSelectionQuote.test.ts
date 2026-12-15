import { describe, expect, it } from "vite-plus/test";

import { markdownSelectionQuoteToAppend } from "./markdownSelectionQuote";

describe("markdownSelectionQuoteToAppend", () => {
  it("quotes each rendered line under the file path", () => {
    expect(
      markdownSelectionQuoteToAppend("", {
        path: "docs/draft.md",
        text: "  行程中盯着，替用户**办到**。\n\n 出发当天起，  提醒\n",
      }),
    ).toBe("`docs/draft.md` 里这段：\n> 行程中盯着，替用户**办到**。\n> 出发当天起， 提醒\n\n");
  });

  it("starts on a new line after an existing draft and ignores blank selections", () => {
    expect(markdownSelectionQuoteToAppend("改一下", { path: "a.md", text: "x" })).toBe(
      "\n`a.md` 里这段：\n> x\n\n",
    );
    expect(markdownSelectionQuoteToAppend("", { path: "a.md", text: " \n " })).toBeNull();
  });
});
