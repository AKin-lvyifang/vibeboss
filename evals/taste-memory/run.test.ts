import { expect, it } from "@effect/vitest";
import { prepare, sensitive, taskAt, type Dataset, type Replay } from "./replay.ts";
import { evaluate } from "./score.ts";

const entry = {
  id: "map",
  scene: "diagram",
  version: 2,
  author: "user",
  status: "watch",
  title: "具体的版式偏好",
  recallWhen: "制作地图",
  avoid: "混淆区域",
  want: "标出边界",
  scriptable: null,
  sources: [],
  createdAt: "",
  updatedAt: "",
  weeklyHits: [],
  editedByUser: true,
  selectionProblem: false,
  revisions: 0,
} as const;
const message = "x".repeat(2200) + "<source>地图</source>";
const turn = {
  input: {
    currentEvent: "user",
    currentMessage: message,
    previousUser: "画个地图",
    previousAssistant: "请指定区域",
    delegatedTasks: [],
  },
  legacy: { text: message, recent: [] },
  id: "1",
  group: "root1",
  context: "native1",
  weight: 1,
};
const data: Dataset = {
  entries: [entry],
  memories: [entry],
  conditions: { map: { version: 2, scope: "specific", question: "本轮是否展示地理信息？" } },
  cases: [
    turn,
    { ...turn, id: "2" },
    { ...turn, id: "3", group: "root2", context: "native2", weight: 2 },
  ],
  sampled: 3,
  excluded: 0,
  fingerprint: "fixture",
};

it("keeps future task outcomes and credentials out of reconstructed questions", () => {
  const task = {
    prompt: "Original assignment",
    status: "completed",
    completed: "2025-01-03",
    result: "Later answer",
  };
  expect(taskAt(task, "2025-01-02", false)).toEqual({
    prompt: task.prompt,
    status: "running",
    result: null,
  });
  expect(taskAt(task, "2025-01-03", true)).toEqual({
    prompt: task.prompt,
    status: "waiting",
    result: null,
  });
  expect(taskAt(task, "2025-01-03", false).result).toBe(task.result);
  expect(sensitive('{"api_key":"example-not-a-real-key"}')).toBe(true);
  expect(sensitive(message)).toBe(false);
});

it("isolates full context and the two condition sources without exposing the title", () => {
  const original = prepare(data, turn, "V0");
  const expanded = prepare(data, turn, "V0+");
  expect(JSON.parse(original.state)).toEqual({ recent: [], task: "x".repeat(2000) });
  expect(JSON.parse(expanded.state)).toEqual(turn.input);
  expect(original.questions).toEqual(expanded.questions);
  const template = prepare(data, turn, "V3a").questions;
  const stored = prepare(data, turn, "V3b").questions;
  expect(template.at(-1)![1]).toContain(entry.recallWhen);
  expect(stored.at(-1)![1]).toContain(data.conditions.map!.question);
  expect(JSON.stringify([template, stored])).not.toContain(entry.title);
  expect(prepare(data, turn, "V2", undefined, "template").questions).toEqual(template);
  expect(prepare(data, turn, "V2").questions).toEqual(stored);
});

it("scores joint passes by order, weights root clusters and leaves unknown labels out", () => {
  const result = (scene: number, item: number, order: "forward" | "reverse") => ({
    order,
    sent: true,
    status: "success",
    elapsedMs: 1,
    scores: { "scene:diagram": scene, "entry:map": item },
  });
  const rows: Replay["rows"] = data.cases.map(({ id }) => ({
    id,
    version: "V0",
    observations: [result(1, id === "3" ? 0.8 : 1, "forward"), result(0, 1, "reverse")],
  }));
  const required = {
    scenes: ["diagram" as const],
    insufficient: false,
    grades: { map: "该带" as const },
  };
  const answers = {
    "1": required,
    "2": { scenes: null, insufficient: true, grades: {} },
    "3": required,
  };
  const strict = evaluate(data, "V0", rows, answers, { scene: 0.9, item: 0.85 });
  expect(strict.metrics.recall).toMatchObject({
    value: 1 / 3,
    numerator: 1,
    denominator: 2,
    roots: 2,
    ci95: [0, 1],
  });
  expect(strict.metrics.wrongShare?.denominator).toBe(1);
  expect(strict.metrics.injectedOnZeroRequired?.value).toBeNull();
  expect(strict.duplicates).toBe(1);
  expect(strict.calls).toBe(6);
  expect(evaluate(data, "V0", rows, answers, { scene: 0.9, item: 0.8 }).metrics.recall?.value).toBe(
    1,
  );
});
