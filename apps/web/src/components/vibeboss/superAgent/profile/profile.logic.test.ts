import { superAgentLevel } from "@t3tools/contracts/vibebossSuperAgent";
import { describe, expect, it } from "vite-plus/test";

import {
  editedIndex,
  groupPassages,
  layoutPassage,
  levelUpTimeline,
  meterFill,
  restoreMarks,
  splitMarks,
  stripMarks,
} from "./profile.logic";

describe("marks", () => {
  it("splits marked phrases and leaves lone equals signs alone", () => {
    expect(splitMarks("==我先说结论==，再说为什么。")).toEqual([
      { text: "我先说结论", marked: true },
      { text: "，再说为什么。", marked: false },
    ]);
    expect(splitMarks("a == b == c")).toEqual([{ text: "a == b == c", marked: false }]);
    expect(stripMarks("你是==方哥==，==产品经理==")).toBe("你是方哥，产品经理");
  });

  it("tells stressed words from marked ones, also after an edit", () => {
    const source = "**合并**前==先问你==。";
    expect(splitMarks(source)).toEqual([
      { text: "合并", marked: false, strong: true },
      { text: "前", marked: false },
      { text: "先问你", marked: true },
      { text: "。", marked: false },
    ]);
    expect(stripMarks(source)).toBe("合并前先问你。");
    expect(restoreMarks("合并和发版前先问你。", source)).toBe("**合并**和发版前==先问你==。");
  });

  it("puts marks back on the phrases an edit kept, and only on those", () => {
    const source = "你是==方哥==，==产品经理==。";
    expect(restoreMarks("产品经理方哥，方哥拍视频。", source)).toBe(
      "==产品经理====方哥==，方哥拍视频。",
    );
    expect(restoreMarks("换了一句。", source)).toBe("换了一句。");
    expect(restoreMarks(stripMarks(source), source)).toBe(source);
  });
});

describe("layoutPassage", () => {
  it("keeps a short clause that ends the first sentence on one line", () => {
    const layout = layoutPassage("你是==方哥==，产品经理，没写过代码。业余做自己的软件。", []);
    if (layout.kind !== "prose") throw new Error("expected prose");
    expect(layout.pieces).toEqual([
      { text: "你是", marked: false },
      { text: "方哥", marked: true },
      { text: "，产品经理，", marked: false },
      { text: "没写过代码。", marked: false, unbroken: true },
      { text: "业余做自己的软件。", marked: false },
    ]);
  });

  it("sets out the user's own words one by one", () => {
    const passage = "你常说的词：分电脑＝公司那台，WebBoss、VB＝VibeBoss，小帮＝程小帮";
    const words = ["小帮＝程小帮", "分电脑＝公司那台", "WebBoss、VB＝VibeBoss", "没写在这段里"];
    expect(layoutPassage(passage, words)).toEqual({
      kind: "terms",
      lead: "你常说的词：",
      terms: ["分电脑＝公司那台，", "WebBoss、VB＝VibeBoss，", "小帮＝程小帮"],
    });
    expect(layoutPassage("小帮和分电脑都在用。", ["小帮", "分电脑"]).kind).toBe("prose");
  });
});

describe("experience", () => {
  it("fills the bar by points and never past the end", () => {
    expect(meterFill({ points: 347, target: 436 })).toBeCloseTo(0.79587, 5);
    expect(meterFill({ points: 0, target: 100 })).toBe(0);
    expect(meterFill({ points: 500, target: 436 })).toBe(1);
  });

  it("keeps the points left over after a level up", () => {
    const frames = levelUpTimeline(
      { level: 14, points: 347, target: 436 },
      { level: 15, points: 11, target: 489 },
    );
    expect(frames.map(({ at, step }) => [at, step])).toEqual([
      [0, "hold"],
      [140, "fill"],
      [680, "full"],
      [840, "burst"],
      [2390, null],
    ]);
    expect(frames[2]!.level).toEqual({ level: 14, points: 436, target: 436 });
    expect(frames[3]!.level).toEqual({ level: 15, points: 11, target: 489 });
    expect(frames[3]!.fill).toBeCloseTo(11 / 489, 5);
  });

  it("shows the first finished card as level 2", () => {
    const [, , , burst] = levelUpTimeline(superAgentLevel([]), superAgentLevel(["small"]));
    expect(burst!.level).toEqual({ level: 2, points: 0, target: 112 });
  });
});

it("groups neighbours under one heading and keeps their places in the chapter", () => {
  const passages = [
    { id: "a", text: "" },
    { id: "b", text: "", group: "汇报" },
    { id: "c", text: "", group: "汇报" },
    { id: "d", text: "", group: "验收" },
  ];
  expect(
    groupPassages(passages).map(({ at, heading, passages: own }) => [at, heading, own.length]),
  ).toEqual([
    [0, undefined, 1],
    [1, "汇报", 2],
    [3, "验收", 1],
  ]);
});

describe("editedIndex", () => {
  it("follows the passage, or keeps its place when the passage was renumbered", () => {
    const passages = [
      { id: "a", text: "" },
      { id: "b", text: "" },
    ];
    expect(editedIndex(passages, { id: "b", index: 0 })).toBe(1);
    expect(editedIndex(passages, { id: "gone", index: 5 })).toBe(1);
    expect(editedIndex(passages, null)).toBe(-1);
  });
});
