// VibeBoss: starts the daily Today extraction and the workday insight once their times have passed.
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import type * as ServerConfig from "../../config.ts";
import type * as ServerSettings from "../../serverSettings.ts";
import { forkParked } from "../../serverActivation.ts";
import * as Today from "./Today.ts";
import * as TodayInsight from "./TodayInsight.ts";

export const start = Effect.fn("VibeBossTodayWorker.start")(function* () {
  const context = yield* Effect.context<
    | ServerConfig.ServerConfig
    | ServerSettings.ServerSettingsService
    | FileSystem.FileSystem
    | Path.Path
  >();
  const round = Effect.gen(function* () {
    if (yield* Today.extractDue()) yield* Today.startExtract();
    if (yield* TodayInsight.generateDue()) yield* TodayInsight.startGenerate();
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("today daily round failed", { cause })),
    Effect.provideContext(context),
  );
  yield* forkParked(
    round.pipe(Effect.delay("2 minutes"), Effect.repeat(Schedule.spaced("10 minutes"))),
  );
});
