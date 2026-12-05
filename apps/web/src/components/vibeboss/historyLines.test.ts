import { describe, expect, it } from "vite-plus/test";

import { collapseLines, pairLines } from "./historyLines";

describe("pairLines", () => {
  it("puts an edited line right under its old text and marks the changed characters", () => {
    const lines = pairLines(
      ["- 写完自己跑一遍测试就算完成。", "- 新的一行"],
      ["- 写完统一交 @QA：审代码、跑测试。"],
    );
    expect(lines.map((line) => line.kind)).toEqual(["add", "add", "del"]);
    const paired = pairLines(["- 写完统一交 @QA 审代码。"], ["- 写完统一交 @QA：审代码。"]);
    expect(paired).toEqual([
      { kind: "del", text: "- 写完统一交 @QA：审代码。", mark: [11, 12] },
      { kind: "add", text: "- 写完统一交 @QA 审代码。", mark: [11, 12] },
    ]);
  });

  it("leaves unrelated lines unpaired", () => {
    expect(pairLines(["abc"], ["xyz"])).toEqual([
      { kind: "add", text: "abc", mark: null },
      { kind: "del", text: "xyz", mark: null },
    ]);
  });
});

describe("collapseLines", () => {
  it("keeps one removed line visible when the first lines are all additions", () => {
    const lines = pairLines(["a1", "a2", "a3", "a4"], ["zz"]);
    const shown = collapseLines(lines);
    expect(shown).toHaveLength(3);
    expect(shown.some((line) => line.kind === "del")).toBe(true);
    expect(shown.some((line) => line.kind === "add")).toBe(true);
  });

  it("never cuts an edited line from its new text", () => {
    const lines = pairLines(["n1", "n2", "- 改了半句的那一行 B"], ["- 改了半句的那一行 A"]);
    const reordered = [lines[0]!, lines[1]!, lines[2]!, lines[3]!];
    expect(reordered[2]!.kind).toBe("del");
    expect(collapseLines(reordered)).toHaveLength(4);
  });
});
