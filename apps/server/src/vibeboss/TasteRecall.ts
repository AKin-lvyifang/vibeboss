import * as DateTime from "effect/DateTime";
import type { RunId, ServerSettings, TasteEntry, ThreadId } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import type * as SqlClient from "effect/sql/SqlClient";
import * as SelectionLogic from "./TasteSelection.ts";
import { SecretResolver as SecretResolverTag } from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Schema from "effect/Schema";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import type { TurnContext } from "./TasteContext.ts";
import * as TurnMemory from "./TurnMemory.ts";
import { preparedQuestions } from "./TasteQuestions.ts";
import * as Design from "./TasteDesign.ts";
import { neighbors } from "./TasteLinks.ts";
import {
  averageScores,
  packWithRelations,
  qualifiesDesign,
  sensitive,
  unionPicks,
} from "./TastePicks.ts";
import { delivery, presentEntries } from "./TasteDelivery.ts";
import * as Judge from "./JudgeModel.ts";
import * as Store from "./TasteStore.ts";

export { rank, SCENE_THRESHOLD } from "./TasteSelection.ts";
type Db = SqlClient.SqlClient;
type Resolver = SecretResolver.SecretResolver["Service"];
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
export function enabled(root: string) {
  const state = active(root);
  return !!state && !Deferred.isDoneUnsafe(state.stop) && state.entries.some(Store.isActive);
}

type SelectionOptions = {
  early?: EarlyScores | null;
  // The caller knows the remaining characters even if reading history fails.
  remainingChars?: number | undefined;
};

export function prepareTurn(
  root: string,
  threadId: ThreadId,
  runId: RunId,
  input: () => {
    text: string;
    delegatedReturn?: boolean;
    context?: Effect.Effect<TurnContext, ProjectionStoreV2Error>;
  } | null,
  options: SelectionOptions = {},
) {
  const state = active(root);
  if (!state || !enabled(root)) return null;
  const task = input();
  if (!task || (!task.text.trim() && !task.delegatedReturn)) return null;
  // Never fall back to the internal completion notification when the projection is unavailable.
  return forTurn(
    state,
    threadId,
    runId,
    task.delegatedReturn ? "" : task.text,
    task.context,
    options,
  );
}

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const emptyContext: TurnContext = {
  previousUser: null,
  previousAssistant: null,
  delegatedTasks: [],
  currentEvent: "user",
};
type Questions = readonly (readonly [string, string])[];
type Scores = Readonly<Record<string, number>>;

const judgePair = Effect.fn("TasteRecall.pair")(function* (
  state: Active,
  input: string | null,
  questions: Questions,
  deadline: number,
) {
  if (!questions.length) return { outcomes: ["missing"], scores: null };
  if (input === null || questions.some(([, q]) => sensitive(q)))
    return { outcomes: ["sensitive"], scores: null };
  const ask = (order: "forward" | "reverse") =>
    Judge.judge(
      state.settings,
      input,
      Object.fromEntries(order === "forward" ? questions : [...questions].reverse()),
      false,
      deadline,
      order,
    ).pipe(Effect.provideService(SecretResolverTag, state.resolver));
  const [a, b] = yield* Effect.all([ask("forward"), ask("reverse")], { concurrency: 2 });
  const outcomes = [a, b].map((r) => ("error" in r ? r.error : "success"));
  const scores: Scores | null =
    "scores" in a && "scores" in b ? averageScores(a.scores, b.scores) : null;
  return { outcomes, scores };
});

// An unrelated settings save must not cause another four requests.
export function sameJudge(a: ServerSettings, b: ServerSettings) {
  if (a === b) return true;
  const model = a.judgeModel;
  return (
    Equal.equals(model, b.judgeModel) &&
    (!model ||
      model.protocol === "systemone" ||
      Equal.equals(a.textGenerators[model.generatorId], b.textGenerators[model.generatorId]))
  );
}

function candidates(state: Active, text: string, context: TurnContext) {
  const { delegatedTasks, currentEvent } = context;
  const entries = state.entries.filter(Store.isActive);
  if (!entries.length) return null;
  const returned = currentEvent === "return" || currentEvent === "failed_return";
  const query = returned
    ? delegatedTasks
        .flatMap((t) => [t.prompt, t.result])
        .filter(Boolean)
        .join("\n")
    : text;
  if (!query.trim()) return null;
  const model = state.settings.judgeModel;
  // Keep the frozen V0+ candidate order. Only keyword fallback ranks the entire query.
  // Both judge arms always receive the full current message below.
  const pool = SelectionLogic.prepareCandidates(entries, query, !model);
  return { entries, returned, pool, model };
}

// Build the exact same request twice. The late read uses the final startedAt,
// which can include a completed delegation that wasn't visible during startup.
const requestFor = Effect.fn("TasteRecall.requestFor")(function* (
  state: Active,
  text: string,
  context: TurnContext,
  task: NonNullable<ReturnType<typeof candidates>>,
) {
  const { previousUser, previousAssistant, delegatedTasks, currentEvent } = context;
  const { entries, pool, returned } = task;
  // Inspect raw strings before JSON escaping can disguise quoted key/value pairs.
  const blocked = [
    ...(returned ? [] : [text, previousUser, previousAssistant]),
    ...delegatedTasks.flatMap((t) => [t.prompt, t.result]),
  ].some((value) => value && sensitive(value));
  const input = blocked
    ? null
    : encode(
        returned
          ? { currentEvent, delegatedTasks }
          : {
              previousUser,
              previousAssistant,
              delegatedTasks,
              currentEvent,
              currentMessage: text,
            },
      );
  const questions = yield* preparedQuestions(state.db, entries).pipe(
    Effect.orElseSucceed(() => []),
  );
  const originalQuestions = SelectionLogic.questionsFor(pool);
  const key = encode([input, originalQuestions, questions, entries.map((e) => [e.id, e.version])]);
  return { input, originalQuestions, questions, key };
});

const askBoth = Effect.fn("TasteRecall.askBoth")(function* (
  state: Active,
  request: Effect.Success<ReturnType<typeof requestFor>>,
  deadline: number,
) {
  const { input, originalQuestions, questions, key } = request;
  const settings = state.settings;
  const [a, b] = yield* Effect.all(
    [
      judgePair(state, input, originalQuestions, deadline),
      judgePair(state, input, questions, deadline),
    ],
    { concurrency: 2 },
  );
  return { a, b, state, settings, key };
});
export type EarlyScores = Effect.Success<ReturnType<typeof askBoth>> & { elapsedMs: number };

export const prefetch = Effect.fn("TasteRecall.prefetch")(function* (
  state: Active,
  text: string,
  readContext: Effect.Effect<TurnContext, ProjectionStoreV2Error>,
) {
  const started = (yield* DateTime.now).epochMilliseconds;
  const context = yield* readContext;
  const task = candidates(state, text, context);
  if (!task?.model) return null;
  const request = yield* requestFor(state, text, context, task);
  if (Deferred.isDoneUnsafe(state.stop)) return null;
  const result = yield* askBoth(state, request, started + SelectionLogic.TURN_RECALL_BUDGET_MS);
  return { ...result, elapsedMs: (yield* DateTime.now).epochMilliseconds - started };
});

const select = Effect.fn("TasteRecall.select")(
  function* (
    state: Active,
    threadId: ThreadId,
    runId: RunId,
    text: string,
    readContext: Effect.Effect<TurnContext, ProjectionStoreV2Error>,
    { early, remainingChars }: SelectionOptions,
  ) {
    const started = (yield* DateTime.now).epochMilliseconds;
    const deadline = started + SelectionLogic.TURN_RECALL_BUDGET_MS;
    const context = yield* readContext.pipe(Effect.orElseSucceed(() => emptyContext));
    const task = candidates(state, text, context);
    if (!task) return null;
    const { entries, returned, pool, model } = task;
    const outcomes: Record<string, readonly string[]> = {};
    let picks: { entry: TasteEntry; sources: string[] }[];
    let toolCandidates: TasteEntry[] = [];
    let assigned = false;
    let ui = 0;
    let original: Scores = {};
    let prepared: Scores = {};
    const settings = state.settings;
    let prefetchedMs = 0;
    let validJudgments = 0;
    let timedOut = false;
    if (model) {
      const request = yield* requestFor(state, text, context, task);
      const { questions } = request;
      const reuse =
        early &&
        early.state === state &&
        sameJudge(early.settings, state.settings) &&
        early.key === request.key;
      const { a, b } = reuse ? early : yield* askBoth(state, request, deadline);
      if (reuse) prefetchedMs = early.elapsedMs;
      yield* Effect.annotateCurrentSpan("tasteRecall.reused", Boolean(reuse));
      outcomes.original = a.outcomes;
      outcomes.prepared = b.outcomes;
      validJudgments = (a.scores ? 2 : 0) + (b.scores ? 2 : 0);
      timedOut = !validJudgments && [...a.outcomes, ...b.outcomes].includes("timeout");
      original = a.scores ?? {};
      prepared = b.scores ?? {};
      // Only a versioned general UI rule gets "conflict:". Relationship checks use their own key.
      // No category threshold is applied to direct hits.
      const checked = new Set(questions.map(([id]) => id));
      const veto = (entry: TasteEntry) => {
        const id = "conflict:" + entry.id;
        return (
          (prepared[id] ?? prepared["relatedConflict:" + entry.id] ?? 0) >= 0.5 ||
          (!returned && checked.has(id) && Design.mentions(text, entry))
        );
      };
      picks = unionPicks(entries, original, prepared).filter(({ entry }) => !veto(entry));
      ui = a.scores?.["scene:ui"] ?? 0;
      if (qualifiesDesign(ui) && context.target && b.scores) {
        const direct = new Set(picks.map(({ entry }) => entry.id));
        const extra = entries
          .filter(
            (entry) =>
              entry.scene === "ui" &&
              !entry.exception?.trim() &&
              !direct.has(entry.id) &&
              Object.hasOwn(prepared, "conflict:" + entry.id) &&
              !veto(entry),
          )
          .sort((left, right) => left.id.localeCompare(right.id));
        toolCandidates = extra;
        assigned =
          !!extra.length && (yield* Design.assigned(state.db, threadId, context.designAssignment));
      }
    } else {
      timedOut = (yield* DateTime.now).epochMilliseconds >= deadline;
      picks = timedOut
        ? []
        : pool.wordMatches
            .slice(0, 5)
            // A user naming a forbidden preference can itself create a keyword hit.
            .filter((entry) => returned || !Design.rejectsWanted(text, entry))
            .map((entry) => ({ entry, sources: ["keyword"] }));
    }
    // Also check active rules already in this receiving context, including a
    // prior direct hit that wasn't selected again this turn.
    const allVersions = Object.fromEntries(entries.map((e) => [e.id, e.version]));
    const { present, retired, retiredIds } =
      picks.length || toolCandidates.length
        ? yield* presentEntries(state.db, threadId, context, allVersions)
        : {
            present: new Set<string>(),
            retired: new Map<string, string[]>(),
            retiredIds: new Set<string>(),
          };
    const readEdges = neighbors(
      state.db,
      picks.map((p) => p.entry.id),
      entries,
    );
    // Relation recall is opt-in. The conflict scores also protect direct hits,
    // so only gate expansion, never the questions or the design signal.
    const noLinks = new Map<string, TasteEntry[]>();
    const edges = state.settings.tasteRelationRecallEnabled ? yield* readEdges : noLinks;
    const specific = [...picks.map((p) => p.entry), ...entries.filter((e) => present.has(e.id))];
    const score = (entry: TasteEntry) =>
      Math.max(original["entry:" + entry.id] ?? 0, prepared["entry:" + entry.id] ?? 0);
    const designCandidates = (earlier: readonly TasteEntry[]) =>
      Design.supplements(
        toolCandidates.map((entry) => ({ entry })),
        earlier,
        score,
      ).map((p) => p.entry);
    if (assigned) {
      for (const entry of designCandidates(specific)) {
        picks.push({ entry, sources: ["designMember"] });
        specific.push(entry);
      }
      toolCandidates = [];
    }
    // Exclude the provider's final status read from the selector's latency.
    const latencyMs = prefetchedMs + (yield* DateTime.now).epochMilliseconds - started;
    // Rebuild both the prompt and its receipt from the same links. Relations can
    // change without changing either entry's version while the run is checked.
    const build = Effect.fnUntraced(function* (links: Effect.Success<typeof readEdges>) {
      const {
        note,
        selected,
        overBudget,
        picks: matched,
      } = packWithRelations(
        picks,
        state.settings.tasteRelationRecallEnabled ? links : noLinks,
        present,
        retired,
        (entry) => {
          if (!returned && Design.mentions(text, entry)) return false;
          if (!model) return true;
          const conflict =
            prepared["relatedConflict:" + entry.id] ?? prepared["conflict:" + entry.id];
          return conflict !== undefined && conflict < 0.5;
        },
        TurnMemory.budget(remainingChars).taste,
        (peers) => Design.supplements(peers, specific, score),
      );
      // Only links can append to the direct and design picks during packing.
      const hasRelated = matched.length > picks.length;
      const current = () =>
        !Deferred.isDoneUnsafe(state.stop) &&
        (!hasRelated || state.settings.tasteRelationRecallEnabled) &&
        sameJudge(settings, state.settings) &&
        matched.every(({ entry }) =>
          state.entries.some(
            (e) => e.id === entry.id && e.version === entry.version && Store.isActive(e),
          ),
        );
      const entryVersions = Object.fromEntries(
        matched.map(({ entry }) => [entry.id, entry.version]),
      );
      const design = Design.forTools(
        state.stop,
        ui,
        // A later tool cannot retract a relationship already sent with the prompt.
        designCandidates([
          ...specific,
          ...matched.filter((p) => selected.includes(p.entry.id)).map((p) => p.entry),
        ]).filter((e) => !Object.hasOwn(entryVersions, e.id)),
        present,
        retiredIds,
      );
      if (!current()) return null;
      const status = timedOut
        ? "timeout"
        : model && !validJudgments
          ? "failed"
          : selected.length
            ? "selected"
            : "empty";
      const meta = {
        strategy: model ? ("judge" as const) : ("keyword" as const),
        status,
        validJudgments,
        keywordHits: pool.wordMatches.length,
        selectedCount: selected.length,
        noteChars: note.length,
      } as const;
      yield* Effect.annotateCurrentSpan(meta);
      return {
        note,
        current,
        ...delivery(
          state.db,
          state.stop,
          threadId,
          runId,
          matched.map((p) => p.entry.id),
          selected,
          latencyMs,
          {
            ...meta,
            entryVersions,
            target: context.target,
            present: [...present].filter((id) => Object.hasOwn(entryVersions, id)),
            ...(design ? { design } : {}),
            overBudget,
            outcomes,
            sources: Object.fromEntries(matched.map(({ entry, sources }) => [entry.id, sources])),
          },
        ),
      } satisfies TurnMemory.Selection;
    });
    const selection = yield* build(edges);
    if (!selection) return null;
    return {
      ...selection,
      recheck: edges.size
        ? readEdges.pipe(Effect.flatMap(build), Effect.withSpan("TasteRecall.recheck"))
        : null,
    };
  },
  Effect.onInterrupt(() => Effect.annotateCurrentSpan("status", "cancelled")),
);

export function forTurn(
  state: Active,
  threadId: ThreadId,
  runId: RunId,
  text: string,
  context: Effect.Effect<TurnContext, ProjectionStoreV2Error> = Effect.succeed(emptyContext),
  options: SelectionOptions = {},
) {
  return select(state, threadId, runId, text, context, options).pipe(
    Effect.raceFirst(Deferred.await(state.stop).pipe(Effect.as(null))),
    Effect.orElseSucceed(() => null),
  );
}
