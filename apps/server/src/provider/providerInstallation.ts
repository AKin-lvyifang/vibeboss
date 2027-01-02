import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  activateDeepSeekRepair,
  canLaunchDeepSeek,
  savedDeepSeekPath,
} from "./VibeBossDeepSeekInstallation.ts";
import { makeDeepSeekPaths } from "./VibeBossDeepSeekRuntime.ts";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ProviderSetupError,
  type ProviderInstallCancelInput,
  type ProviderInstallState,
  type ProviderSetupInput,
} from "@t3tools/contracts/providerSetup";
import type { ServerProviderUpdatedPayload } from "@t3tools/contracts/server";
import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts/settings";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  acpCliPresetConfig,
  acpCliPresetIds,
  isAcpCliPreset,
  matchAcpCliPreset,
  type AcpCliPresetId,
  type VendorCliInstallDriver,
} from "@t3tools/shared/vendorCliInstall";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import { findInstalledAgents, installedAgentId } from "../vibeboss/AgentDiscovery.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import { presetHostEnvironment } from "./Drivers/VibeBossAcpRegistryDriver.ts";
import { customBinaryPaths } from "./managedRelease.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import { deriveProviderInstanceConfigMap } from "./ProviderInstanceRegistryHydration.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import * as VendorCliInstallation from "./VendorCliInstallation.ts";

const ACP = ProviderDriverKind.make("acpRegistry");
const decodeAcpSettings = Schema.decodeSync(AcpRegistrySettings);
const ANTIGRAVITY = ProviderDriverKind.make("antigravity");
const CODEX = ProviderDriverKind.make("codex");
const CLAUDE = ProviderDriverKind.make("claudeAgent");
const decodeCodexSettings = Schema.decodeUnknownEffect(CodexSettings);
const decodeAntigravitySettings = Schema.decodeUnknownEffect(AntigravitySettings);
const decodeClaudeSettings = Schema.decodeUnknownEffect(ClaudeSettings);
const isTerminal = (state: ProviderInstallState) =>
  state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled";

export class ProviderInstallation extends Context.Service<
  ProviderInstallation,
  {
    readonly bindOnboardingAgents: Effect.Effect<void>;
    readonly detectAcpPresets: (
      group?: "deepseek" | "others",
    ) => Effect.Effect<ServerProviderUpdatedPayload>;
    readonly start: (
      input: ProviderSetupInput,
    ) => Effect.Effect<ProviderInstallState, ProviderSetupError>;
    readonly cancel: (
      input: ProviderInstallCancelInput,
    ) => Effect.Effect<ProviderInstallState, ProviderSetupError>;
    readonly subscribe: (
      input: ProviderSetupInput,
      includeLogs?: boolean,
    ) => Stream.Stream<ProviderInstallState, ProviderSetupError>;
    readonly remove: (
      input: ProviderSetupInput,
    ) => Effect.Effect<ProviderInstallState, ProviderSetupError>;
  }
>()("t3/provider/providerInstallation") {}

type InstallationError =
  | AntigravityInstallation.AntigravityInstallationError
  | CodexInstallation.CodexInstallationError
  | VendorCliInstallation.VendorCliInstallationError;

/** One instance's installer: VibeBoss's managed download, or the vendor's own script. */
interface InstallRoute {
  readonly start: Effect.Effect<ProviderInstallState, InstallationError>;
  readonly cancel: (operationId: string) => Effect.Effect<ProviderInstallState, InstallationError>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly checkForUpdate: Effect.Effect<void>;
  readonly remove:
    | ((
        protectedPaths: ReadonlyArray<string>,
      ) => Effect.Effect<ProviderInstallState, InstallationError>)
    | undefined;
}

const make = Effect.fn("makeProviderInstallation")(function* () {
  const antigravityInstallation = yield* AntigravityInstallation.AntigravityInstallation;
  const codexInstallation = yield* CodexInstallation.CodexInstallation;
  const vendorInstallation = yield* VendorCliInstallation.VendorCliInstallation;
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scope = yield* Effect.scope;
  const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const deepSeekPaths = yield* makeDeepSeekPaths;
  const deepSeekPreset = decodeAcpSettings(acpCliPresetConfig("deepseek", platform));
  const { awaitShellPath } = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
  const findAgents = Effect.fn("ProviderInstallation.findAgents")(
    function* (readOnly: boolean, group?: "deepseek" | "others") {
      yield* awaitShellPath;
      const env = yield* presetHostEnvironment();
      const history = readOnly ? {} : (yield* settings.getSettings).vibebossAgentDiscovery;
      return yield* findInstalledAgents(
        env,
        history,
        (environment) =>
          canLaunchDeepSeek(catalog, deepSeekPreset, home, environment).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          ),
        readOnly,
        group,
      );
    },
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
  );
  const bindOnboardingAgents = Effect.forEach(
    ["others", "deepseek"] as const,
    (group) =>
      findAgents(false, group).pipe(
        Effect.flatMap(settings.addInstalledAgents),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not discover installed agents", cause),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  );
  const detectAcpPresets = Effect.fn("ProviderInstallation.detectAcpPresets")(function* (
    group?: "deepseek" | "others",
  ) {
    const found = yield* findAgents(true, group).pipe(Effect.orElseSucceed(() => []));
    const instances = yield* settings.getSettings.pipe(
      Effect.map((current) => Object.values(current.providerInstances)),
      Effect.orElseSucceed(() => []),
    );
    const added = new Set(instances.map(installedAgentId));
    const ids = [...acpCliPresetIds, "doubao", "claudeAgent", "codex", "antigravity"] as const;
    return {
      providers: [],
      installedAgents: found.map(({ id, instance }) => ({
        id,
        name: instance.displayName,
        driver: instance.driver,
        config: instance.config,
        added: added.has(id),
      })),
      acpPresets: ids
        .filter((id) => !group || (id === "deepseek") === (group === "deepseek"))
        .map((id) => ({ id, installed: found.some((item) => item.id === id) })),
    };
  });

  const readEntries = Effect.fn("ProviderInstallation.readEntries")(function* (
    instanceId: ProviderInstanceId,
    operation: string,
  ) {
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new ProviderSetupError({
            instanceId,
            operation,
            detail: "Could not read provider installation settings.",
            cause,
          }),
      ),
    );
    return deriveProviderInstanceConfigMap(current);
  });

  const managedRoute = <E extends InstallationError>(installation: {
    readonly start: Effect.Effect<ProviderInstallState, E>;
    readonly cancel: (operationId: string) => Effect.Effect<ProviderInstallState, E>;
    readonly changes: Stream.Stream<ProviderInstallState>;
    readonly checkForUpdate: Effect.Effect<void>;
    readonly state: Effect.Effect<ProviderInstallState>;
    readonly remove: (protectedPaths?: ReadonlyArray<string>) => Effect.Effect<void, E>;
  }): InstallRoute => ({
    start: installation.start,
    cancel: installation.cancel,
    changes: installation.changes,
    checkForUpdate: installation.checkForUpdate,
    remove: (protectedPaths) =>
      installation.remove(protectedPaths).pipe(Effect.andThen(installation.state)),
  });

  const vendorRoute = (
    driver: VendorCliInstallDriver,
    env: NodeJS.ProcessEnv,
    resolveVersionCommand?: VendorCliInstallation.VendorCliInstallInput["resolveVersionCommand"],
    deepSeekRepair?: VendorCliInstallation.VendorCliInstallInput["deepSeekRepair"],
  ): InstallRoute => ({
    start: vendorInstallation.start({ driver, env, resolveVersionCommand, deepSeekRepair }),
    cancel: (operationId) => vendorInstallation.cancel(driver, operationId),
    changes: vendorInstallation.changes(driver),
    checkForUpdate: Effect.void,
    remove: undefined,
  });

  // On Linux Google's script puts `agy` on PATH. If it fails, switch to the managed
  // runtime within the same operation.
  // A managed runtime that is already there keeps its own updates and reinstalls, and a compatible
  // `agy` already on PATH means the user asked for the managed runtime (the script would stop there).
  const antigravityRoute = (env: NodeJS.ProcessEnv): InstallRoute => {
    const managed = managedRoute(antigravityInstallation);
    // The vendor script times out on slow links and restarts the whole download without progress.
    if (platform === "win32" || platform === "darwin") return managed;
    const compatiblePath = antigravityInstallation.resolveCompatiblePath(env);
    const vendorStart = vendorInstallation.start({
      driver: "antigravity",
      env,
      verify: compatiblePath.pipe(
        Effect.mapError(
          (cause) =>
            new VendorCliInstallation.VendorCliInstallationError({
              driver: "antigravity",
              operation: "verify",
              detail: cause.detail,
              cause,
            }),
        ),
        Effect.filterOrFail(
          (executable) => executable !== null,
          () =>
            new VendorCliInstallation.VendorCliInstallationError({
              driver: "antigravity",
              operation: "verify",
              detail: "No compatible Antigravity CLI is on PATH.",
            }),
        ),
      ),
      fallback: antigravityInstallation,
    });
    return {
      ...managed,
      // A running vendor install owns the work, even after its fallback made a managed runtime.
      start: Effect.all([
        vendorInstallation.state("antigravity"),
        antigravityInstallation.state,
      ]).pipe(
        Effect.flatMap(([vendor, runtime]) => {
          if (vendor.phase !== "idle" && !isTerminal(vendor)) return vendorStart;
          if (runtime.canRemove) return managed.start;
          return compatiblePath.pipe(
            Effect.orElseSucceed(() => null),
            Effect.flatMap((executable) => (executable === null ? vendorStart : managed.start)),
          );
        }),
      ),
      // The vendor service refuses only ids it does not own (running or current).
      cancel: (operationId) =>
        vendorInstallation.cancel("antigravity", operationId).pipe(
          Effect.catchTags({
            VendorCliInstallationError: () => antigravityInstallation.cancel(operationId),
          }),
        ),
      // The vendor operation is the newest news until the managed state changes and sets it to idle.
      changes: Stream.zipLatest(
        vendorInstallation.changes("antigravity"),
        antigravityInstallation.changes,
      ).pipe(Stream.map(([vendor, runtime]) => (vendor.phase === "idle" ? runtime : vendor))),
    };
  };

  const requireRoute = Effect.fn("ProviderInstallation.requireRoute")(function* (
    instanceId: ProviderInstanceId,
    operation: string,
    refuseCustomExecutable = false,
  ) {
    const instance = yield* instances.getInstance(instanceId);
    const driver = instance?.driverKind;
    if (driver === ACP && instance?.enabled) {
      const entry = (yield* readEntries(instanceId, operation))[instanceId];
      const enabled = entry?.driver === ACP && resolveProviderInstanceEnabled(entry);
      const saved = enabled ? savedDeepSeekPath(entry.config, platform) : undefined;
      if (saved && operation !== "remove-install") {
        const env = yield* presetHostEnvironment();
        // Only an explicit click for an instance that failed its own launch check may switch it.
        if (operation === "install") {
          const row = yield* instance.snapshot.getSnapshot;
          if (row.installed || !row.setup?.canInstall)
            return yield* new ProviderSetupError({
              instanceId,
              operation,
              detail: "This DeepSeek command does not need repair.",
            });
        }
        const activate = activateDeepSeekRepair(settings, instanceId, saved, platform).pipe(
          Effect.mapError(
            (cause) =>
              new VendorCliInstallation.VendorCliInstallationError({
                driver: "deepseek",
                operation: "install",
                detail: "Could not switch the DeepSeek command. Check its settings and try again.",
                cause,
              }),
          ),
        );
        const managedVersion = deepSeekPaths.current.pipe(
          Effect.map((runtime) =>
            runtime ? { command: runtime.node, args: [runtime.script, "--version"] } : undefined,
          ),
        );
        return {
          driver,
          route: vendorRoute("deepseek", env, managedVersion, { instanceId, activate }),
        };
      }
      const preset = enabled ? matchAcpCliPreset(entry.config, platform) : undefined;
      if (preset) {
        // The script receives no instance secrets or user-supplied commands. Resolve --version
        // through the local ACP launcher, including Windows npm shims, just like a real session.
        const env = yield* presetHostEnvironment(preset);
        const config = decodeAcpSettings({
          ...acpCliPresetConfig(preset, platform),
          commandArgs: ["--version"],
        });
        // Resolve and test dsh with the instance's PATH. Keep npm on the host environment.
        const probeEnv =
          preset === "deepseek" && (platform === "darwin" || platform === "win32")
            ? yield* mergeProviderInstanceEnvironment(entry?.environment, env)
            : env;
        const resolveVersionCommand = catalog.resolve(config, home, probeEnv).pipe(
          Effect.scoped,
          Effect.map(({ spawn }) => spawn),
          Effect.orElseSucceed(() => undefined),
        );
        return { driver, route: vendorRoute(preset, env, resolveVersionCommand) };
      }
    }
    if (driver !== ANTIGRAVITY && driver !== CODEX && driver !== CLAUDE) {
      return yield* new ProviderSetupError({
        instanceId,
        operation,
        detail: "Installation is not available for this provider instance.",
      });
    }
    const entries = yield* readEntries(instanceId, operation);
    const entry = entries[instanceId];
    const invalidConfig = () =>
      new ProviderSetupError({
        instanceId,
        operation,
        detail: "The provider instance configuration is invalid.",
      });
    const customExecutable = () =>
      new ProviderSetupError({
        instanceId,
        operation,
        detail:
          "This provider runs a custom executable. Clear Command in its settings to manage installation in VibeBoss.",
      });
    // The vendor scripts install into these folders, so their verify step must look there too.
    const env = yield* withVendorCliInstallPath(
      yield* mergeProviderInstanceEnvironment(entry?.environment),
    );
    if (driver === CODEX) {
      const config = yield* decodeCodexSettings(entry?.config ?? {}).pipe(
        Effect.mapError(invalidConfig),
      );
      const binaryPath = config.binaryPath.trim();
      if (refuseCustomExecutable && binaryPath && binaryPath !== "codex") {
        return yield* customExecutable();
      }
      // Managed setup keeps VibeBoss's private download; any other Codex uses OpenAI's script.
      return config.setupMode === "managed"
        ? { driver, route: managedRoute(codexInstallation) }
        : { driver, route: vendorRoute("codex", env) };
    }
    if (driver === CLAUDE) {
      const config = yield* decodeClaudeSettings(entry?.config ?? {}).pipe(
        Effect.mapError(invalidConfig),
      );
      const binaryPath = config.binaryPath.trim();
      if (refuseCustomExecutable && binaryPath && binaryPath !== "claude") {
        return yield* customExecutable();
      }
      return { driver, route: vendorRoute("claudeAgent", env) };
    }
    const config = yield* decodeAntigravitySettings(entry?.config ?? {}).pipe(
      Effect.mapError(invalidConfig),
    );
    if (refuseCustomExecutable && config.binaryPath) return yield* customExecutable();
    return { driver, route: antigravityRoute(env) };
  });

  const failure = (instanceId: ProviderInstanceId) => (error: InstallationError) =>
    new ProviderSetupError({ instanceId, operation: error.operation, detail: error.detail });

  // Every instance without a custom executable runs the one managed runtime, so an install
  // replaces the runtime behind all of their model lists, not only the instance that asked.
  const checkManagedRuntimeInstances = Effect.fn(
    "ProviderInstallation.checkManagedRuntimeInstances",
  )(function* () {
    const entries = deriveProviderInstanceConfigMap(yield* settings.getSettings);
    for (const instance of yield* instances.listInstances) {
      if (instance.driverKind !== ANTIGRAVITY || !instance.enabled || !instance.refreshModels) {
        continue;
      }
      const config = yield* decodeAntigravitySettings(
        entries[instance.instanceId]?.config ?? {},
      ).pipe(Effect.option);
      if (Option.isNone(config) || config.value.binaryPath) continue;
      yield* instance.refreshModels().pipe(Effect.ignore({ log: true }));
      yield* providers.refreshInstance(instance.instanceId);
    }
  });

  const refreshDriverInstances = Effect.fn("ProviderInstallation.refreshDriverInstances")(
    function* (driver: ProviderDriverKind, preset?: AcpCliPresetId) {
      const all = yield* instances.listInstances;
      const entries = preset
        ? yield* settings.getSettings.pipe(
            Effect.map(deriveProviderInstanceConfigMap),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
      yield* Effect.forEach(
        all.filter(
          (instance) =>
            instance.driverKind === driver &&
            (!preset ||
              (instance.enabled &&
                matchAcpCliPreset(entries?.[instance.instanceId]?.config, platform) === preset)),
        ),
        (instance) => providers.refreshInstance(instance.instanceId),
        { discard: true },
      );
    },
  );

  const succeededOnce = (changes: Stream.Stream<ProviderInstallState>) =>
    changes.pipe(
      Stream.filter((state) => state.operationId !== null && state.phase === "succeeded"),
      Stream.changesWith((previous, next) => previous.operationId === next.operationId),
    );

  // Watched for the server's lifetime: the provider update flow starts installs too, and one
  // can finish while every client is disconnected. An operation is checked once.
  yield* antigravityInstallation.changes.pipe(
    succeededOnce,
    Stream.runForEach(() => checkManagedRuntimeInstances().pipe(Effect.ignore({ log: true }))),
    Effect.forkIn(scope),
  );
  // A vendor script finished: re-probe so instances report the new CLI without a restart. A
  // managed fallback for Antigravity is already covered by the watch above.
  yield* vendorInstallation.changes("antigravity").pipe(
    succeededOnce,
    Stream.filter((state) => state.source === "local"),
    Stream.runForEach(() => checkManagedRuntimeInstances().pipe(Effect.ignore({ log: true }))),
    Effect.forkIn(scope),
  );
  for (const [vendorDriver, driver] of [
    ["claudeAgent", CLAUDE],
    ["codex", CODEX],
    ...acpCliPresetIds.map((id) => [id, ACP] as const),
  ] as const) {
    yield* vendorInstallation.changes(vendorDriver).pipe(
      succeededOnce,
      Stream.runForEach(() =>
        refreshDriverInstances(
          driver,
          isAcpCliPreset(vendorDriver) ? vendorDriver : undefined,
        ).pipe(Effect.ignore({ log: true })),
      ),
      Effect.forkIn(scope),
    );
  }

  const start = Effect.fn("ProviderInstallation.start")(function* (input: ProviderSetupInput) {
    const { route } = yield* requireRoute(input.instanceId, "install", true);
    return yield* route.start.pipe(Effect.mapError(failure(input.instanceId)));
  });

  const cancel = Effect.fn("ProviderInstallation.cancel")(function* (
    input: ProviderInstallCancelInput,
  ) {
    const { route } = yield* requireRoute(input.instanceId, "cancel-install");
    return yield* route.cancel(input.operationId).pipe(Effect.mapError(failure(input.instanceId)));
  });

  // Watching an installation is when its owner can act on an update, so the
  // lookup runs then, in the background, unless update checks are off.
  const subscribe = (input: ProviderSetupInput, includeLogs = false) =>
    Stream.unwrap(
      requireRoute(input.instanceId, "observe-install").pipe(
        Effect.tap(({ route }) =>
          settings.getSettings.pipe(
            Effect.flatMap((current) =>
              current.enableProviderUpdateChecks
                ? Effect.forkDetach(route.checkForUpdate)
                : Effect.void,
            ),
            Effect.ignore,
          ),
        ),
        Effect.map(({ route }) =>
          includeLogs
            ? route.changes
            : route.changes.pipe(Stream.map(({ logTail: _privateLog, ...state }) => state)),
        ),
      ),
    );

  const remove = Effect.fn("ProviderInstallation.remove")(function* (input: ProviderSetupInput) {
    const { route, driver } = yield* requireRoute(input.instanceId, "remove-install", true);
    if (!route.remove) {
      return yield* new ProviderSetupError({
        instanceId: input.instanceId,
        operation: "remove-install",
        detail:
          "VibeBoss did not install this CLI, so it cannot remove it. Use the vendor's uninstall steps.",
      });
    }
    const entries = yield* readEntries(input.instanceId, "remove-install");
    const protectedPaths = yield* customBinaryPaths(entries).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    if (protectedPaths === null) {
      return yield* new ProviderSetupError({
        instanceId: input.instanceId,
        operation: "remove-install",
        detail:
          "A provider instance finds its command through a secret PATH. Set its full executable path before removing this runtime.",
      });
    }
    const state = yield* route
      .remove(protectedPaths)
      .pipe(Effect.mapError(failure(input.instanceId)));
    yield* refreshDriverInstances(driver);
    return state;
  });

  return {
    start,
    cancel,
    subscribe,
    remove,
    bindOnboardingAgents,
    detectAcpPresets,
  };
});

export const layer = Layer.effect(ProviderInstallation, make());
