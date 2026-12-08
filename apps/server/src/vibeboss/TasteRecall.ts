import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import type { RunId, ServerSettings, TasteEntry, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import type * as SqlClient from "effect/sql/SqlClient";
import { recallQuestions } from "./TastePrompts.ts";
import { delivery } from "./TasteDelivery.ts";
import * as Judge from "./JudgeModel.ts";
import * as Store from "./TasteStore.ts";

const TURN_RECALL_BUDGET_MS = 5_000;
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
    .filter(Store.isClassified)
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
function recentMessages(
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
type Db = SqlClient.SqlClient;
type Resolver = SecretResolver.SecretResolver["Service"];
type Selection = { note: string; accepted: Effect.Effect<void>; dropped: Effect.Effect<void> };
interface Active {
  db: Db;
  resolver: Resolver;
  settings: ServerSettings;
  entries: ReadonlyArray<TasteEntry>;
  stop: Deferred.Deferred<void>;
}
const states = new Map<string, Active>();
export const active = (root: string) => states.get(root);
export const activate = (root: string, state: Active) => states.set(root, state);
/** Revoke pending sends immediately, before the worker processes the settings notification. */
export function stopCycle(root: string) {
  const state = states.get(root);
  if (state) Deferred.doneUnsafe(state.stop, Effect.void);
}
export function deactivate(root: string) {
  stopCycle(root);
  for (const entry of active(root)?.entries ?? []) wordsByEntry.delete(entry);
  states.delete(root);
}
export const refresh = Effect.fn("TasteRecall.refresh")(function* (root: string) {
  const state = active(root);
  if (state) state.entries = yield* Store.entries(state.db);
});
export function prepareTurn(
  root: string,
  threadId: ThreadId,
  runId: RunId,
  input: () => {
    text: string;
    id: string;
    messages: readonly { id: string; role: string; text: string }[];
  } | null,
) {
  const state = active(root);
  if (!state?.entries.some(Store.isClassified) || Deferred.isDoneUnsafe(state.stop)) return null;
  const task = input();
  return task?.text.trim()
    ? forTurn(state, threadId, runId, task.text, recentMessages(task.messages, task.id))
    : null;
}
const select = Effect.fn("TasteRecall.select")(function* (
  state: Active,
  threadId: ThreadId,
  runId: RunId,
  text: string,
  recent: ReadonlyArray<string>,
) {
  const started = (yield* DateTime.now).epochMilliseconds;
  const deadlineMs = started + TURN_RECALL_BUDGET_MS;
  const ranked = rank(state.entries, text, TURN_TASK_LIMIT);
  if (!ranked.length) return null;
  const wordMatches = ranked.filter((x) => x.score > 0).map((x) => x.entry);
  let matched = wordMatches.map((e) => e.id);
  let selected: string[] = [];
  if (state.settings.judgeModel) {
    const candidates = ranked.slice(0, 80).map((x) => x.entry);
    const stateText = encodeJson({
      recent: recent.slice(-2).map((s) => s.slice(-400)),
      task: text.slice(0, TURN_TASK_LIMIT),
    });
    const scenes = new Set(ranked.map((r) => r.entry.scene));
    const questions = recallQuestions(scenes, candidates);
    const ask = (ordered: typeof questions) =>
      Judge.judge(state.settings, stateText, Object.fromEntries(ordered), false, deadlineMs).pipe(
        Effect.provideService(SecretResolverTag, state.resolver),
      );
    const results = yield* Effect.all(
      state.settings.tasteJudgeDualOrder
        ? [ask(questions), ask([...questions].reverse())]
        : [ask(questions)],
      { concurrency: 2 },
    );
    const good = results.flatMap((r) => ("scores" in r ? [r.scores] : []));
    const itemThreshold = state.settings.judgeModel.protocol === "systemone" ? 0.85 : 0.9;
    const scenePasses = (scores: Readonly<Record<string, number>>, scene: string) =>
      (scores[`scene:${scene}`] ?? 0) >= SCENE_THRESHOLD;
    matched = wordMatches
      .filter((e) => good.some((scores) => scenePasses(scores, e.scene)))
      .map((e) => e.id);
    selected = candidates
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
  }
  const latencyMs = (yield* DateTime.now).epochMilliseconds - started;
  if (!state.settings.judgeModel && latencyMs < TURN_RECALL_BUDGET_MS)
    selected = matched.slice(0, 5);
  return selection(state, threadId, runId, matched, selected, latencyMs);
});
function selection(
  state: Active,
  threadId: ThreadId,
  runId: RunId,
  matched: readonly string[],
  selected: readonly string[],
  latencyMs: number,
) {
  const entries = selected.flatMap((id) => state.entries.find((e) => e.id === id) ?? []);
  return {
    note: entries.length
      ? "## 避坑记忆（本轮相关）\n" +
        entries
          .map(
            (e) =>
              `- 避免：${e.avoid}；期望：${e.want}${e.scriptable ? "；可用程序检查：" + e.scriptable : ""}`,
          )
          .join("\n")
      : "",
    ...delivery(
      state.db,
      state.stop,
      threadId,
      runId,
      matched,
      entries.map((e) => e.id),
      latencyMs,
    ),
  } satisfies Selection;
}
import { SecretResolver as SecretResolverTag } from "@t3tools/secret-provider-core/server/SecretResolver";
export function forTurn(
  state: Active,
  threadId: ThreadId,
  runId: RunId,
  text: string,
  recent: ReadonlyArray<string>,
) {
  return select(state, threadId, runId, text, recent).pipe(
    Effect.raceFirst(Deferred.await(state.stop).pipe(Effect.as(null))),
    Effect.orElseSucceed(() => null),
  );
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
