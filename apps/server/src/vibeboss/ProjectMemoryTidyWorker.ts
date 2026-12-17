// VibeBoss: runs the automatic project memory tidy. Every half hour it tidies the projects that are
// due, with the memory model. Without text generation it does nothing.
import { VibeBossError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Duration from "effect/Duration";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { resolveMemoryModelSelection } from "@t3tools/shared/serverSettings";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ProjectMemoryTidy from "./ProjectMemoryTidy.ts";
import { reviewModelSelection } from "./VibeBoss.ts";

/** Asks the memory model; shared by project memory, taste memory and the rules workflow chart. */
export function memoryModelAsk(services: {
  readonly textGeneration: Pick<
    TextGeneration.TextGeneration["Service"],
    "generateTranscriptionPostProcessing"
  >;
  readonly settings: Pick<ServerSettings.ServerSettingsService["Service"], "getSettings">;
  readonly providers: Pick<ProviderRegistry.ProviderRegistry["Service"], "getProviders">;
  readonly cwd: string;
  readonly responseTimeout?: `${number} ${Duration.Unit}`;
}): ProjectMemoryTidy.Ask {
  return (prompt) =>
    Effect.all([services.settings.getSettings, services.providers.getProviders]).pipe(
      Effect.flatMap(([settings, providers]) => {
        const selection = resolveMemoryModelSelection(settings, providers);
        return services.textGeneration.generateTranscriptionPostProcessing({
          cwd: services.cwd,
          ...(services.responseTimeout ? { responseTimeout: services.responseTimeout } : {}),
          // Agents that answer in plain text decode the same wrapper, so every model is told.
          prompt:
            prompt +
            '\n\nReply with only a JSON object {"transcription": "..."} whose string holds your whole answer.',
          // A chosen memory model keeps its own options; the text generation model runs at low effort.
          modelSelection:
            selection === settings.memoryModelSelection
              ? selection
              : reviewModelSelection(undefined, providers, selection),
        });
      }),
      Effect.map((result) => result.transcription),
      Effect.timeout("10 minutes"),
      Effect.mapError((cause) => new VibeBossError({ detail: "记忆模型没有回答", cause })),
    );
}

export const start = Effect.fn("VibeBossMemoryTidyWorker.start")(function* () {
  const textGeneration = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  if (Option.isNone(textGeneration)) return;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const ask = memoryModelAsk({
    textGeneration: textGeneration.value,
    settings: yield* ServerSettings.ServerSettingsService,
    providers: yield* ProviderRegistry.ProviderRegistry,
    cwd: config.stateDir,
  });
  const round = Effect.gen(function* () {
    for (const root of yield* ProjectMemoryTidy.dueRoots()) {
      yield* ProjectMemoryTidy.tidy(root, ask, "自动整理").pipe(
        Effect.catch((cause) => Effect.logWarning("project memory tidy skipped", { root, cause })),
      );
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("project memory tidy round failed", { cause })),
    Effect.provideService(ServerConfig.ServerConfig, config),
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
  );
  yield* forkParked(
    round.pipe(Effect.delay("5 minutes"), Effect.repeat(Schedule.spaced("30 minutes"))),
  );
});
