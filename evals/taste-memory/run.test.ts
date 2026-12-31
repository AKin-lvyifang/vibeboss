import * as NodeSqlite from "node:sqlite";
import { expect, it } from "@effect/vitest";
import { selectJudged } from "../../apps/server/src/vibeboss/TasteSelection.ts";
import { excludedThreads } from "./fresh.ts";
import { hash, samplePool, bucket, type Turn } from "./sample.ts";
import { gradeAcceptance } from "./acceptance.ts";
import { cases } from "./cases.ts";
import type { Answer } from "./label.ts";
import {
  prepare,
  replay,
  sensitive,
  taskAt,
  type Dataset,
  type Replay,
  type Version,
} from "./replay.ts";
import { comparison, evaluate } from "./score.ts";
import { demoRuns, networkCommand, signalCounts, signalRows } from "./signals.ts";

it("excludes old roots, siblings and descendants across partial lineage and moved runs", () => {
  const families = [
    { thread: "member", parent: "old", root: null },
    { thread: "nested", parent: "member", root: null },
    { thread: "moved", parent: null, root: "other" },
    { thread: "sibling", parent: "other", root: null },
    { thread: "fresh", parent: "independent", root: null },
  ];
  const denied = excludedThreads(
    families,
    [{ thread: "moved", id: "known", group: hash("other") }],
    [{ id: "known", group: hash("old") }],
  );
  expect([...denied].sort()).toEqual(["member", "moved", "nested", "old", "other", "sibling"]);
});

it("fills the first sample's missing strata without exceeding the requested count", () => {
  const pool = ["user", "assignment", "return", "discussion", "hard"].map((kind, i): Turn => ({
    source: kind === "discussion" || kind === "hard" ? "user" : kind,
    text: kind === "discussion" ? "为什么" : "message",
    latency: kind === "hard" ? 5000 : 0,
    thread: kind,
    run: kind,
    project: kind,
    root: kind,
    ordinal: 1,
    at: "",
    startedAt: "",
    message: kind,
    tasks: null,
    event: null,
    id: String(i),
    group: kind,
  }));
  expect(
    samplePool(pool, 2, { user: 100, assignment: 119, return: 80, discussion: 49, hard: 50 }).map(
      bucket,
    ),
  ).toEqual(["assignment", "discussion"]);
  expect(samplePool(pool, 1, { user: 399 })).toHaveLength(1);
});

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
  const frozen = { a: answers, b: answers };
  const strict = evaluate(data, "V0", rows, answers, { scene: 0.9, item: 0.85 }, frozen);
  expect(strict.metrics.recall).toMatchObject({
    value: 1 / 3,
    numerator: 1,
    denominator: 2,
    roots: 2,
    ci95: [0, 1],
  });
  expect(strict.metrics.wrongShare?.denominator).toBe(1);
  expect(strict.metrics.injectedOnZeroRequired?.value).toBeNull();
  expect(strict.duplicates).toBe(0);
  expect(strict.metrics.strictWrongShare?.denominator).toBe(1);
  expect(strict.metrics.strictRecall?.rawValue).toBe(0.5);
  expect(strict.calls).toBe(6);
  expect(
    evaluate(data, "V0", rows, answers, { scene: 0.9, item: 0.8 }, frozen).metrics.recall?.value,
  ).toBe(1);
});

it("keeps V0+ questions, order and tied selections identical to V0 on every turn", () => {
  for (const size of [9, 81]) {
    const entries = Array.from({ length: size }, (_, i) => ({
      ...entry,
      id: String(i).padStart(3, "0"),
      title: i === size - 1 ? "design" : "neutral",
      recallWhen: i === size - 1 ? "layout" : "other",
    }));
    const fixture = { ...data, entries };
    for (const text of ["design layout", " ".repeat(2050) + "design layout", "neutral other"]) {
      const current = {
        ...turn,
        legacy: { text, recent: [] },
        input: { ...turn.input, currentMessage: text },
      };
      const a = prepare(fixture, current, "V0");
      const b = prepare(fixture, current, "V0+");
      const fixed = Object.fromEntries(a.questions.map(([id]) => [id, 1]));
      expect(b.questions).toEqual(a.questions);
      expect(selectJudged(b.pool, [fixed], 0.85).selected).toEqual(
        selectJudged(a.pool, [fixed], 0.85).selected,
      );
    }
  }
});

it("checks only covered scenes and counts turns with unasked labels separately", () => {
  const cases = data.cases;
  const rows: Replay["rows"] = cases.map(({ id }) => ({
    id,
    version: "V0",
    observations: [
      {
        order: "forward",
        sent: true,
        elapsedMs: 1,
        status: "success",
        scores: { "scene:diagram": id === "1" ? 1 : 0, "entry:map": 0 },
      },
    ],
  }));
  const answers: Record<string, Answer> = {
    "1": { scenes: ["diagram", "message"], insufficient: false, grades: { map: "无害" } },
    "2": { scenes: ["message", "uiCopy"], insufficient: false, grades: { map: "不该带" } },
    "3": { scenes: ["diagram"], insufficient: false, grades: { map: "该带" } },
  };
  const report = evaluate(
    data,
    "V0",
    rows,
    answers,
    { scene: 0.9, item: 0.85 },
    { a: answers, b: answers },
  );
  expect(report.metrics.exactSceneSet).toMatchObject({ numerator: 2, denominator: 3 });
  expect(report.uncoveredSceneTurns).toBe(2);
});

it("scores strict and broad recall and strict wrong share from both frozen sheets by scene", () => {
  const entries = ["both", "left", "right", "wrong", "unknown"].map((id, i) => ({
    ...entry,
    id,
    scene: i < 2 ? entry.scene : ("uiCopy" as const),
  }));
  const fixture = { ...data, entries, cases: [turn] };
  const sheet = (grades: Answer["grades"]) => ({
    "1": { scenes: [entry.scene], insufficient: false, grades },
  });
  const a = sheet({
    both: "该带",
    left: "该带",
    right: "无害",
    wrong: "不该带",
    unknown: "证据不足",
  });
  const b = sheet({
    both: "该带",
    left: "无害",
    right: "该带",
    wrong: "不该带",
    unknown: "不该带",
  });
  const final = sheet({
    both: "该带",
    left: "该带",
    right: "无害",
    wrong: "不该带",
    unknown: "证据不足",
  });
  const scores = {
    "scene:diagram": 1,
    "scene:uiCopy": 1,
    "entry:both": 1,
    "entry:left": 0,
    "entry:right": 1,
    "entry:wrong": 1,
    "entry:unknown": 1,
  };
  const rows: Replay["rows"] = [
    {
      id: turn.id,
      version: "V3b",
      observations: [{ order: "forward", sent: true, elapsedMs: 1, status: "success", scores }],
    },
  ];
  const { metrics } = evaluate(fixture, "V3b", rows, final, { scene: 0.9, item: 0.85 }, { a, b });
  expect(metrics.recall).toMatchObject({ numerator: 1, denominator: 2 });
  expect(metrics.wrongShare).toMatchObject({ numerator: 1, denominator: 3 });
  expect(metrics.strictRecall).toMatchObject({ numerator: 1, denominator: 1 });
  expect(metrics.broadRecall).toMatchObject({ numerator: 2, denominator: 3 });
  expect(metrics.strictWrongShare).toMatchObject({ numerator: 1, denominator: 4 });
  expect(metrics["strictRecall.diagram"]).toMatchObject({ numerator: 1, denominator: 1 });
  expect(metrics["strictRecall.uiCopy"]).toMatchObject({
    numerator: 0,
    denominator: 0,
    value: null,
  });
  expect(metrics["broadRecall.diagram"]).toMatchObject({ numerator: 1, denominator: 2 });
  expect(metrics["broadRecall.uiCopy"]).toMatchObject({ numerator: 1, denominator: 1 });
  expect(metrics["strictWrongShare.diagram"]).toMatchObject({ numerator: 0, denominator: 1 });
  expect(metrics["strictWrongShare.uiCopy"]).toMatchObject({ numerator: 1, denominator: 3 });
});

it("plans only requested arms and asks every V4 item without a category or title", async () => {
  const entries = Array.from({ length: 81 }, (_, i) => ({ ...entry, id: "item" + i }));
  const conditions = Object.fromEntries(entries.map((e) => [e.id, data.conditions.map!]));
  const fixture = { ...data, entries, conditions };
  const job = prepare(fixture, turn, "V4");
  expect(job.questions).toHaveLength(81);
  expect(
    job.questions.every(
      ([id, text]) =>
        id.startsWith("entry:") &&
        text.includes(conditions[id.slice(6)]!.question) &&
        !text.includes(entry.title),
    ),
  ).toBe(true);
  expect(JSON.parse(job.state)).toEqual(turn.input);
  const plan = await replay(fixture, "", { arms: "V0+,V4", dual: true });
  expect(plan.planned).toEqual({ "V0+": 6, V4: 6 });
  await expect(replay(data, "", { arms: "V4,V4" })).rejects.toThrow("Duplicate");
  await expect(replay(data, "", { arms: "V0+,V9" })).rejects.toThrow("Unknown");
});

function replayRow(version: Version, scores: Record<string, number>): Replay["rows"][number] {
  return {
    id: turn.id,
    version,
    observations: [{ order: "forward", sent: true, status: "success", elapsedMs: 1, scores }],
  };
}

it.each(["V0", "V0+", "V3a", "V3b"] as const)(
  "regrades %s with the scene gate disabled",
  (version) => {
    const fixture = { ...data, cases: [turn] };
    const a = {
      "1": { insufficient: false, scenes: [entry.scene], grades: { map: "该带" as const } },
    };
    const rows = [replayRow(version, { "entry:map": 0.6, "scene:diagram": 0.1 })];
    const run = (gate: boolean) =>
      evaluate(fixture, version, rows, a, { scene: 0.9, item: 0.6, gate }, { a, b: a });
    expect(run(true).metrics.recall?.value).toBe(0);
    expect(run(false).metrics.recall?.value).toBe(1);
  },
);

it("unions raw scores with independent thresholds, then attributes only new signal hits", () => {
  const entries = ["first", "both", "last", "design", "network"].map((id) => ({
    ...entry,
    id,
    scene: "ui" as const,
  }));
  const conditions: Dataset["conditions"] = Object.fromEntries(
    entries.map((e) => [e.id, { ...data.conditions.map!, scope: "general" }]),
  );
  conditions.design!.signal = "design";
  conditions.both!.signal = "design";
  conditions.network!.signal = "netOp";
  const fixture = { ...data, entries, conditions, cases: [turn] };
  const a: Record<string, Answer> = {
    "1": {
      insufficient: false,
      scenes: ["ui"],
      grades: { first: "该带", both: "该带", last: "该带", design: "无害", network: "不该带" },
    },
  };
  const saved: Replay = {
    arms: ["V0+", "V4"],
    dual: false,
    protocol: "systemone",
    v2Source: "prepared",
    conditions: "test",
    fingerprint: "fixture",
    rows: [
      replayRow("V0+", {
        "scene:ui": 0.1,
        "entry:first": 0.7,
        "entry:both": 1,
        "entry:last": 0,
        "entry:design": 0.69,
        "entry:network": 0,
      }),
      replayRow("V4", {
        "entry:first": 0,
        "entry:both": 1,
        "entry:last": 0.6,
        "entry:design": 0,
        "entry:network": 0.59,
      }),
    ],
  };
  const { cut, union } = comparison(saved, { union: "V0+,V4", items: "V0+=0.7,V4=0.6" });
  expect(() => comparison(saved, { union: "V0,V4" })).toThrow("recorded");
  expect(() => comparison(saved, { items: "V4=0" })).toThrow("Thresholds");
  const model = evaluate(fixture, union, saved.rows, a, cut, { a, b: a });
  expect(model.sources.model).toMatchObject({ count: 3, strictRequired: 3, strictWrong: 0 });
  expect(model.calls).toBe(2);
  const flags = {
    "1": { designMember: true, demoOpenSelf: true, netOp: true, previousNetOp: false },
  };
  const items: NonNullable<Parameters<typeof evaluate>[7]> = [];
  const b: Record<string, Answer> = {
    "1": { ...a["1"]!, grades: { ...a["1"]!.grades, design: "该带" } },
  };
  const signals = { rows: flags, design: ["design", "both"] };
  const low = evaluate(fixture, union, saved.rows, a, cut, { a, b }, signals, items);
  expect(low.sources.signalOnly.count).toBe(0);
  saved.rows[0]!.observations[0]!.scores = {
    ...saved.rows[0]!.observations[0]!.scores,
    "scene:ui": 0.9,
  };
  const combined = evaluate(fixture, union, saved.rows, a, cut, { a, b }, signals, items);
  expect(combined.metrics.entriesPerTurn?.value).toBe(4);
  expect(combined.sources).toMatchObject({
    model: { count: 3 },
    design: { count: 1, broadRequired: 1 },
    signalOnly: { count: 1, strictWrong: 0 },
    overlap: 1,
  });
  expect(items).toEqual([
    {
      arm: "V0+∪V4",
      turnId: "1",
      entryId: "design",
      signal: "designMember",
      knownAtStart: true,
      a: "无害",
      b: "该带",
      final: "无害",
    },
  ]);
  const later: typeof items = [];
  const repeated = evaluate(
    fixture,
    union,
    saved.rows,
    a,
    cut,
    { a, b },
    { ...signals, rows: { "1": { ...flags["1"], designMember: false, previousNetOp: true } } },
    later,
  );
  expect(later).toMatchObject([{ signal: "demoOpenSelf", knownAtStart: false }]);
  expect(repeated.metrics).toEqual(combined.metrics);
  const v4 = evaluate(fixture, "V4", saved.rows, a, cut, { a, b: a });
  expect(v4.metrics.exactSceneSet?.value).toBeNull();
  expect(v4.sources.model.count).toBe(2);
  expect(signalCounts(flags, ["1"]).netOpKnownAtStart).toMatchObject({
    numerator: 0,
    denominator: 1,
  });
});

it("averages each question before the union and drops a turn rejected by either reviewer", () => {
  const answers: Record<string, Answer> = Object.fromEntries(
    data.cases.map(({ id }) => [
      id,
      { insufficient: false, scenes: ["diagram"], grades: { map: "该带" } },
    ]),
  );
  const b = { ...answers, "2": { insufficient: true, scenes: null, grades: {} } };
  const rows = data.cases.flatMap(({ id }) =>
    (["V0+", "V4"] as const).map((version) => {
      const row = replayRow(version, { "entry:map": version === "V4" ? 1 : 0.7 });
      const pass = id !== "3";
      row.observations.push({
        ...row.observations[0]!,
        order: "reverse",
        scores: { "entry:map": pass ? (version === "V4" ? 0.2 : 0.11) : 0 },
      });
      return { ...row, id };
    }),
  );
  const report = evaluate(
    data,
    ["V0+", "V4"],
    rows,
    answers,
    { scene: 0.9, item: 0.4, items: { V4: 0.6 } },
    { a: answers, b },
  );
  expect(report.metrics.strictRecall).toMatchObject({
    numerator: 1,
    denominator: 2,
    rawValue: 0.5,
    value: 1 / 3,
  });
  expect(report.metrics.strictWrongShare?.denominator).toBe(1);
  expect(report.sources.model.count).toBe(1);
  expect(report.insufficientTurns).toBe(1);
});

it("separates the frozen baseline from production, and reports dilution and signal timing", () => {
  const memories = ["must", "wrong", "design", "extra"].map((id) => ({
    ...entry,
    id,
    scene: "ui" as const,
  }));
  const answers: Record<string, Answer> = {
    "1": {
      insufficient: false,
      scenes: ["ui"],
      grades: { must: "该带", wrong: "不该带", design: "无害", extra: "无害" },
    },
  };
  const pair = (version: Version, front: number, back: number) => {
    const row = replayRow(version, {});
    const scores = (value: number, ui: number) => ({
      "scene:ui": ui,
      "entry:must": value,
      "entry:wrong": version === "V4" ? 0.6 : 0,
      "entry:design": 0,
      "entry:extra": 0,
    });
    const first = row.observations[0]!;
    row.observations = [
      { ...first, scores: scores(front, 1) },
      { ...first, order: "reverse", scores: scores(back, 0.8) },
    ];
    return row;
  };
  const rows = [pair("V0", 1, 0), pair("V0+", 0.8, 0), pair("V4", 1, 0.2)];
  const fixture = {
    turns: [turn],
    memories,
    frozen: { a: answers, b: answers },
    rows,
    signals: {
      design: ["design"],
      related: ["design", "extra"],
      snapshot: {
        schemaVersion: 2 as const,
        fingerprint: "test",
        rows: {
          "1": { designMember: false, demoOpenSelf: true, netOp: true, previousNetOp: true },
        },
      },
    },
  };
  const production = prepare({ ...data, entries: memories }, turn, "V0").pool;
  expect(
    selectJudged(
      production,
      rows[0]!.observations.map((o) => o.scores!),
      0.85,
    ).selected,
  ).toEqual(["must"]);
  expect(gradeAcceptance(fixture).comparisons).toMatchObject({
    V0: { recall: "0/1", selected: 0, raw: { wrongShare: null } },
    union: { recall: "1/1", wrongShare: "1/2" },
    atStart: { wrongShare: "1/2", delta: { wrong: 0, selected: 0 } },
    retrospective: { wrongShare: "1/3", delta: { wrong: 0, selected: 1 } },
    manualGroup: { wrongShare: "1/4", delta: { wrong: 0, selected: 1 } },
  });
  expect(gradeAcceptance(fixture).budgets).toMatchObject({
    "2000": { recall: "1/1", wrongShare: "1/2" },
    "4000": { recall: "1/1", wrongShare: "1/2" },
  });
  rows[2] = pair("V4", 0, 0);
  rows[1] = pair("V0+", 0.7, 0.1);
  expect(gradeAcceptance(fixture).comparisons.union?.recall).toBe("1/1");
  rows[1] = pair("V0+", 0.699999, 0.1);
  expect(gradeAcceptance(fixture).comparisons.union?.recall).toBe("0/1");
  for (const invalid of [null, "0.5", NaN, Infinity, -0.01, 1.01]) {
    const row = rows[1]!.observations[1]!;
    row.scores = { ...row.scores, "entry:must": invalid as number };
    expect(() => gradeAcceptance(fixture)).toThrow("Invalid question score");
  }
  rows[1]!.observations[1]!.scores = null;
  expect(() => gradeAcceptance(fixture)).toThrow("forward and reverse");
});

it("uses successful personal opens and only the first personal progress receipt", () => {
  const event = (run: string, tool: string, input: unknown, output: unknown) => ({
    run,
    tool,
    input: JSON.stringify(input),
    output: JSON.stringify(output),
  });
  const receipt = { slot: 1, page: "draft" };
  const progress = { slot: 2, progress: 25 };
  expect([
    ...demoRuns([
      event("proxy", "demo_open", { agent: "other" }, receipt),
      event("proxy-progress", "demo_progress", { slot: 1 }, { slot: 1, progress: 10 }),
      event("wait", "demo_open", { waiting: true }, { ...receipt, slot: 3 }),
      event("failed", "demo_open", {}, { isError: true }),
      event("unowned", "demo_progress", { slot: 2 }, progress),
      event(
        "mine",
        "mcp__test__demo_open",
        {},
        { structuredContent: { ...receipt, draftId: "self", slot: 2 } },
      ),
      event("proxy-after-open", "demo_progress", { draftId: "child", slot: 2 }, progress),
      event("first", "test.demo_progress", { slot: 2 }, progress),
      event("again", "demo_progress", { slot: 2 }, progress),
    ]),
  ]).toEqual(["mine", "first"]);
});

it("counts observable external operations and ignores local commands, documentation and examples", () => {
  for (const command of [
    "/bin/zsh -lc 'cd work && git -C repo fetch https://git.example/repo'",
    "git push git@code.example:org/project",
    "git ls-remote ssh://git@code.example/x",
    "git pull https://git.example/x main",
    "git clone --depth 1 https://git.example/x /tmp/copy",
    "gh -R org/repo pr view 1",
    'wget "https://example.test/x"',
    "curl -sS https://example.test",
    "node taste-memory/run.ts replay --online",
  ])
    expect(networkCommand(command), command).toBe(true);
  expect(networkCommand("git fetch origin", "From https://code.example/repo")).toBe(true);
  for (const command of [
    "git status",
    'echo "example:\ncurl https://repo.example\n"',
    "printf '%s' 'example:\ngit fetch https://repo.example\n'",
    "cat <<-'END'\n  gh pr list\nEND",
    "# ignored ; curl https://repo.example",
    "false && curl https://repo.example",
    "true || git fetch https://repo.example",
    "if false; then gh pr list; fi",
    "gh pr --version",
    "gh repo set-default org/name",
    "gh pr list --help",
    "git ls-remote --get-url https://repo.example",
    "curl --version https://repo.example",
    "curl -H https://repo.example http://localhost",
    "wget --help https://repo.example",
    "git clone ../repo",
    "git pull file:///tmp/repo",
    "git push ./local",
    "curl http://127.0.0.1:8000",
    "wget http://localhost/test",
    "gh auth status",
    "echo 'gh pr view 1'",
    "cat <<'DOC'\ncurl https://example.test\nDOC",
    "node taste-memory/run.ts replay",
  ])
    expect(networkCommand(command), command).toBe(false);
});

it("requires a real local draft and checks the immediately previous run even outside the sample", () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT, payload_json TEXT);
      CREATE TABLE vibeboss_demo_reservations(child_id TEXT,parent_id TEXT,task_id TEXT);
      CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,ordinal INTEGER);
      CREATE TABLE orchestration_v2_projection_turn_items(thread_id TEXT,run_id TEXT,ordinal INTEGER,type TEXT,status TEXT,parent_item_id TEXT,payload_json TEXT,updated_at TEXT);
      INSERT INTO orchestration_v2_projection_threads VALUES
        ('local','{"lineage":{"parentThreadId":"p","relationshipToParent":"subagent"}}'),
        ('remote','{"lineage":{"parentThreadId":"p","relationshipToParent":"subagent"},"delegatedFrom":{}}'),
        ('plain','{"lineage":{"parentThreadId":"p","relationshipToParent":"subagent"}}');
      INSERT INTO vibeboss_demo_reservations VALUES ('local','p','draft'),('remote','p','unavailable');
      INSERT INTO orchestration_v2_projection_runs VALUES ('local','one',1),('local','two',2),('local','three',3),('local','four',4);
      INSERT INTO orchestration_v2_projection_turn_items VALUES
        ('local','two',1,'command_execution','completed',NULL,'{"input":"gh pr list"}','2025-01-02'),
        ('local','three',1,'command_execution','completed',NULL,'{"input":"gh api user"}','2025-01-05');
      PRAGMA query_only=ON;
    `);
    const rows = signalRows(
      db,
      [
        ["local", "one", 1],
        ["local", "three", 3],
        ["local", "four", 4],
        ["plain", "fake", 1],
        ["remote", "other", 1],
      ].map(([thread, run, ordinal]) => ({
        thread: String(thread),
        run: String(run),
        id: String(run),
        ordinal: Number(ordinal),
        startedAt: "2025-01-04",
      })),
    );
    expect(rows.one?.designMember).toBe(true);
    expect(rows.other?.designMember).toBe(false);
    expect(rows.fake?.designMember).toBe(false);
    expect(rows.three).toMatchObject({ designMember: false, netOp: true, previousNetOp: true });
    expect(rows.four?.previousNetOp).toBe(false);
  } finally {
    db.close();
  }
});

it("excludes a late Git receipt and a parent reporting on a child's draft", () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT, payload_json TEXT);
      CREATE TABLE vibeboss_demo_reservations(child_id TEXT,parent_id TEXT,task_id TEXT);
      CREATE TABLE orchestration_v2_projection_runs(thread_id TEXT,run_id TEXT,ordinal INTEGER);
      CREATE TABLE orchestration_v2_projection_turn_items(thread_id TEXT,run_id TEXT,ordinal INTEGER,type TEXT,status TEXT,parent_item_id TEXT,payload_json TEXT,updated_at TEXT);
      INSERT INTO orchestration_v2_projection_threads VALUES ('parent','{}'),('child','{"lineage":{"parentThreadId":"parent","relationshipToParent":"subagent"}}');
      INSERT INTO vibeboss_demo_reservations VALUES ('child','parent','member-draft');
      INSERT INTO orchestration_v2_projection_runs VALUES ('parent','before',1),('parent','now',2),('parent','next',3);
      INSERT INTO orchestration_v2_projection_turn_items VALUES
        ('parent','before',1,'command_execution','completed',NULL,'{"input":"git fetch origin","output":"From https://repo.example/path"}','2026-01-02T12:00:02.000Z'),
        ('parent','now',1,'command_execution','completed',NULL,'{"input":"curl https://data.example"}','2026-01-02T12:00:10.000Z');
    `);
    const emit = db.prepare(
      "INSERT INTO orchestration_v2_projection_turn_items VALUES ('parent',?,?,'dynamic_tool','completed',NULL,?,'2026-01-02T12:00:11.000Z')",
    );
    const tool = (toolName: string, input: unknown, output: unknown) =>
      JSON.stringify({
        toolName,
        input: JSON.stringify(input),
        output: JSON.stringify({ structuredContent: output }),
      });
    emit.run(
      "now",
      2,
      tool("demo_progress", { draftId: "member-draft" }, { slot: 1, progress: 30 }),
    );
    emit.run("now", 3, tool("demo_submit", { draftId: "member-draft" }, { slot: 1, page: "page" }));
    emit.run("next", 1, tool("demo_open", {}, { draftId: "self", page: "page", slot: null }));
    const current = {
      thread: "parent",
      run: "now",
      ordinal: 2,
      id: "now",
      startedAt: "2026-01-02T12:00:00.000Z",
      at: "2026-01-02T12:00:04.000Z",
    };
    const rows = signalRows(db, [
      current,
      { ...current, id: "next", run: "next", ordinal: 3, startedAt: "2026-01-02T12:00:14.000Z" },
    ]);
    expect(rows.now).toMatchObject({ demoOpenSelf: false, netOp: true, previousNetOp: false });
    expect(rows.next).toMatchObject({ demoOpenSelf: true, previousNetOp: true });
    expect(signalCounts(rows, ["now"]).netOpKnownAtStart).toEqual({
      numerator: 0,
      denominator: 1,
      value: 0,
    });
  } finally {
    db.close();
  }
});

it("checks that a generated question excludes the exception instead of silently including it", () => {
  const fixture = cases.find((c) => c.id === "question-with-exception")!;
  const evaluateQuestion = (question: string) =>
    fixture.passes(JSON.stringify({ questions: [{ id: "slides", question }] }));
  expect(evaluateQuestion("Are you creating slides?")).toBe(false);
  expect(
    evaluateQuestion("Will you make slides, excluding printed handouts, using dark backgrounds?"),
  ).toBe(false);
  expect(evaluateQuestion("Are you designing slides for a printed handout?")).toBe(false);
  expect(evaluateQuestion("Will you make slides, excluding printed handouts?")).toBe(true);
});

it("requires a batch envelope and checks the evidence against each numbered message", () => {
  const skip = cases.find((c) => c.id === "one-off-edit")!;
  expect(skip.passes('{"results":[]}')).toBe(true);
  expect(skip.passes('{"kind":"skip"}')).toBe(false);
  const batch = cases.find((c) => c.id === "two-exceptions")!;
  const merge = (n: number, exception: string) => ({
    n,
    kind: "merge",
    id: "cards",
    quote: exception + "除外",
    exception,
  });
  const first = merge(1, "用户明确要求子卡片时"),
    last = merge(3, "打印预览时");
  const grade = (...results: object[]) => batch.passes(JSON.stringify({ results }));
  expect(grade(first, last)).toBe(true);
  expect(grade(first)).toBe(false);
  expect(grade(first, { ...last, n: 1 })).toBe(false);
  expect(grade(first, { ...last, quote: first.quote })).toBe(false);
});

it("rejects a fabricated reversal scope and a link justified only by category", () => {
  const reversal = cases.find((c) => c.id === "lasting-reversal")!;
  const answer = {
    kind: "supersede",
    quote: "以后取消禁止嵌套卡片这条规则",
    subject: "嵌套卡片",
    id: "cards",
    fields: { scene: "ui", recallWhen: "设计卡片" },
  };
  expect(reversal.passes(JSON.stringify({ results: [{ n: 1, ...answer }] }))).toBe(true);
  expect(
    reversal.passes(
      JSON.stringify({
        results: [{ n: 1, ...answer, fields: { scene: "ui", recallWhen: "改分页逻辑" } }],
      }),
    ),
  ).toBe(false);
  const related = cases.find((c) => c.id === "related-not-category")!;
  const grade = (id: string) =>
    related.passes(
      JSON.stringify({ results: [{ id: "cards", related: [{ id, reason: "同一张卡片" }] }] }),
    );
  expect(grade("border")).toBe(true);
  expect(grade("pagination")).toBe(false);
});

it("reserves the general UI signal for unconditional interface design work", () => {
  const example = cases.find((c) => c.id === "design-signal-scope")!;
  const grade = (flags: boolean[]) =>
    example.passes(
      JSON.stringify({
        questions: ["palette", "existing", "cover"].map((id, i) => ({
          id,
          question: "In scope?",
          generalUi: flags[i],
        })),
      }),
    );
  expect(grade([true, false, false])).toBe(true);
  expect(grade([true, true, false])).toBe(false);
  expect(grade([true, false, true])).toBe(false);
  expect(grade([])).toBe(false);
});
