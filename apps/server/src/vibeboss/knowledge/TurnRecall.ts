import type { OrchestrationV2Run } from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { judge } from "../JudgeModel.ts";
import { configRevision } from "../Knowledge.ts";
import { watchSelection } from "../KnowledgeSelection.ts";
import { readTurnContext, type TurnContext } from "../TasteContext.ts";
import { sensitive } from "../TastePicks.ts";
import { sameJudge } from "../TasteRecall.ts";
import { TURN_RECALL_BUDGET_MS } from "../TasteSelection.ts";
import * as TurnMemory from "../TurnMemory.ts";
import { access } from "./Seeds.ts";
import { prepare } from "./TurnDelivery.ts";
import { candidates, type Group } from "./TurnPoints.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
function task(text: string, context: TurnContext) {
  const { currentEvent, delegatedTasks, previousUser, previousAssistant } = context;
  const returned = currentEvent === "return" || currentEvent === "failed_return";
  const delegated = delegatedTasks.flatMap((t) => [t.prompt, t.result ?? ""]);
  const query = returned ? delegated.join("\n") : text;
  const unsafe = [...delegated, ...(returned ? [] : [text, previousUser, previousAssistant])].some(
    (s) => s && sensitive(s),
  );
  return {
    query,
    previous: returned ? "" : (previousUser ?? ""),
    state: unsafe
      ? null
      : encode(
          returned
            ? { currentEvent, delegatedTasks }
            : {
                currentEvent,
                delegatedTasks,
                previousUser,
                previousAssistant,
                currentMessage: text,
              },
        ),
  };
}

function question(g: Group) {
  const main = g.points[0]!;
  return `本轮要用「${main.title}」（${g.name}）这条业务知识吗？分类 ${main.path.split("/")[0]}，适用范围 ${main.scope}。只提到名字、明确排除或范围不符时选否。`;
}

type Resources = FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig;
export const make = Effect.gen(function* () {
  const env = yield* Effect.context<Resources>();
  const db = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const resolver = Option.getOrUndefined(
    yield* Effect.serviceOption(SecretResolver.SecretResolver),
  );
  const settings = yield* ServerSettings.ServerSettingsService;

  return Effect.fn("KnowledgeTurn.begin")(function* (
    input: TurnMemory.Input,
    onClose: (cancel: Effect.Effect<void>) => void,
  ) {
    if (!db || TurnMemory.skip(input)) return null;
    const { store, projection, run, message, boundary } = input;
    const scope = { threadId: run.threadId, projectId: projection.thread.projectId };
    const started = (yield* DateTime.now).epochMilliseconds;
    const revision = configRevision;
    const revoked = yield* Deferred.make<void>();
    const cancel = Deferred.succeed(revoked, undefined).pipe(Effect.asVoid);
    const current = () => configRevision === revision && !Deferred.isDoneUnsafe(revoked);
    onClose(cancel);
    yield* watchSelection((test) => (test(scope) ? cancel : Effect.void));
    const grant = yield* access(scope).pipe(Effect.provide(env));
    if (!grant || !current()) return null;
    const deadline = started + TURN_RECALL_BUDGET_MS;
    const stopped = Deferred.await(revoked).pipe(Effect.as(null));
    const pool = (q: ReturnType<typeof task>, withJudge: boolean) =>
      candidates(grant, q.query, q.previous, withJudge).pipe(
        Effect.provideService(SqlClient.SqlClient, db),
        Effect.provide(env),
      );
    const getSettings = settings.getSettings.pipe(Effect.orElseSucceed(() => null));

    // Start at most one independent request. Do not retain a destination or
    // consider anything delivered while the native session is still opening.
    const early = yield* Effect.gen(function* () {
      const state = yield* getSettings;
      if (!resolver || !state?.judgeModel) return null;
      const cursor = yield* input.sink.latestSequence({ threadId: run.threadId });
      if (!(yield* input.starting) || !current()) return null;
      return yield* Effect.gen(function* () {
        const q = task(
          message.text,
          yield* readTurnContext(store, projection, run, message, null, new Set(), boundary),
        );
        if (!q.state) return null;
        const groups = yield* pool(q, true);
        const questions = Object.fromEntries(groups.map((g) => [g.id, question(g)]));
        if (!groups.length || Object.values(questions).some(sensitive) || !current()) return null;
        const result = yield* judge(state, q.state, questions, false, deadline).pipe(
          Effect.provideService(SecretResolver.SecretResolver, resolver),
        );
        if ("error" in result) return null;
        return {
          state,
          query: q.state,
          scores: result.scores,
          questions,
        };
      }).pipe(
        Effect.raceFirst(TurnMemory.stopped(input, cursor, true).pipe(Effect.tap(() => cancel))),
      );
    }).pipe(
      Effect.raceFirst(stopped),
      Effect.orElseSucceed(() => null),
      Effect.forkScoped({ startImmediately: true }),
    );

    const interrupted = (sequence: number) =>
      TurnMemory.stopped(input, sequence, false).pipe(Effect.andThen(Effect.interrupt));
    // Finish the potentially slow request before the last run status read.
    // The following file and scope checks must use the state after that read.
    const ready = (sequence: number) =>
      Fiber.await(early).pipe(Effect.raceFirst(interrupted(sequence)));

    // Called after the parallel taste decision, and again on native recovery.
    // Recheck the final task, the scope, the Markdown and the underlying sources.
    const select = Effect.fn("KnowledgeTurn.select")(function* (
      running: OrchestrationV2Run,
      target: TurnMemory.ContextArgs[4],
      nativeInputs: TurnMemory.ContextArgs[5],
      sequence: number,
    ) {
      return yield* Effect.gen(function* () {
        if (!current()) return null;
        const result = yield* Fiber.join(early);
        if (!current()) return null;
        const context = yield* readTurnContext(
          store,
          projection,
          running,
          message,
          target,
          nativeInputs,
          boundary,
        );
        const q = task(message.text, context);
        const state = yield* getSettings;
        const fresh = yield* access(scope).pipe(Effect.provide(env));
        if (
          !current() ||
          fresh?.library.key !== grant.library.key ||
          fresh.categories.length !== grant.categories.length ||
          !fresh.categories.every((c) => grant.categories.includes(c))
        )
          return null;
        const judged =
          result && state && sameJudge(result.state, state) && result.query === q.state
            ? result
            : null;
        const valid = yield* pool(q, !!judged);
        const selected = judged
          ? valid
              .filter(
                (g) =>
                  // The judge saw the question, never the body. Keep its verdict
                  // only for that same question and use the freshly verified text.
                  judged.questions[g.id] === question(g) && (judged.scores[g.id] ?? 0) >= 0.5,
              )
              .sort((a, b) => judged.scores[b.id]! - judged.scores[a.id]!)
          : valid.filter((g) => g.matched);
        return yield* prepare(
          db,
          grant.library.key,
          input,
          context,
          selected,
          judged ? "judge" : state?.judgeModel ? "fallback" : "name",
          started,
          current,
        );
      }).pipe(
        Effect.raceFirst(stopped),
        Effect.raceFirst(interrupted(sequence)),
        Effect.orElseSucceed(() => null),
      );
    });
    return { current, ready, select };
  });
});
