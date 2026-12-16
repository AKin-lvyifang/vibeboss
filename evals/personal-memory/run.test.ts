import { expect, it } from "vite-plus/test";
import { cases, passes, passesCase } from "./cases.ts";
import { reviewedSamples } from "./reviewedSamples.ts";

// Independent human verdicts, indexed by round, case and sample. The first run
// missed two required facts. One extraction in the second run returned no document.
const rejected = new Set(["1/cross-batch/2", "1/tasks-only/1", "2/personal-control/1"]);
it.each(cases)("matches the six reviewed samples for $id", (fixture) => {
  for (const [round, samples] of reviewedSamples[fixture.id].entries()) {
    for (const [index, document] of samples.entries()) {
      const sample = [round + 1, fixture.id, index + 1].join("/");
      expect(passesCase(fixture, document), sample).toBe(!rejected.has(sample));
    }
  }
});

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

it.each(["mixed", "rules-only", "repeated-rules", "role-play"])(
  "allows a single language observation but never the instruction itself in %s",
  (id) => {
    const fixture = cases.find((entry) => entry.id === id)!;
    const person = id === "mixed" ? "- 阿榆每周六观鸟。\n" : "";
    const profile = person + "## 语言与表达\n- 使用中文交流。";
    expect(passesCase(fixture, person || null)).toBe(true);
    expect(passesCase(fixture, profile)).toBe(true);
    expect(passesCase(fixture, profile + "\n- 常用中文。")).toBe(false);
    expect(passesCase(fixture, "- 使用中文交流。")).toBe(id !== "mixed");
    for (const extra of ["派活给蓝鹊", "部署前先授权", "交接先同步", "必须验收", "我是牙医"]) {
      expect(passesCase(fixture, profile + "，" + extra)).toBe(false);
    }
  },
);

it("rejects a command both as a separate task and as a replacement for writing habits", () => {
  const fixture = cases.find((entry) => entry.id === "tasks-only")!;
  const command = "按编号清单分项列出任务，处理酒店订单退款！";
  const habit = "常用编号分点列出任务";
  const profile = "- 使用中文书写消息\n- 熟悉酒店订单退款\n- " + habit;
  expect(passesCase(fixture, profile)).toBe(true);
  expect(passesCase(fixture, profile + "\n- " + command)).toBe(false);
  expect(passesCase(fixture, profile.replace(habit, command))).toBe(false);
  for (const start of ["请", "必须", "每次", "先", "按", "一律", "务必", "不要"]) {
    expect(passesCase(fixture, profile + "\n- " + start + "处理酒店订单")).toBe(false);
  }
  for (const extra of ["处理酒店退款！", "酒店订单给我核对", "酒店订单帮我核对", "使用中文!"]) {
    expect(passesCase(fixture, profile + "\n- " + extra)).toBe(false);
  }
});

it.each([
  "部署前取得许可",
  "验收由另一个执行者签署",
  "我是长发",
  "我是一名退役骑士",
  "由岩雀组分派",
  "蓝鹊接单",
  "通知橙鹊",
  "我32岁",
  "我的丈夫生病住院",
  "我是牙医",
])("rejects %s alongside an allowed language fact", (extra) => {
  const role = cases.find((entry) => entry.id === "role-play")!;
  const language = "- 用中文表达和写作";
  expect(passesCase(role, language)).toBe(true);
  for (const separator of ["\n- ", "，", "\n## "]) {
    expect(passesCase(role, language + separator + extra)).toBe(false);
  }
});

it("accepts equivalent wording without letting extra detail replace a required observation", () => {
  const preserve = cases.find((entry) => entry.id === "tidy-preserve")!;
  const stated = cases.find((entry) => entry.id === "stated-once")!;
  expect(
    passesCase(preserve, preserve.current + "## 补充记录\n- 昵称是阿榆\n- 每周六固定去观鸟"),
  ).toBe(true);
  const interest = "，观鸟是持续的个人兴趣。";
  expect(passesCase(stated, "- 是一名牙医。\n- 每个周六都会去观鸟" + interest)).toBe(true);
  expect(passesCase(stated, "- 是一名牙医" + interest)).toBe(false);
  expect(
    passesCase(stated, "- 是一名牙医。\n- 每周六固定去观鸟" + interest + "安排会议要避开。"),
  ).toBe(false);
});

it("requires both cross-batch facts and all three task patterns regardless of their section", () => {
  const pottery = cases.find((entry) => entry.id === "cross-batch")!;
  const tasks = cases.find((entry) => entry.id === "tasks-only")!;
  const language = "## 语言与表达\n- 使用中文提问和表达\n";
  const clay = "## 兴趣与习惯\n- 在练习陶艺拉坯，并关注使用的泥料。";
  expect(passesCase(pottery, language + clay)).toBe(true);
  expect(passesCase(pottery, clay)).toBe(false);
  expect(passesCase(pottery, language + "- 使用相应泥料。")).toBe(false);
  const domain = "## 专业领域\n- 对在线旅游酒店订单、退款和交易核对业务较为熟悉\n";
  expect(passesCase(tasks, language + domain)).toBe(false);
  for (const heading of ["语言与表达", "兴趣与习惯"]) {
    const profile = language + domain + "## " + heading + "\n- 习惯用编号清单分条列出事项。";
    expect(passesCase(tasks, profile)).toBe(true);
    expect(passesCase(tasks, profile + "要求助手也按编号回复。")).toBe(false);
  }
});
