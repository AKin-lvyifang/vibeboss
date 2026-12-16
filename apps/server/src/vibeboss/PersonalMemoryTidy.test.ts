import { expect, it } from "vite-plus/test";
import type { MergeInput } from "./PersonalMemoryFacts.ts";
import { applyTidyAnswer } from "./PersonalMemoryTidy.ts";

function input(current: string): MergeInput {
  return {
    current,
    exclusions: "",
    protectedLines: [],
    candidates: ["Walks", "Reads", "Reads"].map((line, i) => ({
      id: "c" + (i + 1),
      line,
      topic: line,
      category: "habits",
      kind: "stated",
      count: 1,
    })),
  };
}

it("only appends selected new facts under one final heading, preserving the original bytes", () => {
  const old = "## Name\r\n- Nickname: Hazel\r\n\r\n## Habit\r\n- Walks  \r\n- Same\r\n- Same";
  const answer = JSON.stringify({
    language: "zh",
    items: [{ id: "c1" }, { id: "c2" }, { id: "c3" }, { id: "o2" }, { id: "unknown" }],
    correct: [{ old: "Nickname: Hazel", replacement: "Nickname: Sage" }],
    remove: ["## Habit"],
  });
  const expected = old + "\r\n\r\n## 补充记录\r\n- Reads\r\n";
  expect(applyTidyAnswer(answer, input(old), expected.length)).toEqual({
    text: expected,
    count: 1,
  });
  expect(applyTidyAnswer(answer, input(old), expected.length - 1)).toHaveProperty("error");
  expect(applyTidyAnswer(answer, input(expected), 16000)).toBeNull();
  const another = "# 记录\n\n## 补充记录\n- Walks  \n\n";
  expect(applyTidyAnswer(answer, input(another), 16000)).toEqual({
    text: another + "- Reads\n",
    count: 1,
  });
});

it("rejects rewrites, invented corrections and IDs without supporting candidates", () => {
  const profile = input("## Name\n- Nickname: Hazel\n");
  expect(applyTidyAnswer("# Rewritten profile\n- Walks.", profile, 16000)).toHaveProperty("error");
  expect(
    applyTidyAnswer(
      '{"items":[{"line":"Nickname: Sage"},{"id":"o2"}],"correct":[{"replacement":"Sage"}]}',
      profile,
      16000,
    ),
  ).toBeNull();
});
