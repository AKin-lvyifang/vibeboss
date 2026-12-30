import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import { serialized } from "./RulesVersions.ts";
import { syncRuleFiles } from "./VibeBoss.ts";

export const start = Effect.fn("RuleFileStartup.start")(function* () {
  const registry = yield* Providers.ProviderRegistry;
  const settings = yield* Settings.ServerSettingsService;
  const reconcile = serialized(
    registry.getProviders.pipe(Effect.flatMap((providers) => syncRuleFiles(providers, true))),
  ).pipe(
    Effect.tap(({ pendingFiles }) =>
      pendingFiles.length
        ? Effect.logWarning("Rule files pending", { count: pendingFiles.length })
        : Effect.void,
    ),
    Effect.catchCause((cause) => Effect.logWarning("Rule file initialization failed", cause)),
  );
  const roster = registry.streamChanges.pipe(
    Stream.map((providers) =>
      providers
        .map((p) => [p.instanceId, p.driver, p.enabled, p.displayName].join("\0"))
        .join("\n"),
    ),
    Stream.changes,
  );
  const changes = (yield* settings.subscribeChanges).pipe(
    Stream.map((s) => s.providerInstances),
    Stream.changes,
  );
  yield* Effect.forkScoped(Stream.merge(roster, changes).pipe(Stream.runForEach(() => reconcile)), {
    startImmediately: true,
  });
  yield* reconcile;
});
