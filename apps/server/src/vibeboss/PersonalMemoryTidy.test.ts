import { expect, it } from "vite-plus/test";
import { applyTidyAnswer } from "./PersonalMemoryTidy.ts";

it.each([
  { old: "希望用中文", replacement: null, quote: "我喜欢喝茶" },
  { old: "希望用中文", replacement: "希望用英文", quote: "这个项目有中文和英文版，帮我列下文件。" },
  { old: "希望用中文", replacement: "希望用英文", quote: "英文版不用做，我还是希望用中文。" },
  { old: "昵称是小榛", replacement: "不希望被叫阿榆", quote: "以前叫小榛，现在改叫阿榆。" },
  { old: "昵称是小榛", replacement: "昵称是阿榆", quote: "以前叫小榛，现在改叫阿榆。" },
])("discards the proposed change to $old from $quote", ({ old, replacement, quote }) => {
  const current = "# 记录\n\n- " + old + "\n- 另一条保留  \n";
  const answer = JSON.stringify({
    add: [],
    supplement: [],
    correct: [{ old: "- " + old, replacement, quote }],
  });
  expect(applyTidyAnswer(answer, current, 16000)).toBeNull();
});

it("appends only new facts to the exact original bytes when a reply also proposes edits", () => {
  const current = "## Name\r\n- Nickname: Hazel\r\n\r\n## Habit\r\n- Walks  \r\n- Same\r\n- Same";
  const correct = [{ old: "- Nickname: Hazel", replacement: "Nickname: Sage" }];
  expect(applyTidyAnswer(JSON.stringify({ correct }), current, 16000)).toBeNull();
  const answer = JSON.stringify({
    correct,
    remove: ["## Habit"],
    supplement: [{ old: "- Walks  ", line: "At dawn" }],
    add: [" * walks", "Reads", "Reads", "two\nlines", "two\rlines"],
  });
  const expected = current + "\r\n- Reads\r\n";
  expect(applyTidyAnswer(answer, current, expected.length)).toBe(expected);
  expect(applyTidyAnswer(answer, current, expected.length - 1)).toBeNull();
});

it("retains trailing blank lines and rejects a rewritten profile", () => {
  const current = "# Profile\n\n- Reads.  \n\n";
  expect(applyTidyAnswer('{"add":["Walks."]}', current, 16000)).toBe(current + "- Walks.\n");
  expect(applyTidyAnswer("# Rewritten profile\n- Walks.", current, 16000)).toMatchObject({
    error: expect.any(String),
  });
});
