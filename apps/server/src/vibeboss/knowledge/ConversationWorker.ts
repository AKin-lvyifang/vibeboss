import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import {
  isModelSelectionProviderEnabled,
  resolveMemoryModelSelection,
} from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import * as ServerConfig from "../../config.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as TextGeneration from "../../textGeneration/TextGeneration.ts";
import { configRevision, KNOWLEDGE_MODEL_TIMEOUT } from "../Knowledge.ts";
import { watchSelection } from "../KnowledgeSelection.ts";
import { memoryModelAsk } from "../ProjectMemoryTidyWorker.ts";
import { type Job, poll, ready } from "./ConversationSchedule.ts";
import { isRunning, organizeNow } from "./Conversations.ts";
import type { Ask } from "./DocumentChunks.ts";

// Keep unavailable grants asleep until a setting, folder or new seed changes.
// A denied conversation never takes a retry slot or holds up an authorized one.
export const makeRound = Effect.fn("KnowledgeWorker.makeRound")(function* (
  ask: Ask,
  available: Effect.Effect<boolean> = Effect.succeed(true),
) {
  const suspended = new Map<string, number>();
  let version = configRevision;
  let selections = 0;
  yield* watchSelection(() =>
    Effect.sync(() => {
      selections++;
      suspended.clear();
    }),
  );
  return Effect.fn("KnowledgeWorker.process")(function* (jobs: readonly Job[]) {
    for (const job of jobs) {
      if (isRunning()) return;
      if (configRevision !== version) {
        version = configRevision;
        suspended.clear();
      }
      const key = job.library + "\0" + job.thread_id;
      if (suspended.get(key) === job.newest_seq) continue;
      const before = selections;
      yield* Effect.gen(function* () {
        if (!(yield* ready(job)) || !(yield* available)) return;
        const result = yield* organizeNow({ threadId: job.thread_id }, ask, job);
        if (
          (result.status === "disabled" || result.status === "empty") &&
          // A deferred sentence can expire while the model is working.
          // Discard the stale answer but do not park still-authorized new input.
          result.pendingCount === 0 &&
          before === selections &&
          version === configRevision &&
          (yield* ready(job))
        )
          suspended.set(key, job.newest_seq);
      }).pipe(Effect.catchCause(() => Effect.logWarning("Knowledge conversation check deferred")));
    }
  });
});

// The timer and each running batch belong to the server scope. Shutdown
// interrupts model waits. Do not fork another pass while a previous one runs.
export const startWith = Effect.fn("KnowledgeWorker.startWith")(function* (
  ask: Ask | null,
  available?: Effect.Effect<boolean>,
) {
  const round = ask ? yield* makeRound(ask, available) : null;
  let busy = false;
  const tick = Effect.gen(function* () {
    const jobs = yield* poll();
    if (!round || busy || isRunning() || !jobs.length) return;
    busy = true;
    yield* round(jobs).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          busy = false;
        }),
      ),
      Effect.forkScoped,
    );
  }).pipe(Effect.catchCause(() => Effect.logWarning("Knowledge schedule check deferred")));
  yield* forkParked(tick.pipe(Effect.repeat(Schedule.spaced("1 minute"))));
});

export const start = Effect.fn("KnowledgeWorker.start")(function* () {
  const generation = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  if (Option.isNone(generation)) return yield* startWith(null);
  const settings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const config = yield* ServerConfig.ServerConfig;
  const ask = memoryModelAsk({
    textGeneration: generation.value,
    settings,
    providers,
    cwd: config.stateDir,
    responseTimeout: KNOWLEDGE_MODEL_TIMEOUT,
  });
  const available = Effect.gen(function* () {
    const state = yield* settings.getSettings;
    const all = yield* providers.getProviders;
    const selection = resolveMemoryModelSelection(state, all);
    if (!isModelSelectionProviderEnabled(state, selection)) return false;
    if (textGeneratorForSelection(state, selection.instanceId)) return true;
    const target = all.find((p) => p.instanceId === selection.instanceId);
    return (
      !!target &&
      target.enabled &&
      isProviderAvailable(target) &&
      isProviderTextGenerationCapable(target)
    );
  }).pipe(Effect.orElseSucceed(() => false));
  yield* startWith(ask, available);
});
