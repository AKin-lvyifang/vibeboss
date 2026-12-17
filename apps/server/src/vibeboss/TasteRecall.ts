import * as DateTime from "effect/DateTime";
import type { RunId, ServerSettings, TasteEntry, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import type * as SqlClient from "effect/sql/SqlClient";
import * as SelectionLogic from "./TasteSelection.ts";
import { delivery } from "./TasteDelivery.ts";
import * as Judge from "./JudgeModel.ts";
import * as Store from "./TasteStore.ts";

export { rank, SCENE_THRESHOLD } from "./TasteSelection.ts";
type Db = SqlClient.SqlClient;
type Resolver = SecretResolver.SecretResolver["Service"];
type Selection = { note: string; accepted: Effect.Effect<void>; dropped: Effect.Effect<void> };
interface Active {
  db: Db;
  resolver: Resolver;
  settings: ServerSettings;
  entries: ReadonlyArray<TasteEntry>;
  stop: Deferred.Deferred<void>;
  wake?: Effect.Effect<void>;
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
  for (const entry of active(root)?.entries ?? []) SelectionLogic.forgetWords(entry);
  states.delete(root);
}
export const refresh = Effect.fn("TasteRecall.refresh")(function* (
  root: string,
  wakeWorker = true,
) {
  const state = active(root);
  if (!state) return;
  state.entries = yield* Store.entries(state.db);
  if (wakeWorker && state.wake) yield* state.wake;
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
    ? forTurn(
        state,
        threadId,
        runId,
        task.text,
        SelectionLogic.recentMessages(task.messages, task.id),
      )
    : null;
}
const select = Effect.fn("TasteRecall.select")(
  function* (
    state: Active,
    threadId: ThreadId,
    runId: RunId,
    text: string,
    recent: ReadonlyArray<string>,
  ) {
    const started = (yield* DateTime.now).epochMilliseconds;
    const deadlineMs = started + SelectionLogic.TURN_RECALL_BUDGET_MS;
    const pool = SelectionLogic.prepareCandidates(state.entries, text);
    if (!pool.candidates.length) return null;
    const model = state.settings.judgeModel;
    let validJudgments = 0;
    let judged: ReturnType<typeof SelectionLogic.selectJudged> | undefined;
    let timedOut = false;
    if (model) {
      const stateText = SelectionLogic.legacyState(text, recent);
      const questions = SelectionLogic.questionsFor(pool);
      const ask = (order: "forward" | "reverse") =>
        Judge.judge(
          state.settings,
          stateText,
          Object.fromEntries(order === "forward" ? questions : [...questions].reverse()),
          false,
          deadlineMs,
          order,
        ).pipe(Effect.provideService(SecretResolverTag, state.resolver));
      const results = yield* Effect.all(
        state.settings.tasteJudgeDualOrder ? [ask("forward"), ask("reverse")] : [ask("forward")],
        { concurrency: 2 },
      );
      const good = results.flatMap((r) => ("scores" in r ? [r.scores] : []));
      validJudgments = good.length;
      timedOut = results.every((r) => "error" in r && r.error === "timeout");
      judged = SelectionLogic.selectJudged(
        pool,
        good,
        SelectionLogic.itemThreshold(model.protocol),
      );
    }
    const latencyMs = (yield* DateTime.now).epochMilliseconds - started;
    const { matched, selected } = judged ?? SelectionLogic.selectKeywords(pool, latencyMs);
    const entries = selected.flatMap((id) => state.entries.find((e) => e.id === id) ?? []);
    const note = SelectionLogic.legacyNote(entries);
    const status =
      timedOut || (!model && latencyMs >= SelectionLogic.TURN_RECALL_BUDGET_MS)
        ? "timeout"
        : model && !validJudgments
          ? "failed"
          : entries.length
            ? "selected"
            : "empty";
    const meta = {
      strategy: model ? ("judge" as const) : ("keyword" as const),
      status,
      validJudgments,
      keywordHits: pool.wordMatches.length,
      selectedCount: entries.length,
      noteChars: note.length,
    } as const;
    yield* Effect.annotateCurrentSpan(meta);
    return {
      note,
      ...delivery(
        state.db,
        state.stop,
        threadId,
        runId,
        matched,
        entries.map((e) => e.id),
        latencyMs,
        {
          ...meta,
          entryVersions: Object.fromEntries(entries.map((e) => [e.id, e.version])),
        },
      ),
    } satisfies Selection;
  },
  Effect.onInterrupt(() => Effect.annotateCurrentSpan("status", "cancelled")),
);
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
