import { memoryProposalExamples } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { diffInline, diffLines, pendingItems, proposalHeading } from "./memoryProposal.logic";

describe("diffInline", () => {
  it("marks only the words between the shared start and end", () => {
    expect(diffInline("授权后交 @backend（派给 Codex）。", "授权后交 @QA 跑发版脚本。")).toEqual({
      before: [
        { text: "授权后交 @", changed: false },
        { text: "backend（派给 Codex）", changed: true },
        { text: "。", changed: false },
      ],
      after: [
        { text: "授权后交 @", changed: false },
        { text: "QA 跑发版脚本", changed: true },
        { text: "。", changed: false },
      ],
    });
  });

  it("marks a pure insertion on the new side only", () => {
    expect(diffInline("交 QA。", "交 QA 跑脚本。")).toEqual({
      before: [
        { text: "交 QA", changed: false },
        { text: "。", changed: false },
      ],
      after: [
        { text: "交 QA", changed: false },
        { text: " 跑脚本", changed: true },
        { text: "。", changed: false },
      ],
    });
  });
});

describe("diffLines", () => {
  it("drops the lines both sides share and pairs the rest", () => {
    const lines = diffLines(
      "## 写代码\n- 交 @backend\n- 写完交 @QA",
      "## 写代码\n- 交 @QA\n- 写完交 @QA",
    );
    expect(lines.map((line) => line.sign)).toEqual(["-", "+"]);
    expect(lines[0]?.segments.find((part) => part.changed)?.text).toBe("backend");
    expect(lines[1]?.segments.find((part) => part.changed)?.text).toBe("QA");
  });

  it("shows a new line as added and a removed line as removed", () => {
    expect(diffLines("", "新的一条")).toEqual([
      { sign: "+", segments: [{ text: "新的一条", changed: false }] },
    ]);
    expect(diffLines("旧的一条", "")).toEqual([
      { sign: "-", segments: [{ text: "旧的一条", changed: false }] },
    ]);
  });
});

describe("proposalHeading", () => {
  it("counts what is left and names rule changes and handled cards", () => {
    expect(proposalHeading(memoryProposalExamples.standards)).toEqual({
      kind: "pending",
      count: 3,
      many: true,
    });
    expect(proposalHeading(memoryProposalExamples.personal)).toEqual({
      kind: "pending",
      count: 1,
      many: false,
    });
    expect(proposalHeading(memoryProposalExamples.rules)).toEqual({ kind: "rules" });
    expect(proposalHeading(memoryProposalExamples.partial)).toEqual({
      kind: "pending",
      count: 1,
      many: true,
    });
    expect(pendingItems(memoryProposalExamples.partial).map((item) => item.itemId)).toEqual([
      "hud",
    ]);
    expect(proposalHeading(memoryProposalExamples.autoUndone)).toEqual({ kind: "done" });
  });
});
