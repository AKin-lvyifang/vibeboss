import type { TasteEntry } from "@t3tools/contracts";
import * as Selection from "../../apps/server/src/vibeboss/TasteSelection.ts";
import { adjudicated, grade, type Answer, type Reviews } from "./label.ts";
import {
  candidatesFor,
  versions,
  type Dataset,
  type Replay,
  type Version,
  type Observation,
} from "./replay.ts";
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
type Cut = { scene: number; item: number };

export function evaluate(
  data: Dataset,
  version: Version,
  rows: Replay["rows"],
  answers: Record<string, Answer>,
  cut: Cut,
  frozen: Reviews,
) {
  const legacy = version === "V0" || version === "V0+";
  const results = new Map(
    rows.filter((r) => r.version === version).map((r) => [r.id, r.observations]),
  );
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
    const observations = results.get(t.id);
    if (!observations?.length) throw Error("Incomplete comparison.");
    const answer = answers[t.id]!;
    const good = observations.flatMap((r) => (r.scores ? [r.scores] : []));
    if (!good.length) unavailable++;
    for (const obs of observations) {
      if (obs.sent) calls++;
      if (!obs.scores) failures[obs.status] = (failures[obs.status] ?? 0) + 1;
    }
    const pool = candidatesFor(data, t, version);
    const predicted = scenes.filter((scene) =>
      good.some((scores) => (scores[`scene:${scene}`] ?? 0) >= cut.scene),
    );
    const selectedIds = legacy
      ? Selection.selectJudged(pool, good, cut.item, cut.scene).selected
      : pool.candidates
          .filter((e) =>
            good.some(
              (scores) =>
                (scores[`scene:${e.scene}`] ?? 0) >= cut.scene &&
                (version === "V1" ||
                  (version === "V2" && data.conditions[e.id]!.scope === "general") ||
                  (scores[`entry:${e.id}`] ?? 0) >= cut.item),
            ),
          )
          .map((e) => e.id);
    const selected = selectedIds.map((id) => data.entries.find((e) => e.id === id)!);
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
    const hit = (e: TasteEntry) => selectedIds.includes(e.id);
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
      good.length > 0 &&
      expected.length === predicted.length &&
      predicted.every((s) => expected.includes(s));
    record("exactSceneSet", Number(!answer.insufficient && exact), Number(!answer.insufficient));
    const reviews = data.entries.map((entry) => ({
      scene: entry.scene,
      a: grade(frozen.a[t.id]!, entry.id),
      b: grade(frozen.b[t.id]!, entry.id),
      selected: hit(entry),
    }));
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
      const correct = good.length > 0 && predicted.includes(scene) === expected.includes(scene);
      record(
        "accuracy." + scene,
        Number(!answer.insufficient && correct),
        Number(!answer.insufficient),
      );
    }
  }
  return {
    calls,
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

export function score(data: Dataset, dir: string, scene?: string, item?: string) {
  const { answers, agreement, frozen } = adjudicated(data, dir);
  const saved = read<Replay>(dir, "scores.json");
  if (
    saved.fingerprint !== data.fingerprint ||
    saved.conditions !== hash(JSON.stringify(data.conditions))
  )
    throw Error("Scores belong to a different dataset or question set.");
  if (
    saved.rows.length !== data.cases.length * versions.length ||
    saved.rows.some((row) => !complete(row.observations, saved.dual))
  )
    throw Error("Incomplete scores.");
  const cut = {
    scene: Number(scene ?? Selection.SCENE_THRESHOLD),
    item: Number(item ?? Selection.itemThreshold(saved.protocol)),
  };
  if (!Object.values(cut).every((n) => n > 0 && n <= 1))
    throw Error("Thresholds must be in (0,1].");
  const results = Object.fromEntries(
    versions.map((v) => [v, evaluate(data, v, saved.rows, answers, cut, frozen)]),
  );
  const report = {
    cut,
    agreement,
    protocol: saved.protocol,
    dual: saved.dual,
    v2Source: saved.v2Source,
    sampled: data.sampled,
    excluded: data.excluded,
    results,
  };
  save(dir, `report-${cut.scene}-${cut.item}.json`, report);
  return report;
}
