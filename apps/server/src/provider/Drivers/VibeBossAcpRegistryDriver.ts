import { canLaunchDeepSeek, savedDeepSeekPath } from "../VibeBossDeepSeekInstallation.ts";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { makeDeepSeekPaths } from "../VibeBossDeepSeekRuntime.ts";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  AcpRegistryDriver,
  type AcpRegistryDriverEnv,
} from "@t3tools/provider-acp-registry/server/driver";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import type { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import type { ProviderDriver } from "@t3tools/provider-core/server/driver";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import type * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { isDoubaoAcpCommand } from "@t3tools/shared/VibeBossDoubao";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { listExistingPosixCliDirs, mergePathEntries, setWindowsPath } from "@t3tools/shared/shell";
import {
  type AcpCliPresetId,
  matchAcpCliPreset,
  DEEPSEEK_CHECKING,
} from "@t3tools/shared/vendorCliInstall";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { workBuddyCommandSkills } from "./VibeBossWorkBuddy.ts";
import { geminiProbeOptions } from "./VibeBossGeminiProbe.ts";
import { resolveLegacyTraeConfig, withAcpMaintenance } from "./VibeBossAcpMaintenance.ts";

// Discovery, installation and the actual ACP process need the same fallback PATH, even on a GUI launch.
export const presetHostEnvironment = Effect.fn("VibeBossAcpRegistryDriver.hostEnvironment")(
  function* (preset?: AcpCliPresetId) {
    const platform = yield* HostProcess.Platform;
    const env = yield* mergeProviderInstanceEnvironment(undefined, yield* HostProcess.Environment);
    const windows = platform === "win32";
    const read = (name: string) =>
      windows
        ? Object.entries(env).findLast(([key]) => key.toUpperCase() === name)?.[1]
        : env[name];
    const prefix = read("npm_config_prefix") || read("NPM_CONFIG_PREFIX");
    const home = read("USERPROFILE") || (yield* HostProcess.HomeDirectory);
    const dirs = windows
      ? [
          prefix,
          (read("APPDATA") || home + "\\AppData\\Roaming") + "\\npm",
          (read("PROGRAMFILES") || "C:\\Program Files") + "\\nodejs",
        ]
      : [...(prefix ? [prefix + "/bin"] : []), ...listExistingPosixCliDirs(env, platform)];
    // Keep the extra discovery directories reachable after a detected dsh is saved by name.
    if (preset === "deepseek" && (windows || platform === "darwin"))
      dirs.push(windows ? home + "\\.local\\bin" : (env.HOME || home) + "/.npm-global/bin");
    const path = mergePathEntries(
      read("PATH"),
      dirs.filter(Boolean).join(windows ? ";" : ":"),
      platform,
    );
    if (!path) return env;
    const extended = { ...env, PATH: path };
    if (windows) setWindowsPath(extended, path);
    return extended;
  },
);

const isModelList = Schema.is(
  Schema.Struct({
    object: Schema.Literal("list"),
    data: Schema.Array(Schema.Struct({ id: Schema.NonEmptyString })),
  }),
);

// ACP discovery can succeed with an invalid key. Check only a key explicitly set on this instance.
const verifyDeepSeekKey = Effect.fn("VibeBossAcpRegistryDriver.verifyDeepSeekKey")(
  function* (key: string) {
    if (!key.trim()) return "unauthenticated" as const;
    const http = yield* HttpClient.HttpClient;
    const response = yield* http.execute(
      HttpClientRequest.get("https://api.deepseek.com/models").pipe(
        HttpClientRequest.bearerToken(key.trim()),
      ),
    );
    if (response.status === 401 || response.status === 403) return "unauthenticated" as const;
    if (response.status !== 200) return "unknown" as const;
    return isModelList(yield* response.json) ? ("authenticated" as const) : ("unknown" as const);
  },
  Effect.timeout("8 seconds"),
  Effect.orElseSucceed(() => "unknown" as const),
);

export const withAcpInstanceOptions = (settings: AcpRegistrySettings) =>
  Effect.updateService(AcpRegistrySupport.AcpRegistryCatalog, (catalog) => ({
    ...catalog,
    // Doubao signs in by QR code. A second ACP process can race the health probe on cold start.
    skipAuthDiscovery: isDoubaoAcpCommand(settings),
    commandSkills: workBuddyCommandSkills(settings),
    backgroundProbeOptions: (spawn, environment) =>
      geminiProbeOptions(settings, spawn, environment),
  }));

export const VibeBossAcpRegistryDriver: ProviderDriver<
  AcpRegistrySettings,
  AcpRegistryDriverEnv | HttpClient.HttpClient | ProviderLatestVersions.ProviderLatestVersions
> = {
  ...AcpRegistryDriver,
  create: Effect.fn("VibeBossAcpRegistryDriver.create")(function* (input) {
    const platform = yield* HostProcess.Platform;
    const preset = matchAcpCliPreset(input.config, platform);
    if (!input.enabled || input.config.source !== "local")
      return yield* AcpRegistryDriver.create(input).pipe(withAcpInstanceOptions(input.config));
    const env = preset ? yield* presetHostEnvironment(preset) : yield* HostProcess.Environment;

    const config =
      preset === "trae" && platform === "win32"
        ? yield* resolveLegacyTraeConfig(input.config, input.environment, env)
        : input.config;
    const saved = savedDeepSeekPath(config, platform);
    const deepSeek =
      preset === "deepseek" && (platform === "darwin" || platform === "win32")
        ? yield* makeDeepSeekPaths
        : undefined;
    // Local ACP readiness only checks that a launcher exists. Test the exact launch used by
    // the preset, independently of account discovery and only once per refresh.
    const home = yield* HostProcess.HomeDirectory;
    const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const [working, resetWorking] = yield* Effect.cachedInvalidateWithTTL(
      canLaunchDeepSeek(
        catalog,
        config,
        home,
        saved || deepSeek ? yield* mergeProviderInstanceEnvironment(input.environment, env) : env,
      ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
      "5 minutes",
    );
    let verified = false;
    const check = working.pipe(
      Effect.tap((ok) =>
        Effect.sync(() => {
          verified = ok;
        }),
      ),
    );
    // Wait in this instance's background task, before acquiring the shared discovery
    // slot. A status read, another provider, or a user session never waits on this probe.
    const instance = yield* AcpRegistryDriver.create({ ...input, config }).pipe(
      withAcpInstanceOptions(config),
      Effect.updateService(ProviderHost.ProviderHost, (host) =>
        saved || deepSeek
          ? {
              ...host,
              awaitServerReady: (host.awaitServerReady ?? Effect.void).pipe(
                Effect.andThen(check),
                Effect.asVoid,
              ),
            }
          : host,
      ),
      Effect.flatMap((created) => withAcpMaintenance(created, config, input.environment)),
      Effect.provideService(HostProcess.Environment, env),
    );
    if (!preset && !saved) return instance;
    const key =
      preset === "deepseek"
        ? input.environment.findLast(
            ({ name }) => (platform === "win32" ? name.toUpperCase() : name) === "DEEPSEEK_API_KEY",
          )?.value
        : undefined;
    const [verify, invalidate] = yield* Effect.cachedInvalidateWithTTL(
      key === undefined
        ? Effect.undefined
        : verifyDeepSeekKey(key).pipe(
            Effect.provideService(HttpClient.HttpClient, yield* HttpClient.HttpClient),
          ),
      "5 minutes",
    );
    const decorate = Effect.fn("VibeBossAcpRegistryDriver.snapshot")(function* (
      provider: ServerProvider,
    ): Effect.fn.Return<ServerProvider> {
      if ((saved || deepSeek) && !provider.installed && provider.status === "warning") {
        return {
          ...provider,
          message: DEEPSEEK_CHECKING,
          // The onboarding installer can use a known preset while the status is pending.
          ...(deepSeek
            ? { setup: { canAuthenticate: false, ...provider.setup, canInstall: true } }
            : {}),
        };
      }
      if (saved && provider.installed && verified) return provider;
      const managed = deepSeek ? yield* deepSeek.current : undefined;
      const result = {
        ...provider,
        setup: {
          canAuthenticate: false,
          ...provider.setup,
          canInstall: true,
          ...(managed ? { deepSeekRuntime: { node: managed.node, script: managed.script } } : {}),
        },
      };
      if (saved || (deepSeek && provider.installed && !verified))
        return { ...result, installed: false, status: "error" };
      if (!provider.installed) return result;
      const status = yield* verify;
      if (status === undefined) return result;
      if (status === "authenticated") {
        return provider.auth.status === "unauthenticated"
          ? result
          : {
              ...result,
              auth: { ...result.auth, status },
            };
      }
      return {
        ...result,
        status: "warning",
        auth: { status, canLogout: false },
        message:
          status === "unauthenticated"
            ? "DeepSeek rejected this API key. Check it and try again."
            : "Could not verify the DeepSeek API key. Check the connection and try again.",
      };
    });
    const { snapshot } = instance;
    return {
      ...instance,
      snapshot: {
        ...snapshot,
        getSnapshot: snapshot.getSnapshot.pipe(Effect.flatMap(decorate)),
        refresh: invalidate.pipe(
          Effect.andThen(
            saved || deepSeek ? resetWorking.pipe(Effect.andThen(check)) : Effect.void,
          ),
          Effect.andThen(snapshot.refresh),
          Effect.flatMap(decorate),
        ),
        streamChanges: snapshot.streamChanges.pipe(
          Stream.tap((provider) =>
            (saved || deepSeek) && provider.installed ? check : Effect.void,
          ),
          Stream.mapEffect(decorate),
        ),
      },
    };
  }),
};
