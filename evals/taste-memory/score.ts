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
import { checkSnapshot, signalCounts, type SignalRows, type SignalSnapshot } from "./signals.ts";
import { hash, read, save } from "./sample.ts";

type Totals = { group: string; weight: number; num: number; den: number };
const divide = (a: number, b: number) => (b ? a / b : null);
function ratio(rows: Totals[]) {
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

type Signal = "designMember" | "demoOpenSelf" | "netOp";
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
  // Unions compare raw item scores before either arm's scene gate or top-eight limit.
  if (!union && (version === "V0" || version === "V0+"))
    return Selection.selectJudged(pool, scores, item, gate ? cut.scene : 0).selected;
  return pool.candidates
    .filter((e) =>
      scores.some(
        (row) =>
          (union || !gate || (row[`scene:${e.scene}`] ?? 0) >= cut.scene) &&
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
  signals?: SignalRows,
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
    netOp: { knownAtStart: sourceTotals(), observedLater: sourceTotals() },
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
    for (const arm of arms) {
      const observed = results.get(arm + ":" + t.id);
      if (!observed?.length) throw Error("Incomplete comparison.");
      observations.push(...observed);
      const scores = observed.flatMap((r) => (r.scores ? [r.scores] : []));
      if (arm !== "V4" && scores.length) {
        sceneResponse = true;
        for (const scene of scenes)
          if (scores.some((row) => (row["scene:" + scene] ?? 0) >= cut.scene))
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
    const selectedIds = new Set(model);
    const flags = signals?.[t.id];
    const additions = new Map<string, Signal>();
    if (flags) {
      // Prefer the earlier trigger when a design assignment also reports progress.
      const design = flags.designMember
        ? "designMember"
        : flags.demoOpenSelf
          ? "demoOpenSelf"
          : null;
      for (const entry of data.entries) {
        const rule = data.conditions[entry.id]!.signal;
        const signal =
          rule === "design" ? design : rule === "netOp" && flags.netOp ? "netOp" : null;
        if (!signal) continue;
        if (model.has(entry.id)) {
          sources.overlap++;
          continue;
        }
        additions.set(entry.id, signal);
        selectedIds.add(entry.id);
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
    insufficientTurns += Number(answer.insufficient);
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
      const knownAtStart =
        signal === "designMember" || (signal === "netOp" && !!flags?.previousNetOp);
      add(sources.signalOnly);
      if (signal === "netOp")
        add(knownAtStart ? sources.netOp.knownAtStart : sources.netOp.observedLater);
      else add(sources.design);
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

function complete(observations: Observation[], dual: boolean) {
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
  if (arms.includes("V4") && global === undefined) items.V4 ??= 0.6;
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
  if (snapshot && !Object.values(data.conditions).some((c) => c.signal))
    throw Error("Signals need a matching snapshot and a catalog with signal mappings.");
  const signals = snapshot
    ? signalCounts(
        snapshot.rows,
        data.cases.map((t) => t.id),
      )
    : undefined;
  const { answers, agreement, frozen } = adjudicated(data, dir);
  const items: SignalItem[] = [];
  const run = (v: Version | Version[]) =>
    evaluate(data, v, saved.rows, answers, cut, frozen, snapshot?.rows, items);
  const results = Object.fromEntries(arms.map((v) => [v, run(v)]));
  if (union.length) results[union.join("∪")] = run(union);
  const variant =
    union.length || !cut.gate || Object.keys(cut.items).length || signals
      ? "-" + hash(JSON.stringify([cut, union, !!signals]))
      : "";
  const suffix = `${cut.scene}-${cut.item}${variant}.json`;
  const signalItemsFile = signals ? "signal-items-" + suffix : undefined;
  const report = {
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
