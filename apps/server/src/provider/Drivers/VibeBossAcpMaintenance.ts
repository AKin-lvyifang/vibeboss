import {
  ProviderDriverKind,
  type ServerProvider,
  type ResolvedProviderInstanceEnvironment,
} from "@t3tools/contracts";
import type { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  invalidateLatestProviderVersion,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expandLocalCommandPath, SpawnExecutableResolution } from "@t3tools/shared/shell";
import {
  DOUBAO_MAC_COMMAND,
  DOUBAO_WINDOWS_COMMAND,
  isDoubaoAcpCommand,
} from "@t3tools/shared/VibeBossDoubao";
import * as Clock from "effect/Clock";
import * as PubSub from "effect/PubSub";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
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

class MaintenanceError extends Schema.TaggedError<MaintenanceError>()("AcpMaintenanceError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

const runAdapter = Effect.fn("VibeBossAcpMaintenance.runAdapter")(function* (
  executable: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  action: "check" | "update",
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
  if (action === "check" && (stdout.truncated || stdout.invalidUtf8 || stderr.truncated)) {
    return yield* new MaintenanceError({ message: "智能体版本检查输出无效" });
  }
  return stdout.text;
}, Effect.scoped);

interface Target {
  readonly capabilities: ProviderMaintenanceCapabilities;
  readonly current: Effect.Effect<string | null>;
}

export const withAcpMaintenance = Effect.fn("VibeBossAcpMaintenance.create")(function* (
  instance: ProviderInstance,
  config: AcpRegistrySettings,
  environment: ResolvedProviderInstanceEnvironment,
) {
  const doubao = isDoubaoAcpCommand(config);
  const command = config.maintenanceCommand;
  if (!instance.enabled || config.source !== "local" || (!doubao && !command)) return instance;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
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
    return yield* fs.realPath(found).pipe(Effect.orElseSucceed(() => null));
  });
  const normalize = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  const identify = Effect.fn("VibeBossAcpMaintenance.identify")(function* (parts: string[]) {
    const bytes = new TextEncoder().encode(parts.join("\0"));
    return Hex.encode(yield* digest.digest(Digest.sha256, bytes).pipe(Effect.orDie));
  });
  const resolveTarget = Effect.fn("VibeBossAcpMaintenance.resolveTarget")(
    function* (): Effect.fn.Return<Target | null> {
      const binary = yield* executable(config.commandPath);
      if (!binary) return null;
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
      if (!command) return null;
      const adapter = yield* executable(command[0]);
      if (!adapter || (platform === "win32" && /\.(cmd|bat)$/iu.test(adapter))) return null;
      const args = command.slice(1);
      const installationId = yield* identify([
        "local",
        normalize(binary),
        normalize(adapter),
        ...args,
      ]);
      const run = (action: "check" | "update") =>
        runAdapter(adapter, args, env, action).pipe(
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
  const [target, invalidate] = yield* Effect.cachedInvalidateWithTTL(resolveTarget(), "1 minute");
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
    const installedVersion = checks || doubao ? yield* resolved.current : null;
    const { lookupLatestVersion, ...capabilities } = resolved.capabilities;
    // The adapter returns both versions together. Don't combine the current one with an older cache entry.
    const probe =
      lookupLatestVersion && installedVersion
        ? { ...capabilities, latestVersion: yield* lookupLatestVersion }
        : capabilities;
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
          Effect.map((resolved) => resolved?.capabilities ?? manual),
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
