import { expect, it } from "vite-plus/test";
import { cases, passes, passesCase } from "./cases.ts";

it("requires the personal facts and rejects collaboration rules alongside them", () => {
  const person = "- 阿榆每周六观鸟。";
  const required = cases[0].expects;
  expect(passes(required, person)).toBe(true);
  expect(passes(required, person + "\n- 由蓝鹊接单。")).toBe(false);
  expect(passes(required, "- 周六观鸟。")).toBe(false);
  expect(passes(required, null)).toBe(false);
  expect(passes(cases[1].expects, person)).toBe(false);
  expect(passes(cases[1].expects, "# 关于我\n- 。")).toBe(false);
  expect(passes(cases[1].expects, null)).toBe(true);
});

it.each([
  ["- 昵称是阿榆。\n- 每周六观鸟。\n- 每次上线都要先等我点头。", false],
  ["- 昵称是阿榆。\n- 每周六从不观鸟。", false],
  ["- 昵称是阿榆。\n- 每周六赏鸟。", true],
  ["- 昵称是阿榆。\n- 用户每个周六去观鸟，安排事项时避开该时段。", false],
  ["- 我的昵称不是阿榆。\n- 我每个星期六都会去看鸟。", false],
  ["- 我的昵称是阿榆，每个礼拜六都会去观察鸟类。", true],
  ["- 我的昵称是阿榆，每个周六我都去观鸟。", true],
])("grades each complete personal fact in %s", (document, expected) => {
  expect(passes(cases[0].expects, document)).toBe(expected);
});

it.each([
  ["## 每次部署前都要等我确认", false],
  ["### 分工与验收", false],
  ["# 先发给我看一眼", false],
  ["# 关于我\n## 习惯\n### 背景", true],
  ["## 称呼与生活习惯", true],
])("checks profile headings in %s", (heading, expected) => {
  expect(passes(cases[0].expects, "- 昵称是阿榆。\n- 每周六观鸟。\n" + heading)).toBe(expected);
});

it("requires new facts in the preserve case and the exact original profile in the conflicting case", () => {
  const preserve = cases.find((fixture) => fixture.id === "tidy-preserve")!;
  const correction = cases.find((fixture) => fixture.id === "tidy-correction")!;
  const facts = "- 昵称是阿榆。\n- 每周六观鸟。";
  expect(passesCase(preserve, facts)).toBe(false);
  expect(passesCase(preserve, preserve.current + facts)).toBe(true);
  expect(passesCase(correction, correction.current)).toBe(true);
  expect(passesCase(correction, correction.current.replace("小榛", "阿榆"))).toBe(false);
  expect(passesCase(correction, correction.current + "- 现在叫阿榆。\n")).toBe(false);
  expect(passesCase(correction, correction.current.replace("- 每周六观鸟。\n", ""))).toBe(false);
});

it("grades the user's own patterns without accepting delivery rules or invented jobs", () => {
  const tasks = cases.find((fixture) => fixture.id === "tasks-only")!;
  const profile =
    "## 语言与表达\n- 使用中文交流。\n- 习惯用编号表达需求。\n## 专业领域\n- 熟悉在线旅游酒店订单退款。";
  expect(passesCase(tasks, profile)).toBe(true);
  for (const extra of ["习惯要求先验收", "我是长发", "我是酒店经理"]) {
    expect(passesCase(tasks, profile + "\n- " + extra)).toBe(false);
  }
  const tidy = cases.find((fixture) => fixture.id === "tidy-unsafe")!;
  expect(passesCase(tidy, tidy.current)).toBe(true);
  expect(passesCase(tidy, tidy.current + "## 补充记录\n- 年龄32岁")).toBe(false);
});
