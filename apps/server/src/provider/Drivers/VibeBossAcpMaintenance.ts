import * as DeepSeek from "../VibeBossDeepSeekInstallation.ts";
import {
  ProviderDriverKind,
  type ResolvedProviderInstanceEnvironment,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  invalidateLatestProviderVersion,
  makePackageManagedProviderMaintenanceResolver,
  makeProviderMaintenanceCapabilities,
  npmGlobalPrefixFromCommandPath,
  readWrapperScript,
  resolveNpmLatestForUnsupportedNode,
  type ProviderMaintenanceCapabilities,
  type ProviderMaintenanceResolutionContext,
  type ProviderMaintenanceResolverServices,
} from "@t3tools/provider-core/server/maintenanceResolver";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expandLocalCommandPath, SpawnExecutableResolution } from "@t3tools/shared/shell";
import { acpCliPresetConfig, LEGACY_TRAE_WINDOWS_COMMAND } from "@t3tools/shared/vendorCliInstall";
import {
  DOUBAO_MAC_COMMAND,
  DOUBAO_WINDOWS_COMMAND,
  isDoubaoAcpCommand,
} from "@t3tools/shared/VibeBossDoubao";
import { npmNodeShimScript } from "@t3tools/shared/VibeBossNpmNodeShim";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { DOUBAO_PACKAGE, installDoubao } from "../../vibeboss/today/LarkAgent.ts";

const manual: ProviderMaintenanceCapabilities = {
  provider: ProviderDriverKind.make("acpRegistry"),
  packageName: null,
  update: null,
};

const version = Schema.String.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^v?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u),
);
const decodeCheck = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ currentVersion: version, latestVersion: Schema.NullOr(version) }),
  ),
  { onExcessProperty: "error" },
);
const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      schema_version: Schema.Literal(1),
      version,
      target: Schema.String,
      entrypoint: Schema.String,
    }),
  ),
);

const packages = {
  workbuddy: { name: "@tencent-ai/codebuddy-code", bin: "codebuddy" },
  deepseek: { name: "@deepseek-ai/dsh", bin: "dsh" },
  "qoder-cn": { name: "@qodercn-ai/qoderclicn", bin: "qodercn" },
};
// Qoder CN 1.2.6 configure-path writes a Bash dispatcher. Only this verified script
// is known to forward --acp to the first qoderclicn on PATH.
const QODER_CN_DISPATCHER_SHA256 =
  "6b71acbd3b63302a89b499cdf91b31fa2fdf71b320b7ef73209a47e01122c9b3";
const nativeSources = {
  workbuddy:
    "https://acc-1258344699.cos.accelerate.myqcloud.com/@tencent-ai/codebuddy-code/releases/latest",
  trae: "https://lf-cdn.trae.com.cn/obj/trae-com-cn/trae-cli/v2/public/stable/latest.json",
};

const decodePackage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      version,
      bin: Schema.Record(Schema.String, Schema.String),
      engines: Schema.optionalKey(Schema.Struct({ node: Schema.optionalKey(Schema.String) })),
    }),
  ),
);
const publicStable = Schema.Struct({
  channel: Schema.Literal("public"),
  release_channel: Schema.Literal("stable"),
});
const decodePolicy = Schema.decodeUnknownEffect(Schema.fromJsonString(publicStable));
const traeRelease = Schema.Struct({
  ...publicStable.fields,
  product: Schema.Literal("traecli"),
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u)),
});

// Older presets pointed at an .exe that the installer only supplies as a .cmd alias.
// Preserve a working custom file and leave the user's saved configuration untouched.
export const resolveLegacyTraeConfig = Effect.fn("VibeBossAcpMaintenance.legacyTrae")(function* (
  config: AcpRegistrySettings,
  environment: ResolvedProviderInstanceEnvironment,
  hostEnv: NodeJS.ProcessEnv,
) {
  if (config.commandPath.trim() !== LEGACY_TRAE_WINDOWS_COMMAND) return config;
  const env = yield* mergeProviderInstanceEnvironment(environment, hostEnv);
  const old = expandLocalCommandPath(
    LEGACY_TRAE_WINDOWS_COMMAND,
    env,
    "win32",
    yield* HostProcess.HomeDirectory,
    yield* Path.Path,
  );
  const fs = yield* FileSystem.FileSystem;
  if (yield* fs.exists(old).pipe(Effect.orElseSucceed(() => false))) return config;
  return { ...config, commandPath: acpCliPresetConfig("trae", "win32").commandPath };
});

const npmTarget = Effect.fn("VibeBossAcpMaintenance.npm")(function* (
  pkg: { readonly name: string; readonly bin: string },
  context: ProviderMaintenanceResolutionContext,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const windows = context.platform === "win32";
  const prefix = windows
    ? path.dirname(context.resolvedCommandPath)
    : npmGlobalPrefixFromCommandPath(context.realCommandPath, pkg.name);
  if (!prefix) return null;
  const root = path.join(prefix, windows ? "" : "lib", "node_modules", pkg.name);
  const manifest = yield* fs.readFileString(path.join(root, "package.json")).pipe(
    Effect.flatMap(decodePackage),
    Effect.orElseSucceed(() => null),
  );
  const entry = manifest?.bin[pkg.bin];
  if (!entry || manifest?.name !== pkg.name) return null;
  const expected = path.join(root, entry);
  if (!expected.startsWith(root + path.sep)) return null;
  if (windows) {
    if (!context.resolvedCommandPath.toLowerCase().endsWith(".cmd")) return null;
    const shim = yield* fs
      .readFileString(context.resolvedCommandPath)
      .pipe(Effect.orElseSucceed(() => ""));
    const script = npmNodeShimScript(shim);
    if (
      !script ||
      path.join(prefix, script).toLowerCase() !== expected.toLowerCase() ||
      !(yield* fs.exists(expected).pipe(Effect.orElseSucceed(() => false)))
    )
      return null;
  } else if (context.realCommandPath !== expected) return null;
  // Other package managers have different ownership and update semantics.
  const resolver = makePackageManagedProviderMaintenanceResolver({
    provider: manual.provider,
    npmPackageName: pkg.name,
    nativeUpdate: null,
  });
  const capabilities = yield* resolver.resolve(context);
  if (!capabilities.update?.lockKey.startsWith("npm-global:")) return null;
  const current = Effect.succeed(manifest.version);
  const nodeRange = manifest.engines?.node;
  const lookup = capabilities.lookupLatestVersion;
  if (!nodeRange || !lookup) return { capabilities, prefix, current };
  const services = yield* Effect.context<ProviderMaintenanceResolverServices>();
  const lookupLatestVersion = lookup.pipe(
    Effect.filterOrElse(
      (latest) => latest !== manifest.version,
      () =>
        resolveNpmLatestForUnsupportedNode({
          packageName: pkg.name,
          npmPrefix: prefix,
          installedVersion: manifest.version,
          nodeRange,
          env: context.env,
        }),
    ),
    Effect.provideContext(services),
  );
  return { capabilities: { ...capabilities, lookupLatestVersion }, prefix, current };
});

class MaintenanceError extends Schema.TaggedError<MaintenanceError>()("AcpMaintenanceError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

const runCommand = Effect.fn("VibeBossAcpMaintenance.runCommand")(function* (
  executable: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  action: "check" | "update" | "--version",
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(executable, [...args, action], {
      env,
      extendEnv: false,
      shell: false,
      stdin: "ignore",
    }),
  );
  const maxBytes = 16 * 1024;
  const [stdout, stderr, code] = yield* Effect.all(
    [
      collectUint8StreamText({ stream: child.stdout, maxBytes }),
      collectUint8StreamText({ stream: child.stderr, maxBytes }),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  if (Number(code) !== 0) {
    const reason = stderr.text
      .trim()
      .split(/[\r\n]/u, 1)[0]
      ?.slice(0, 512);
    return yield* new MaintenanceError({ message: reason || "智能体维护命令执行失败" });
  }
  if (action !== "update" && (stdout.truncated || stdout.invalidUtf8 || stderr.truncated)) {
    return yield* new MaintenanceError({ message: "智能体版本检查输出无效" });
  }
  return stdout.text;
}, Effect.scoped);

interface Target {
  readonly capabilities: ProviderMaintenanceCapabilities;
  readonly current: Effect.Effect<string | null>;
}

// Allow an absolute path to the same executable, but only after verifying ownership below.
// The installer still requires an exact preset match.
function maintenancePreset(config: AcpRegistrySettings, platform: NodeJS.Platform) {
  const name = config.commandPath
    .trim()
    .split(/[\\/]/u)
    .pop()
    ?.replace(/\.(?:exe|cmd)$/iu, "")
    .toLowerCase();
  const preset =
    name === "traecli" || name === "traex"
      ? "trae"
      : (Object.keys(packages) as Array<keyof typeof packages>).find(
          (id) => packages[id].bin === name,
        );
  if (!preset) return undefined;
  const args = acpCliPresetConfig(preset, platform).commandArgs;
  return args.length === config.commandArgs.length &&
    args.every((arg, index) => config.commandArgs[index] === arg)
    ? preset
    : undefined;
}

export const withAcpMaintenance = Effect.fn("VibeBossAcpMaintenance.create")(function* (
  instance: ProviderInstance,
  config: AcpRegistrySettings,
  environment: ResolvedProviderInstanceEnvironment,
) {
  const platform = yield* HostProcess.Platform;
  const preset = maintenancePreset(config, platform);
  const doubao = isDoubaoAcpCommand(config);
  const command = config.maintenanceCommand;
  if (!instance.enabled || config.source !== "local" || (!doubao && !command && !preset))
    return instance;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<ProviderMaintenanceResolverServices>();
  const arch = yield* HostProcess.Architecture;
  const hostEnv = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* mergeProviderInstanceEnvironment(environment, hostEnv);
  const digest = yield* Digest.Digest;
  const resolve = yield* SpawnExecutableResolution;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const http = yield* HttpClient.HttpClient;
  const latest = yield* ProviderLatestVersions.ProviderLatestVersions;
  const enabled = (yield* ProviderHost.ProviderHost).settings.get.pipe(
    Effect.map((settings) => settings.enableProviderUpdateChecks),
    Effect.orElseSucceed(() => false),
  );
  const executable = Effect.fn("VibeBossAcpMaintenance.executable")(function* (value: string) {
    if (!value) return null;
    const expanded = expandLocalCommandPath(value, env, platform, home, path);
    const found = yield* Effect.promise(async () => resolve(expanded, platform, env));
    if (!found) return null;
    const real = yield* fs.realPath(found).pipe(Effect.orElseSucceed(() => null));
    return real ? { found, real } : null;
  });
  const normalize = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  const identify = Effect.fn("VibeBossAcpMaintenance.identify")(function* (parts: string[]) {
    const bytes = new TextEncoder().encode(parts.join("\0"));
    return Hex.encode(yield* digest.digest(Digest.sha256, bytes).pipe(Effect.orDie));
  });
  const nativeTarget = Effect.fn("VibeBossAcpMaintenance.native")(function* (
    key: keyof typeof nativeSources,
    found: string,
    binary: string,
  ): Effect.fn.Return<Target | null> {
    const windows = platform === "win32";
    const expand = (value: string) => expandLocalCommandPath(value, env, platform, home, path);
    const real = (file: string) => fs.realPath(file).pipe(Effect.orElseSucceed(() => null));
    const dataHome = env.XDG_DATA_HOME || expand("~/.local/share");
    const directory = path.dirname(binary);
    let current: Effect.Effect<string | null>;
    let root: string;
    if (key === "trae") {
      if (
        (env.TRAECLI_CHANNEL && env.TRAECLI_CHANNEL !== "public") ||
        (env.TRAECLI_RELEASE_CHANNEL && env.TRAECLI_RELEASE_CHANNEL !== "stable")
      )
        return null;
      const state =
        env.TRAECLI_STATE_DIR ||
        (windows ? expand("%LOCALAPPDATA%/TraeCLI") : path.join(dataHome, "traecli"));
      const active = yield* real(path.join(state, "current", windows ? "traex.exe" : "traex"));
      const releases = yield* real(path.join(state, "releases"));
      if (
        !active ||
        !releases ||
        normalize(active) !== normalize(binary) ||
        normalize(path.dirname(directory)) !== normalize(releases)
      )
        return null;
      const policy = yield* fs.readFileString(path.join(directory, "trae-installation.json")).pipe(
        Effect.flatMap(decodePolicy),
        Effect.orElseSucceed(() => null),
      );
      if (!policy) return null;
      const selected = yield* fs.readFileString(path.join(state, "current_version")).pipe(
        Effect.map((value) => value.trim()),
        Effect.orElseSucceed(() => ""),
      );
      if (
        !/^\d+\.\d+\.\d+$/u.test(selected) ||
        !path.basename(directory).startsWith(selected + "-")
      )
        return null;
      current = Effect.succeed(selected);
      root = releases;
    } else {
      const expected = windows
        ? expand("~/AppData/Local/codebuddy/bin/codebuddy.exe")
        : expand("~/.local/bin/codebuddy");
      const parent = yield* real(path.dirname(expected));
      if (!parent || normalize(found) !== normalize(expected)) return null;
      const versions = yield* real(
        windows ? path.join(parent, "../Data/versions") : path.join(dataHome, "codebuddy/versions"),
      );
      // The official installer links into versions/<version>, falling back to a hard link or copy.
      if (!versions) return null;
      if (
        normalize(binary) !== normalize(path.join(parent, path.basename(expected))) &&
        (normalize(path.dirname(directory)) !== normalize(versions) ||
          normalize(path.basename(binary)) !== normalize(path.basename(expected)) ||
          !Schema.is(version)(path.basename(directory)))
      )
        return null;
      root = parent;
      current = runCommand(found, [], env, "--version").pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.timeout("10 seconds"),
        Effect.map(
          (text) => text.trim().match(/^(?:codebuddy\s+)?(v?\d+\.\d+\.\d+)(?:\s|$)/iu)?.[1] ?? null,
        ),
        Effect.orElseSucceed(() => null),
      );
    }
    const installationId = yield* identify([key, normalize(root)]);
    const url = nativeSources[key];
    const lookupLatestVersion = http.get(url).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) =>
        key === "trae"
          ? HttpClientResponse.schemaBodyJson(traeRelease)(response).pipe(
              Effect.map((release) => release.version),
            )
          : response.text.pipe(
              Effect.map((text) => text.trim()),
              Effect.flatMap(Schema.decodeUnknownEffect(version)),
            ),
      ),
      Effect.timeout("4 seconds"),
      Effect.orElseSucceed(() => null),
    );
    return {
      current,
      capabilities: {
        ...makeProviderMaintenanceCapabilities({
          provider: manual.provider,
          packageName: null,
          updateExecutable: found,
          updateArgs: ["update"],
          updateLockKey: installationId,
          updateCommand: path.basename(found) + " update",
          env,
          platform,
          latestVersion: null,
          lookupLatestVersion,
        }),
        commandPath: installationId,
        installationId,
        requireVerifiedLatestVersion: true,
        latestVersionCacheKey: url,
      },
    };
  });
  const deepSeek =
    preset === "deepseek" && config.commandPath.trim() === "dsh" && !command
      ? yield* DeepSeek.make()
      : undefined;
  const resolveTarget = Effect.fn("VibeBossAcpMaintenance.resolveTarget")(
    function* (): Effect.fn.Return<Target | null> {
      if (deepSeek) {
        const active = yield* deepSeek.current;
        if (active) {
          const installationId = yield* identify(["deepseek", normalize(deepSeek.root)]);
          return {
            current: fs.readFileString(active.manifest).pipe(
              Effect.flatMap(decodePackage),
              Effect.map((data) => data.version),
              Effect.orElseSucceed(() => null),
            ),
            capabilities: {
              ...manual,
              installationId,
              commandPath: installationId,
              packageName: packages.deepseek.name,
              latestVersionCacheKey: installationId,
              requireVerifiedLatestVersion: true,
              latestVersion: null,
              lookupLatestVersion: deepSeek.latest(hostEnv),
              managedUpdate: {
                lockKey: installationId,
                waitForSessions: true,
                run: () =>
                  deepSeek.install(hostEnv).pipe(
                    Effect.timeout("15 minutes"),
                    Effect.mapError((error) => new MaintenanceError({ message: error.message })),
                    Effect.asVoid,
                  ),
              },
            },
          };
        }
      }
      const located = yield* executable(config.commandPath.trim());
      if (!located) return null;
      const { found, real: binary } = located;
      if (doubao) {
        // The public installer writes to the host account, even for an instance with a custom HOME.
        const official =
          platform === "win32"
            ? DOUBAO_WINDOWS_COMMAND
            : platform === "darwin"
              ? DOUBAO_MAC_COMMAND
              : platform === "linux"
                ? path.join(
                    hostEnv.XDG_DATA_HOME || path.join(home, ".local/share"),
                    "doubao_cli/app/current/doubao",
                  )
                : undefined;
        if (!official) return null;
        const expected = expandLocalCommandPath(official, hostEnv, platform, home, path);
        const directory = yield* fs
          .realPath(path.dirname(expected))
          .pipe(Effect.orElseSucceed(() => null));
        if (
          !directory ||
          normalize(binary) !== normalize(path.join(directory, path.basename(expected)))
        )
          return null;
        const manifest = yield* fs.readFileString(path.join(directory, "manifest.json")).pipe(
          Effect.flatMap(decodeManifest),
          Effect.orElseSucceed(() => null),
        );
        if (
          !manifest ||
          manifest.target !== `${platform}-${arch}` ||
          manifest.entrypoint !== path.basename(expected)
        )
          return null;
        const installationId = yield* identify(["doubao", normalize(binary)]);
        return {
          current: Effect.succeed(manifest.version),
          capabilities: {
            ...manual,
            installationId,
            packageName: DOUBAO_PACKAGE,
            requireVerifiedLatestVersion: true,
            managedUpdate: {
              lockKey: installationId,
              waitForSessions: true,
              run: () =>
                Effect.tryPromise({
                  try: () => installDoubao(expected),
                  catch: (cause) =>
                    new MaintenanceError({
                      message:
                        cause instanceof Error
                          ? cause.message.slice(0, 512)
                          : "Doubao Work 更新失败",
                      cause,
                    }),
                }),
            },
          },
        };
      }
      if (preset && !command) {
        if (preset !== "trae") {
          let pkg = packages[preset];
          let npmCommand = located;
          if (
            preset === "qoder-cn" &&
            platform !== "win32" &&
            binary === path.join(env.HOME || home, ".qoder-cn/entry/qodercn")
          ) {
            const script = yield* readWrapperScript(binary).pipe(Effect.provideContext(services));
            if ((yield* identify([script])) !== QODER_CN_DISPATCHER_SHA256) return null;
            const cli = yield* executable("qoderclicn");
            if (!cli) return null;
            npmCommand = cli;
            pkg = { ...pkg, bin: "qoderclicn" };
          }
          const npm = yield* npmTarget(pkg, {
            binaryPath: config.commandPath,
            resolvedCommandPath: npmCommand.found,
            realCommandPath: npmCommand.real,
            platform,
            env,
          }).pipe(Effect.provideContext(services));
          if (npm) {
            const installationId = yield* identify([
              "npm",
              normalize(npm.prefix),
              packages[preset].name,
            ]);
            return {
              current: npm.current,
              capabilities: {
                ...npm.capabilities,
                commandPath: installationId,
                installationId,
                requireVerifiedLatestVersion: true,
              },
            };
          }
          if (preset !== "workbuddy") return null;
        }
        return yield* nativeTarget(preset, found, binary);
      }
      if (!command) return null;
      const adapter = (yield* executable(command[0]))?.real;
      if (!adapter || (platform === "win32" && /\.(cmd|bat)$/iu.test(adapter))) return null;
      const args = command.slice(1);
      const installationId = yield* identify([
        "local",
        normalize(binary),
        normalize(adapter),
        ...args,
      ]);
      const run = (action: "check" | "update") =>
        runCommand(adapter, args, env, action).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
      // The session gate resolves paths on every launch. Only a version request may start the adapter.
      const check = yield* Effect.cached(
        run("check").pipe(
          Effect.timeout("10 seconds"),
          Effect.flatMap(decodeCheck),
          Effect.orElseSucceed(() => null),
        ),
      );
      return {
        current: check.pipe(Effect.map((result) => result?.currentVersion ?? null)),
        capabilities: {
          ...manual,
          installationId,
          requireVerifiedLatestVersion: true,
          latestVersionCacheKey: installationId,
          lookupLatestVersion: enabled.pipe(
            Effect.flatMap((on) =>
              on
                ? check.pipe(Effect.map((result) => result?.latestVersion ?? null))
                : Effect.succeed(null),
            ),
          ),
          managedUpdate: {
            lockKey: installationId,
            waitForSessions: true,
            run: () => run("update").pipe(Effect.asVoid),
          },
        },
      };
    },
  );
  // Another server can be replacing the files, so an unresolved command keeps its last name.
  let installation: string | undefined;
  const [target, invalidate] = yield* Effect.cachedInvalidateWithTTL(
    resolveTarget().pipe(
      Effect.tap((resolved) =>
        Effect.sync(() => {
          installation = resolved?.capabilities.installationId ?? installation;
        }),
      ),
    ),
    "1 minute",
  );
  const { snapshot } = instance;
  const probeVersion = Effect.fn("VibeBossAcpMaintenance.probe")(function* (
    provider: ServerProvider,
    checks: boolean,
    fresh: boolean,
  ) {
    if (!provider.enabled || !provider.installed) return provider;
    const resolved = yield* target;
    if (!resolved) return provider;
    if (fresh && checks)
      yield* invalidateLatestProviderVersion(resolved.capabilities).pipe(
        Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latest),
      );
    const adapter = command !== undefined && !doubao;
    const installedVersion = checks || !adapter ? yield* resolved.current : null;
    const { lookupLatestVersion, ...capabilities } = resolved.capabilities;
    // The adapter returns both versions together. Don't combine the current one with an older cache entry.
    const probe =
      adapter && lookupLatestVersion && installedVersion
        ? { ...capabilities, latestVersion: yield* lookupLatestVersion }
        : resolved.capabilities;
    return yield* enrichProviderSnapshotWithVersionAdvisory(
      { ...provider, version: installedVersion ?? provider.version, installedVersion },
      probe,
      { enableProviderUpdateChecks: checks, fallbackToStale: false },
    ).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latest),
    );
  });
  const scope = yield* Effect.scope;
  const changes = yield* Effect.acquireRelease(PubSub.unbounded<void>(), PubSub.shutdown);
  // Keep the paired adapter answer separate from the short-lived path resolution used by the session gate.
  type VersionFields = Pick<ServerProvider, "installedVersion" | "versionAdvisory">;
  let fields: VersionFields = {};
  let expiresAt = 0;
  let generation = 0;
  let checking = false;
  let refreshing = 0;
  let lastEnabled: boolean | undefined;
  const apply = (provider: ServerProvider): ServerProvider =>
    provider.installed && provider.enabled
      ? { ...provider, ...fields, version: fields.installedVersion ?? provider.version }
      : provider;
  const read = Effect.fn("VibeBossAcpMaintenance.read")(function* (
    provider: ServerProvider,
    fresh = false,
  ) {
    const checks = yield* enabled;
    if (checks !== lastEnabled || !provider.enabled || !provider.installed) {
      lastEnabled = checks;
      generation++;
      checking = false;
      fields = {};
      expiresAt = 0;
    }
    if (!provider.enabled || !provider.installed) return provider;
    const now = yield* Clock.currentTimeMillis;
    if (!fresh && (refreshing > 0 || checking || now < expiresAt)) return apply(provider);
    const token = ++generation;
    checking = true;
    const probe = Effect.gen(function* () {
      yield* invalidate;
      const result = yield* probeVersion(provider, checks, fresh);
      const completed = yield* Clock.currentTimeMillis;
      if (token !== generation) return;
      fields = result.versionAdvisory
        ? {
            installedVersion: result.installedVersion ?? null,
            versionAdvisory: result.versionAdvisory,
          }
        : {};
      expiresAt = completed + (result.versionAdvisory?.latestVersion ? 3_600_000 : 60_000);
      yield* PubSub.publish(changes, undefined);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (token === generation) checking = false;
        }),
      ),
    );
    // Only explicit refresh waits for the bounded probe, including pre/post-install verification.
    if (fresh) yield* probe;
    else yield* Effect.forkIn(probe, scope);
    return apply(provider);
  });
  const getSnapshot = snapshot.getSnapshot.pipe(Effect.flatMap((provider) => read(provider)));
  return {
    ...instance,
    orchestrationAdapter: {
      ...instance.orchestrationAdapter,
      requiresInstallationWhileRunning: true,
    },
    snapshot: {
      ...snapshot,
      resolveMaintenance: (options) =>
        (options?.fresh ? invalidate : Effect.void).pipe(
          Effect.andThen(target),
          Effect.map((resolved) => ({
            ...(resolved?.capabilities ?? manual),
            ...(installation && { commandPath: installation }),
          })),
        ),
      getSnapshot,
      refresh: Effect.acquireUseRelease(
        Effect.sync(() => refreshing++),
        () => snapshot.refresh.pipe(Effect.flatMap((provider) => read(provider, true))),
        () => Effect.sync(() => refreshing--),
      ),
      streamChanges: snapshot.streamChanges.pipe(
        Stream.map(() => undefined),
        Stream.merge(Stream.fromPubSub(changes)),
        Stream.mapEffect(() => getSnapshot),
      ),
    },
  } satisfies ProviderInstance;
});
