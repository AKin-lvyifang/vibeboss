import { packPicks, unionPicks } from "../../apps/server/src/vibeboss/TastePicks.ts";
import { isTasteScene } from "@t3tools/contracts";
import { frozenReviews, type Reviews } from "./label.ts";
import { conditionFile, type Dataset, type Replay } from "./replay.ts";
import { hash, home, read, save } from "./sample.ts";
import { complete, designSignal, meanScores, passingItems, ratio, signalRules } from "./score.ts";
import { checkSnapshot, signalCounts, type SignalSnapshot } from "./signals.ts";

type Turn = Pick<Dataset["cases"][number], "id" | "group" | "weight">;
type Trial = {
  turns: Turn[];
  memories: Dataset["memories"];
  frozen: Reviews;
  rows: Replay["rows"];
  signals?: { snapshot: SignalSnapshot; design: string[]; related?: string[] };
};

type Counts = {
  group: string;
  weight: number;
  hits: number;
  required: number;
  wrong: number;
  selected: number;
};
function summarize(counts: Counts[], previous?: { wrong: number; selected: number }) {
  const recall = ratio(counts.map((c) => ({ ...c, num: c.hits, den: c.required })));
  const errors = ratio(counts.map((c) => ({ ...c, num: c.wrong, den: c.selected })));
  return {
    hits: recall.numerator,
    required: recall.denominator,
    wrong: errors.numerator,
    selected: errors.denominator,
    recall: `${recall.numerator}/${recall.denominator}`,
    wrongShare: `${errors.numerator}/${errors.denominator}`,
    raw: { recall: recall.rawValue, wrongShare: errors.rawValue },
    weighted: { recall: recall.value, wrongShare: errors.value },
    delta: previous
      ? {
          wrong: errors.numerator - previous.wrong,
          selected: errors.denominator - previous.selected,
        }
      : null,
    overEight: counts.filter((c) => c.selected > 8).length,
  };
}

// A fixed historical comparison. Only recorded questions can qualify, even if the live catalog changes.
export function gradeAcceptance({ turns, memories, frozen, rows, signals }: Trial) {
  const results = new Map(rows.map((r) => [r.version + ":" + r.id, r.observations]));
  if (results.size !== rows.length || rows.length !== turns.length * 3)
    throw Error("Duplicate or incomplete acceptance results.");
  const stages = new Map<string, Counts[]>();
  const budgets = new Map<string, Counts[]>();
  let excluded = 0;
  for (const { id, group, weight } of turns) {
    const scores = (arm: "V0" | "V0+" | "V4") => {
      const pair = results.get(arm + ":" + id);
      if (!pair || !complete(pair, true) || pair.some((o) => !o.scores))
        throw Error("Acceptance requires complete forward and reverse scores.");
      const mean = meanScores(pair);
      const itemCount = memories.filter((e) => Number.isFinite(mean["entry:" + e.id])).length;
      const expected = arm === "V4" ? memories.length : Math.min(memories.length, 80);
      if (
        itemCount !== expected ||
        (arm !== "V4" && memories.some((e) => !Number.isFinite(mean["scene:" + e.scene])))
      )
        throw Error("Incomplete scores for the frozen questions.");
      return mean;
    };
    const baseline = scores("V0");
    const original = scores("V0+");
    const prepared = scores("V4");
    const a = frozen.a[id]!,
      b = frozen.b[id]!;
    if (a.insufficient || b.insufficient) {
      excluded++;
      continue;
    }
    const both = (grade: "该带" | "不该带") =>
      memories.filter((e) => a.grades[e.id] === grade && b.grades[e.id] === grade);
    const required = both("该带"),
      wrong = both("不该带");
    const record = (stage: string, picks: Set<string>, target = stages) => {
      const counts = target.get(stage) ?? [];
      counts.push({
        group,
        weight,
        hits: required.filter((e) => picks.has(e.id)).length,
        required: required.length,
        wrong: wrong.filter((e) => picks.has(e.id)).length,
        selected: picks.size,
      });
      target.set(stage, counts);
    };
    record("V0", new Set(passingItems(memories, baseline, 0.85, 0.9)));
    const picks = new Set([
      ...passingItems(memories, original, 0.4),
      ...passingItems(memories, prepared, 0.6),
    ]);
    record("union", picks);
    // Frozen turns are sampled independently. Do not infer native delivery from their order.
    const live = unionPicks(memories, original, prepared);
    if (live.length !== picks.size || live.some(({ entry }) => !picks.has(entry.id)))
      throw Error("Live selection diverges from the frozen union.");
    for (const limit of [2_000, 4_000]) {
      record(String(limit), new Set(packPicks(live, new Set(), limit).selected), budgets);
    }
    if (!signals) continue;
    const signal = designSignal(signals.snapshot.rows[id], original["scene:ui"] ?? 0);
    if (signal === "designMember") for (const key of signals.design) picks.add(key);
    record("atStart", picks);
    if (signal === "demoOpenSelf") for (const key of signals.design) picks.add(key);
    record("retrospective", picks);
    if (signals.related) {
      if (signals.related.some((key) => picks.has(key)))
        for (const key of signals.related) picks.add(key);
      record("manualGroup", picks);
    }
  }
  const comparisons: Record<string, ReturnType<typeof summarize>> = {};
  let previous: ReturnType<typeof summarize> | undefined;
  for (const [name, counts] of stages) {
    previous = summarize(counts, previous);
    comparisons[name] = previous;
  }
  return {
    reviewed: turns.length,
    excluded,
    eligible: turns.length - excluded,
    comparisons,
    budgets: Object.fromEntries(
      [...budgets].map(([key, counts]) => [key, summarize(counts, comparisons.union)]),
    ),
  };
}

export function acceptance(source: string, out: string, withSignals: boolean) {
  if (source === out) throw Error("Use a separate output directory for acceptance.");
  const saved = read<Replay>(source, "scores.json");
  const { fingerprint } = read<{ fingerprint: string }>(source, "labels.json");
  const { memories, cases } = read<{ memories: Dataset["memories"]; cases: { id: string }[] }>(
    source,
    "a/material.json",
  );
  const conditions = read<Dataset["conditions"]>(home, conditionFile(saved.conditionsFile, ["V4"]));
  if (
    !saved.dual ||
    !fingerprint ||
    saved.fingerprint !== fingerprint ||
    saved.conditions !== hash(JSON.stringify(conditions)) ||
    memories.length !== Object.keys(conditions).length ||
    new Set(memories.map((e) => e.id)).size !== memories.length ||
    memories.some((e) => !isTasteScene(e.scene) || conditions[e.id]?.version !== e.version)
  )
    throw Error("Stale acceptance packet, catalog or scores.");
  const frozen = frozenReviews({ cases, memories, fingerprint }, source);
  const sample = read<{ cases: Turn[] }>(source, "sample.json").cases;
  const manifest = new Map(sample.map((t) => [t.id, t]));
  if (!cases.length || manifest.size !== sample.length) throw Error("Empty or duplicate sample.");
  const turns = cases.map(({ id }) => {
    const turn = manifest.get(id);
    if (!turn?.group || !Number.isFinite(turn.weight) || turn.weight <= 0 || !manifest.delete(id))
      throw Error("Incomplete or duplicate acceptance sample.");
    return turn;
  });
  const trial: Trial = { turns, memories, frozen, rows: saved.rows };
  if (withSignals) {
    const snapshot = read<SignalSnapshot>(source, "signals.json");
    checkSnapshot(snapshot, fingerprint);
    signalCounts(
      snapshot.rows,
      turns.map((t) => t.id),
    );
    trial.signals = { ...signalRules(out, fingerprint, memories, conditions), snapshot };
  }
  const report = {
    fingerprint,
    rulesHash: trial.signals
      ? hash(JSON.stringify([trial.signals.design, trial.signals.related]))
      : undefined,
    ...gradeAcceptance(trial),
  };
  save(out, "acceptance.json", report);
  return report;
}
