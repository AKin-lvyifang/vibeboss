import * as Schema from "effect/Schema";
import type { TasteEntry } from "@t3tools/contracts";
import { recallQuestions } from "./TastePrompts.ts";
import { isClassified } from "./TasteStore.ts";

export const TURN_RECALL_BUDGET_MS = 5_000;
export const SCENE_THRESHOLD = 0.9;
const TURN_TASK_LIMIT = 2_000;
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
function tokens(text: string, limit = text.length) {
  const words = new Set<string>();
  for (const { index, segment, isWordLike } of segmenter.segment(text)) {
    if (index + segment.length > limit) break;
    if (isWordLike && [...segment].length >= 2) words.add(segment.toLowerCase());
  }
  return words;
}
const wordsByEntry = new WeakMap<TasteEntry, ReadonlySet<string>>();

function entryWords(entry: TasteEntry) {
  const cached = wordsByEntry.get(entry);
  if (cached) return cached;
  const words = tokens([entry.title, entry.recallWhen].join(" "));
  wordsByEntry.set(entry, words);
  return words;
}

export function rank(entries: ReadonlyArray<TasteEntry>, text: string, limit = text.length) {
  const query = tokens(text, limit);
  return entries
    .filter(isClassified)
    .map((entry) => {
      const words = entryWords(entry);
      let hits = 0;
      for (const word of words) if (query.has(word)) hits++;
      return {
        entry,
        score: hits >= Math.min(2, words.size) ? hits / Math.max(1, words.size) : 0,
      };
    })
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
}
export function recentMessages(
  messages: readonly { id: string; role: string; text: string }[],
  current: string,
) {
  const recent: string[] = [];
  const end = messages.findLastIndex((m) => m.id === current);
  for (let i = end - 1; i >= 0 && recent.length < 2; i--) {
    const m = messages[i]!;
    if ((m.role === "user" || m.role === "assistant") && m.text.trim())
      recent.unshift(m.text.slice(-400));
  }
  return recent;
}

export function forgetWords(entry: TasteEntry) {
  wordsByEntry.delete(entry);
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export function legacyState(text: string, recent: readonly string[]) {
  return encodeJson({
    recent: recent.slice(-2).map((s) => s.slice(-400)),
    task: text.slice(0, TURN_TASK_LIMIT),
  });
}

export function prepareCandidates(entries: readonly TasteEntry[], text: string, full = false) {
  const ranked = rank(entries, text, full ? text.length : TURN_TASK_LIMIT);
  const wordMatches = ranked.filter((x) => x.score > 0).map((x) => x.entry);
  const candidates = ranked.slice(0, 80).map((x) => x.entry);
  return { wordMatches, candidates, scenes: new Set(ranked.map((r) => r.entry.scene)) };
}

type Candidates = ReturnType<typeof prepareCandidates>;
export function questionsFor({ scenes, candidates }: Candidates) {
  return recallQuestions(scenes, candidates);
}

export function selectKeywords({ wordMatches }: Candidates, latencyMs: number) {
  const matched = wordMatches.map((e) => e.id);
  return { matched, selected: latencyMs < TURN_RECALL_BUDGET_MS ? matched.slice(0, 5) : [] };
}

export function selectJudged(
  { candidates, wordMatches }: Candidates,
  good: ReadonlyArray<Readonly<Record<string, number>>>,
  itemThreshold: number,
  sceneThreshold = SCENE_THRESHOLD,
) {
  const scenePasses = (scores: Readonly<Record<string, number>>, scene: string) =>
    (scores[`scene:${scene}`] ?? 0) >= sceneThreshold;
  const matched = wordMatches
    .filter((e) => good.some((scores) => scenePasses(scores, e.scene)))
    .map((e) => e.id);
  const selected = candidates
    .map((entry) => ({
      id: entry.id,
      score: Math.max(
        0,
        ...good
          .filter((scores) => scenePasses(scores, entry.scene))
          .map((scores) => scores[`entry:${entry.id}`] ?? 0),
      ),
    }))
    .filter((item) => item.score >= itemThreshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((item) => item.id);
  return { matched, selected };
}

export const itemThreshold = (protocol: "systemone" | "openaiCompatible") =>
  protocol === "systemone" ? 0.85 : 0.9;

export function legacyLine(e: TasteEntry) {
  return `- 避免：${e.avoid}；期望：${e.want}${e.scriptable ? "；可用程序检查：" + e.scriptable : ""}`;
}

export function legacyNote(entries: readonly TasteEntry[]) {
  return entries.length ? "## 避坑记忆（本轮相关）\n" + entries.map(legacyLine).join("\n") : "";
}
