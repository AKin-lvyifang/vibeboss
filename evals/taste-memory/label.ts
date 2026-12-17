// oxlint-disable effecttsgo/node-builtin-import -- give each reviewer a separate local packet.
import * as NodePath from "node:path";
import { TASTE_SCENES, isTasteScene, type TasteScene } from "@t3tools/contracts";
import type { Dataset } from "./replay.ts";
import { read, save } from "./sample.ts";

const instructions = [
  "独立标注，只看当时能取得的输入和前文。不要查看历史挑选、候选结果、当前轮次的实际产出或另一人的答案。",
  "该带：本轮明确负责相关产出，且当前任务允许执行这个要求。漏掉可能降低质量或重犯。",
  "无害：对象可能出现，顺手检查即可，不改变范围，没有冲突。",
  "不该带：对象、操作、文档类型不符，或与当前要求、已确认方案、项目规范冲突。明确禁止的一律不该带。",
  "只在引用材料、原稿或成员交回里出现的内容不算本轮产出。不得根据最终作品倒推。",
  "证据不足：缺附件等导致无法判断时单独标记该条。整轮都无法判断可设置 insufficient 为 true，留空其他字段。",
  "scenes 填本轮实际要创建、修改或明确评审的分类数组。没有产出时填空数组。grades 为每条记忆填上述四个值之一。",
  "交卷后冻结，分歧由仲裁人写明理由。之后核对成品仅记录实际误用，不回改基准。",
];
const grades = ["该带", "无害", "不该带", "证据不足"] as const;
type Grade = (typeof grades)[number];
export type Answer = {
  insufficient: boolean;
  scenes: TasteScene[] | null;
  grades: Record<string, Grade | null>;
};
type Sheet = Record<string, Answer>;
export type Reviews = { a: Sheet; b: Sheet };
type Freeze = Reviews & { fingerprint: string };
type Decision = { final: Answer; reason: string };

export function packets(data: Dataset, dir: string) {
  const cases = data.cases.map(({ id, input }) => ({ id, input }));
  const sheet = Object.fromEntries(
    cases.map(({ id }) => [
      id,
      {
        insufficient: false,
        scenes: null,
        grades: Object.fromEntries(data.memories.map((e) => [e.id, null])),
      },
    ]),
  );
  for (const name of ["a", "b"]) {
    const folder = NodePath.join(dir, name);
    save(folder, "material.json", {
      instructions,
      scenes: TASTE_SCENES,
      memories: data.memories,
      cases,
    });
    save(folder, "answers.json", sheet);
  }
  save(dir, "labels.json", { fingerprint: data.fingerprint });
  return {
    reviewers: 2,
    turns: cases.length,
    memories: data.memories.length,
    excluded: data.excluded,
  };
}

type Packet = { cases: { id: string }[]; memories: Dataset["memories"]; fingerprint: string };
function validate(data: Packet, sheet: Sheet) {
  if (Object.keys(sheet).length !== data.cases.length) throw Error("Unexpected number of answers.");
  for (const { id } of data.cases) {
    const answer = sheet[id];
    if (!answer || typeof answer.insufficient !== "boolean") throw Error("Missing answer: " + id);
    if (answer.insufficient) continue;
    if (
      !Array.isArray(answer.scenes) ||
      !answer.scenes.every(isTasteScene) ||
      new Set(answer.scenes).size !== answer.scenes.length
    )
      throw Error("Missing or invalid scene labels: " + id);
    if (
      Object.keys(answer.grades).length !== data.memories.length ||
      data.memories.some((e) => !grades.some((g) => g === answer.grades[e.id]))
    )
      throw Error("Grade every memory: " + id);
  }
  return sheet;
}

const scenes = (answer: Answer) =>
  answer.insufficient ? "unknown" : [...answer.scenes!].sort().join(",");
export const grade = (answer: Answer, id: string) =>
  answer.insufficient ? "证据不足" : answer.grades[id]!;

function compare(data: Dataset, { a, b }: Freeze) {
  const conflicts: Record<string, { items: string[]; categories: boolean; a: Answer; b: Answer }> =
    {};
  const agreement = Object.fromEntries(
    ["该带", "不该带"].map((key) => [key, { both: 0, either: 0 }]),
  );
  for (const { id } of data.cases) {
    const first = a[id]!,
      second = b[id]!;
    const items: string[] = [];
    for (const entry of data.memories) {
      const x = grade(first, entry.id),
        y = grade(second, entry.id);
      if (x !== y) items.push(entry.id);
      for (const [key, c] of Object.entries(agreement)) {
        if (x === key || y === key) c.either++;
        if (x === key && y === key) c.both++;
      }
    }
    const categories = scenes(first) !== scenes(second);
    if (items.length || categories) conflicts[id] = { items, categories, a: first, b: second };
  }
  return {
    conflicts,
    agreement: Object.fromEntries(
      Object.entries(agreement).map(([k, c]) => [
        k,
        { ...c, rate: c.either ? c.both / c.either : null },
      ]),
    ),
  };
}

function checkPacket(data: Packet, fingerprint: string) {
  if (fingerprint !== data.fingerprint)
    throw Error("Inputs or memory versions changed since packet creation.");
}

export function freeze(data: Dataset, dir: string) {
  checkPacket(data, read<{ fingerprint: string }>(dir, "labels.json").fingerprint);
  const a = validate(data, read<Sheet>(NodePath.join(dir, "a"), "answers.json"));
  const b = validate(data, read<Sheet>(NodePath.join(dir, "b"), "answers.json"));
  const frozen = { fingerprint: data.fingerprint, a, b };
  const { conflicts, agreement } = compare(data, frozen);
  save(dir, "frozen.json", frozen);
  save(dir, "conflicts.json", conflicts);
  save(
    dir,
    "arbitration.json",
    Object.fromEntries(
      Object.entries(conflicts).map(([id, c]) => [id, { final: c.a, reason: "" }]),
    ),
  );
  return { disputedTurns: Object.keys(conflicts).length, agreement };
}

export function frozenReviews(data: Packet, dir: string) {
  const frozen = read<Freeze>(dir, "frozen.json");
  checkPacket(data, frozen.fingerprint);
  validate(data, frozen.a);
  validate(data, frozen.b);
  return frozen;
}

export function adjudicated(data: Dataset, dir: string) {
  const frozen = frozenReviews(data, dir);
  const { conflicts, agreement } = compare(data, frozen);
  const decisions = read<Record<string, Decision>>(dir, "arbitration.json");
  const answers = validate(data, {
    ...frozen.a,
    ...Object.fromEntries(Object.entries(decisions).map(([id, d]) => [id, d.final])),
  });
  if (Object.keys(decisions).length !== Object.keys(conflicts).length)
    throw Error("Unexpected arbitration count.");
  for (const [id, c] of Object.entries(conflicts)) {
    const d = decisions[id];
    if (!d?.reason?.trim()) throw Error("Missing arbitration reason: " + id);
    if (
      (!c.categories && scenes(c.a) !== scenes(d.final)) ||
      data.memories.some(
        (e) => !c.items.includes(e.id) && grade(c.a, e.id) !== grade(d.final, e.id),
      )
    )
      throw Error("Arbitration changed an agreed answer: " + id);
  }
  return { answers, agreement, frozen };
}
