import type { TasteEntry, TasteScene } from "@t3tools/contracts";
import * as Selection from "../../apps/server/src/vibeboss/TasteSelection.ts";
import { adjudicated, grade, type Answer, type Reviews } from "./label.ts";
import {
  candidatesFor,
  parseArms,
  type Dataset,
  type Replay,
  type Version,
  type Observation,
} from "./replay.ts";
import {
  checkSnapshot,
  signalCounts,
  type Signals,
  type SignalRows,
  type SignalSnapshot,
} from "./signals.ts";
import { hash, read, save } from "./sample.ts";

type Totals = { group: string; weight: number; num: number; den: number };
const divide = (a: number, b: number) => (b ? a / b : null);
export function ratio(rows: Totals[]) {
  const sums = new Map<string, { num: number; den: number }>();
  let numerator = 0,
    denominator = 0,
    weighted = 0,
    base = 0;
  for (const { group, weight, num, den } of rows) {
    numerator += num;
    denominator += den;
    const total = sums.get(group) ?? { num: 0, den: 0 };
    total.num += num * weight;
    total.den += den * weight;
    sums.set(group, total);
    weighted += num * weight;
    base += den * weight;
  }
  // Draw entire root conversations with replacement, including their delegated turns.
  const clusters = [...sums.values()];
  const support = clusters.filter((g) => g.den > 0).length;
  const estimates: number[] = [];
  let seed = 571;
  if (support > 1)
    for (let j = 0; j < 1000; j++) {
      let a = 0,
        b = 0;
      for (let i = 0; i < clusters.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const draw = clusters[Math.floor((seed / 2 ** 32) * clusters.length)]!;
        a += draw.num;
        b += draw.den;
      }
      if (b) estimates.push(a / b);
    }
  estimates.sort((a, b) => a - b);
  return {
    numerator,
    denominator,
    rawValue: divide(numerator, denominator),
    roots: support,
    value: divide(weighted, base),
    ci95: estimates.length
      ? [
          estimates[Math.floor(estimates.length * 0.025)],
          estimates[Math.floor(estimates.length * 0.975)],
        ]
      : null,
  };
}

const intro =
  "以下是你这类产出的过往纠正。和当前任务的明确要求或项目规范冲突时，以当前任务为准，适用才用。";
const positiveLine = (entry: TasteEntry) => `- 适用：${entry.recallWhen}。期望：${entry.want}`;
type Cut = {
  scene: number;
  item: number;
  items?: Partial<Record<Version, number>>;
  gate?: boolean;
};
const sourceTotals = () => ({
  count: 0,
  required: 0,
  strictRequired: 0,
  broadRequired: 0,
  strictWrong: 0,
});

type Signal = "designMember" | "demoOpenSelf";
type Scores = NonNullable<Observation["scores"]>;

export function meanScores(observations: Observation[]): Scores {
  // Validate both orders before coercion or averaging can hide a corrupt score.
  for (const { scores } of observations)
    if (scores && Object.values(scores).some((v) => !Number.isFinite(v) || v < 0 || v > 1))
      throw Error("Invalid question score. Expected a number between 0 and 1.");
  const first = observations[0]?.scores;
  if (!first) return {};
  if (observations.length === 1) return first;
  const second = observations[1]?.scores;
  if (!second) return {};
  const means: Record<string, number> = {};
  for (const [id, value] of Object.entries(first)) {
    const reverse = second[id];
    if (reverse !== undefined) means[id] = (value + reverse) / 2;
  }
  return means;
}

// The decimal mean of 0.7 and 0.1 lands one floating-point step below 0.4.
const meets = (value: number, threshold: number) =>
  value >= threshold || threshold - value <= Number.EPSILON * threshold;

export function passingItems(
  entries: Pick<TasteEntry, "id" | "scene">[],
  scores: Scores,
  item: number,
  scene?: number,
) {
  return entries
    .filter(
      (e) =>
        meets(scores["entry:" + e.id] ?? 0, item) &&
        (scene === undefined || meets(scores["scene:" + e.scene] ?? 0, scene)),
    )
    .map((e) => e.id);
}

export function designSignal(flags: Signals | undefined, ui: number): Signal | null {
  if (!flags || !meets(ui, 0.9)) return null;
  return flags.designMember ? "designMember" : flags.demoOpenSelf ? "demoOpenSelf" : null;
}

type SignalRules = { fingerprint: string; design: string[]; related?: string[] };
export function signalRules(
  dir: string,
  fingerprint: string,
  entries: Dataset["memories"],
  conditions: Dataset["conditions"],
) {
  const rules = read<SignalRules>(dir, "signal-rules.json");
  const valid = (ids: string[]) =>
    Array.isArray(ids) &&
    ids.length > 0 &&
    new Set(ids).size === ids.length &&
    ids.every((id) => entries.some((e) => e.id === id && e.scene === "ui"));
  if (
    rules.fingerprint !== fingerprint ||
    !valid(rules.design) ||
    !rules.design.every(
      (id) => conditions[id]?.signal === "design" && conditions[id]?.scope === "general",
    ) ||
    (rules.related !== undefined && !valid(rules.related))
  )
    throw Error("Invalid or stale signal rules.");
  return rules;
}

type SignalItem = {
  arm: string;
  turnId: string;
  entryId: string;
  signal: Signal;
  knownAtStart: boolean;
  a: ReturnType<typeof grade>;
  b: ReturnType<typeof grade>;
  final: ReturnType<typeof grade>;
};

function modelPicks(
  data: Dataset,
  turn: Dataset["cases"][number],
  version: Version,
  scores: NonNullable<Observation["scores"]>[],
  cut: Cut,
  union: boolean,
) {
  const pool = candidatesFor(data, turn, version);
  const item = cut.items?.[version] ?? cut.item;
  const gate = version === "V1" || version === "V2" || (version !== "V4" && cut.gate !== false);
  if (union || version === "V4") return passingItems(pool.candidates, scores[0] ?? {}, item);
  if (version === "V0" || version === "V0+")
    return Selection.selectJudged(pool, scores, item, gate ? cut.scene : 0).selected;
  return pool.candidates
    .filter((e) =>
      scores.some(
        (row) =>
          (!gate || (row[`scene:${e.scene}`] ?? 0) >= cut.scene) &&
          (version === "V1" ||
            (version === "V2" && data.conditions[e.id]!.scope === "general") ||
            (row[`entry:${e.id}`] ?? 0) >= item),
      ),
    )
    .map((e) => e.id);
}

export function evaluate(
  data: Dataset,
  version: Version | Version[],
  rows: Replay["rows"],
  answers: Record<string, Answer>,
  cut: Cut,
  frozen: Reviews,
  signals?: { rows: SignalRows; design: string[] },
  signalItems?: SignalItem[],
) {
  const legacy = version === "V0" || version === "V0+";
  const union = Array.isArray(version);
  const arms = union ? version : [version];
  const hasScenes = arms.some((v) => v !== "V4");
  const results = new Map(rows.map((r) => [r.version + ":" + r.id, r.observations]));
  const sources = {
    model: sourceTotals(),
    design: sourceTotals(),
    signalOnly: sourceTotals(),
    overlap: 0,
  };
  const scenes = [...new Set(data.entries.map((e) => e.scene))];
  const seen = new Set<string>();
  const metrics = new Map<string, Totals[]>();
  const failures: Record<string, number> = {};
  let calls = 0,
    unavailable = 0,
    duplicates = 0,
    unknownContext = 0,
    uncoveredSceneTurns = 0,
    insufficientTurns = 0,
    insufficientItems = 0;
  for (const t of data.cases) {
    const answer = answers[t.id]!;
    const model = new Set<string>();
    const observations: Observation[] = [];
    const predictions = new Set<TasteScene>();
    let sceneResponse = false;
    let ui = 0;
    for (const arm of arms) {
      const observed = results.get(arm + ":" + t.id);
      if (!observed?.length) throw Error("Incomplete comparison.");
      observations.push(...observed);
      const mean = meanScores(observed);
      if (arm === "V0+") ui = mean["scene:ui"] ?? 0;
      const scores =
        union || arm === "V4"
          ? Object.keys(mean).length
            ? [mean]
            : []
          : observed.flatMap((r) => (r.scores ? [r.scores] : []));
      if (arm !== "V4" && scores.length) {
        sceneResponse = true;
        for (const scene of scenes)
          if (scores.some((row) => meets(row["scene:" + scene] ?? 0, cut.scene)))
            predictions.add(scene);
      }
      for (const id of modelPicks(data, t, arm, scores, cut, union)) model.add(id);
    }
    const predicted = [...predictions];
    if (!observations.some((obs) => obs.scores)) unavailable++;
    for (const obs of observations) {
      if (obs.sent) calls++;
      if (!obs.scores) failures[obs.status] = (failures[obs.status] ?? 0) + 1;
    }
    if (frozen.a[t.id]!.insufficient || frozen.b[t.id]!.insufficient) {
      insufficientTurns++;
      insufficientItems += data.entries.length;
      continue;
    }
    const selectedIds = new Set(model);
    const signal = designSignal(signals?.rows[t.id], ui);
    const additions = new Map<string, Signal>();
    if (signal && signals) {
      for (const id of signals.design) {
        if (model.has(id)) {
          sources.overlap++;
          continue;
        }
        additions.set(id, signal);
        selectedIds.add(id);
      }
    }
    const selected = [...selectedIds].map((id) => data.entries.find((e) => e.id === id)!);
    for (const entry of selected) {
      if (!t.context) {
        unknownContext++;
        continue;
      }
      const key = `${t.context}:${entry.id}:${entry.version}`;
      if (seen.has(key)) duplicates++;
      seen.add(key);
    }
    const line = legacy ? Selection.legacyLine : positiveLine;
    const chars = legacy
      ? Selection.legacyNote(selected).length
      : selected.length
        ? [intro, ...selected.map(line)].join("\n").length
        : 0;
    const record = (name: string, num: number, den = 1) => {
      const values = metrics.get(name) ?? [];
      values.push({ group: t.group, weight: t.weight, num, den });
      metrics.set(name, values);
    };
    record("callsPerTurn", observations.filter((obs) => obs.sent).length);
    record("charsPerTurn", chars);
    record("entriesPerTurn", selected.length);
    const labeled = (e: TasteEntry) => grade(answer, e.id);
    const needed = data.entries.filter((e) => labeled(e) === "该带");
    const unknown = data.entries.filter((e) => labeled(e) === "证据不足");
    insufficientItems += unknown.length;
    const known = selected.filter((e) => labeled(e) !== "证据不足");
    const harmless = known.filter((e) => labeled(e) === "无害");
    const harmlessChars = harmless.reduce((n, e) => n + line(e).length + 1, 0);
    const hit = (e: TasteEntry) => selectedIds.has(e.id);
    record("recall", needed.filter(hit).length, needed.length);
    record("wrongShare", known.filter((e) => labeled(e) === "不该带").length, known.length);
    record("harmlessShare", harmless.length, known.length);
    record("harmlessPerTurn", harmless.length, Number(!answer.insufficient));
    record("harmlessCharsPerTurn", harmlessChars, Number(!answer.insufficient));
    record("harmlessCharShare", harmlessChars, answer.insufficient ? 0 : chars);
    const none = !needed.length && !unknown.length;
    record("injectedOnZeroRequired", Number(none && selected.length > 0), Number(none));
    const labeledScenes = answer.insufficient ? [] : answer.scenes!;
    const expected = labeledScenes.filter((s) => scenes.includes(s));
    if (expected.length !== labeledScenes.length) uncoveredSceneTurns++;
    const exact =
      sceneResponse &&
      expected.length === predicted.length &&
      predicted.every((s) => expected.includes(s));
    const gradedScene = hasScenes && !answer.insufficient;
    record("exactSceneSet", Number(gradedScene && exact), Number(gradedScene));
    const reviews = data.entries.map((entry) => ({
      id: entry.id,
      scene: entry.scene,
      a: grade(frozen.a[t.id]!, entry.id),
      b: grade(frozen.b[t.id]!, entry.id),
      selected: hit(entry),
    }));
    for (const r of reviews) {
      if (!r.selected) continue;
      const final = grade(answer, r.id);
      const add = (source: ReturnType<typeof sourceTotals>) => {
        source.count++;
        if (final === "该带") source.required++;
        if (r.a === "该带" && r.b === "该带") source.strictRequired++;
        if (r.a === "该带" || r.b === "该带") source.broadRequired++;
        if (r.a === "不该带" && r.b === "不该带") source.strictWrong++;
      };
      const signal = additions.get(r.id);
      if (!signal) {
        add(sources.model);
        continue;
      }
      const knownAtStart = signal === "designMember";
      add(sources.signalOnly);
      add(sources.design);
      signalItems?.push({
        arm: arms.join("∪"),
        turnId: t.id,
        entryId: r.id,
        signal,
        knownAtStart,
        a: r.a,
        b: r.b,
        final,
      });
    }
    const recordReviews = (items: typeof reviews, suffix: string) => {
      const both = items.filter((r) => r.a === "该带" && r.b === "该带");
      const either = items.filter((r) => r.a === "该带" || r.b === "该带");
      const picked = items.filter((r) => r.selected);
      record("strictRecall" + suffix, both.filter((r) => r.selected).length, both.length);
      record("broadRecall" + suffix, either.filter((r) => r.selected).length, either.length);
      record(
        "strictWrongShare" + suffix,
        picked.filter((r) => r.a === "不该带" && r.b === "不该带").length,
        picked.length,
      );
    };
    recordReviews(reviews, "");
    for (const scene of scenes) {
      recordReviews(
        reviews.filter((r) => r.scene === scene),
        "." + scene,
      );
      const relevant = needed.filter((e) => e.scene === scene);
      record("recall." + scene, relevant.filter(hit).length, relevant.length);
      const correct = sceneResponse && predicted.includes(scene) === expected.includes(scene);
      record("accuracy." + scene, Number(gradedScene && correct), Number(gradedScene));
    }
  }
  return {
    calls,
    sources,
    failures,
    unavailable,
    duplicates,
    unknownContext,
    uncoveredSceneTurns,
    insufficientTurns,
    insufficientItems,
    metrics: Object.fromEntries([...metrics].map(([key, rows]) => [key, ratio(rows)])),
  };
}

export function complete(observations: Observation[], dual: boolean) {
  return (
    observations.length === (dual ? 2 : 1) &&
    observations[0]?.order === "forward" &&
    (!dual || observations[1]?.order === "reverse")
  );
}

type Options = {
  scene?: string | undefined;
  item?: string | undefined;
  items?: string | undefined;
  union?: string | undefined;
  gate?: string | undefined;
  signals?: boolean | undefined;
};

export function comparison(saved: Replay, options: Options) {
  const arms = parseArms(saved.arms?.join(","));
  const union = options.union === undefined ? [] : parseArms(options.union);
  if (union.length === 1 || union.some((v) => !arms.includes(v) || v === "V1" || v === "V2"))
    throw Error("Union needs at least two recorded arms with per-item scores.");
  if (options.gate !== undefined && options.gate !== "on" && options.gate !== "off")
    throw Error("Use --scene-gate on or off.");
  const threshold = (value: string | number) => {
    const n = Number(value);
    if (!(n > 0 && n <= 1)) throw Error("Thresholds must be in (0,1].");
    return n;
  };
  const perArm = options.items ?? (options.item?.includes("=") ? options.item : undefined);
  const global = options.item?.includes("=") ? undefined : options.item;
  const items: Partial<Record<Version, number>> = {};
  if (perArm !== undefined) {
    for (const pair of perArm.split(",")) {
      const [name, value, extra] = pair.split("=");
      const arm = arms.find((v) => v === name?.trim());
      if (!arm || !value || extra !== undefined || items[arm] !== undefined)
        throw Error("Supply one threshold per recorded arm, e.g. V0+=0.65,V4=0.6.");
      items[arm] = threshold(value);
    }
  }
  if (arms.includes("V4") && global === undefined) {
    items.V4 ??= 0.6;
    if (union.includes("V0+") && union.includes("V4")) items["V0+"] ??= 0.4;
  }
  const cut = {
    scene: threshold(options.scene ?? Selection.SCENE_THRESHOLD),
    item: threshold(global ?? Selection.itemThreshold(saved.protocol)),
    items,
    gate: options.gate !== "off",
  };
  return { arms, union, cut };
}

export function score(data: Dataset, dir: string, saved: Replay, options: Options) {
  const { arms, union, cut } = comparison(saved, options);
  if (
    saved.fingerprint !== data.fingerprint ||
    saved.conditions !== hash(JSON.stringify(data.conditions))
  )
    throw Error("Scores belong to a different dataset or question set.");
  if (
    saved.rows.length !== data.cases.length * arms.length ||
    saved.rows.some((row) => !complete(row.observations, saved.dual))
  )
    throw Error("Incomplete scores.");
  const snapshot = options.signals ? read<SignalSnapshot>(dir, "signals.json") : undefined;
  if (snapshot) checkSnapshot(snapshot, data.fingerprint);
  if (snapshot && !arms.includes("V0+")) throw Error("Design signals require V0+ scores.");
  const design = snapshot
    ? signalRules(dir, data.fingerprint, data.memories, data.conditions).design
    : undefined;
  const signals = snapshot
    ? signalCounts(
        snapshot.rows,
        data.cases.map((t) => t.id),
      )
    : undefined;
  const { answers, agreement, frozen } = adjudicated(data, dir);
  const items: SignalItem[] = [];
  const run = (v: Version | Version[]) =>
    evaluate(
      data,
      v,
      saved.rows,
      answers,
      cut,
      frozen,
      snapshot && design ? { rows: snapshot.rows, design } : undefined,
      items,
    );
  const results = Object.fromEntries(arms.map((v) => [v, run(v)]));
  if (union.length) results[union.join("∪")] = run(union);
  const variant =
    union.length || !cut.gate || Object.keys(cut.items).length || signals
      ? "-" + hash(JSON.stringify([cut, union, design]))
      : "";
  const suffix = `${cut.scene}-${cut.item}${variant}.json`;
  const signalItemsFile = signals ? "signal-items-" + suffix : undefined;
  const report = {
    designRulesHash: design ? hash(JSON.stringify(design)) : undefined,
    metricScope: signals ? "retrospective_upper_bound" : "model_only",
    signalItemsFile,
    cut,
    union,
    signals,
    agreement,
    protocol: saved.protocol,
    dual: saved.dual,
    v2Source: saved.v2Source,
    sampled: data.sampled,
    excluded: data.excluded,
    results,
  };
  save(dir, "report-" + suffix, report);
  if (signalItemsFile) save(dir, signalItemsFile, items);
  return report;
}
