import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import type { RunId, ServerSettings, TasteEntry, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import type * as SqlClient from "effect/sql/SqlClient";
import { recallQuestion } from "./TastePrompts.ts";
import * as Judge from "./JudgeModel.ts";
import * as Store from "./TasteStore.ts";

const tokens = (text: string) =>
  new Set(text.toLowerCase().match(/[\p{Script=Han}]|[\p{L}\p{N}]+/gu) ?? []);
export function rank(entries: ReadonlyArray<TasteEntry>, text: string) {
  const query = tokens(text);
  return entries
    .map((entry) => {
      const words = tokens([entry.scene, entry.title, entry.recallWhen].join(" "));
      let hits = 0;
      for (const word of words) if (query.has(word)) hits++;
      const scene = text.includes(entry.scene);
      return {
        entry,
        score:
          (scene ? 2 : 0) + (hits >= Math.min(2, words.size) ? hits / Math.max(1, words.size) : 0),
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
type Selection = { note: string; accepted: Effect.Effect<void> };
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
export const deactivate = (root: string) => states.delete(root);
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
  if (!state?.entries.length) return null;
  const task = input();
  return task?.text.trim()
    ? forTurn(state, threadId, runId, task.text, recentMessages(task.messages, task.id))
    : null;
}
const ids = (raw: string) => JSON.parse(raw) as string[];
const select = Effect.fn("TasteRecall.select")(function* (
  state: Active,
  threadId: ThreadId,
  runId: RunId,
  text: string,
  recent: ReadonlyArray<string>,
) {
  const started = (yield* DateTime.now).epochMilliseconds,
    db = state.db;
  const previous = yield* db<{
    selected: string;
    matched: string;
  }>`SELECT selected,matched FROM vibeboss_taste_runs WHERE thread_id=${threadId} AND run_id=${runId}`;
  const ranked = rank(state.entries, text.slice(0, 2000));
  const matched = previous[0]
    ? ids(previous[0].matched)
    : ranked.filter((x) => x.score > 0).map((x) => x.entry.id);
  let selected = matched.slice(0, 5);
  if (previous[0]) selected = ids(previous[0].selected);
  else if (state.settings.judgeModel) {
    const candidates = ranked.slice(0, 80).map((x) => x.entry);
    const stateText = encodeJson({
      recent: recent.slice(-2).map((s) => s.slice(-400)),
      task: text.slice(0, 2000),
    });
    const ask = (items: ReadonlyArray<TasteEntry>) =>
      Judge.judge(
        state.settings,
        stateText,
        Object.fromEntries(items.map((e) => [e.id, recallQuestion(e)])),
      ).pipe(Effect.provideService(SecretResolverTag, state.resolver));
    const results = yield* Effect.all(
      state.settings.tasteJudgeDualOrder
        ? [ask(candidates), ask([...candidates].reverse())]
        : [ask(candidates)],
      { concurrency: 2 },
    );
    const good = results.flatMap((r) => ("scores" in r ? [r.scores] : []));
    if (good.length)
      selected = candidates
        .map((e) => ({ id: e.id, p: Math.max(...good.map((scores) => scores[e.id] ?? 0)) }))
        .filter((x) => x.p >= (state.settings.judgeModel?.protocol === "systemone" ? 0.85 : 0.9))
        .sort((a, b) => b.p - a.p)
        .slice(0, 8)
        .map((x) => x.id);
  }
  const at = yield* DateTime.now;
  const latencyMs = at.epochMilliseconds - started;
  const remember = rememberRun(
    db,
    threadId,
    runId,
    matched,
    selected,
    DateTime.formatIso(at),
    latencyMs,
  );
  if (!previous.length) yield* remember;
  return selection(state, threadId, runId, matched, selected, remember);
});
const rememberRun = (
  db: Db,
  threadId: ThreadId,
  runId: RunId,
  matched: readonly string[],
  selected: readonly string[],
  at: string,
  latencyMs: number,
) =>
  db`INSERT OR IGNORE INTO vibeboss_taste_runs(thread_id,run_id,matched,selected,at,latency_ms) VALUES(${threadId},${runId},${encodeJson(matched)},${encodeJson(selected)},${at},${latencyMs})`;
function selection(
  state: Active,
  threadId: ThreadId,
  runId: RunId,
  matched: readonly string[],
  selected: readonly string[],
  remember: ReturnType<typeof rememberRun>,
) {
  const entries = selected.flatMap((id) => state.entries.find((e) => e.id === id) ?? []);
  const db = state.db;
  const accepted = db
    .withTransaction(
      Effect.gen(function* () {
        if (yield* Deferred.isDone(state.stop)) return;
        yield* remember;
        const changed = yield* db<{
          at: string;
        }>`UPDATE vibeboss_taste_runs SET delivered=1 WHERE thread_id=${threadId} AND run_id=${runId} AND delivered=0 RETURNING at`;
        if (!changed[0]) return;
        for (const id of new Set([...matched, ...entries.map((e) => e.id)])) {
          const entry = yield* Store.get(db, id);
          if (entry)
            yield* Store.save(
              db,
              Store.counted(entry, Store.weekOf(changed[0].at), {
                tasks: 1,
                injections: entries.some((e) => e.id === id) ? 1 : 0,
              }),
            );
        }
      }),
    )
    .pipe(Effect.raceFirst(Deferred.await(state.stop)), Effect.ignore);
  return {
    note: entries.length
      ? "## 审美记忆（本轮相关）\n" +
        entries
          .map(
            (e) =>
              `- 避免：${e.avoid}；期望：${e.want}${e.scriptable ? "；可用程序检查：" + e.scriptable : ""}`,
          )
          .join("\n")
      : "",
    accepted,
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
    Effect.timeoutOrElse({
      duration: "1500 millis",
      orElse: Effect.fn("TasteRecall.fallback")(function* () {
        const matched = rank(state.entries, text.slice(0, 2000))
            .filter((r) => r.score > 0)
            .map((r) => r.entry.id),
          selected = matched.slice(0, 5);
        return selection(
          state,
          threadId,
          runId,
          matched,
          selected,
          rememberRun(
            state.db,
            threadId,
            runId,
            matched,
            selected,
            DateTime.formatIso(yield* DateTime.now),
            1500,
          ),
        );
      }),
    }),
    Effect.raceFirst(Deferred.await(state.stop).pipe(Effect.as(null))),
    Effect.orElseSucceed(() => null),
  );
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
