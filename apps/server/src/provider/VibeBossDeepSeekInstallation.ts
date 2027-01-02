import * as NodeStream from "@effect/platform-node/NodeStream";
import * as Stream from "effect/Stream";
import { openZipArchive } from "../zipArchive.ts";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettingsService } from "../serverSettings.ts";
import * as Equal from "effect/Equal";
import type { AcpRegistryCatalog } from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import type { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import { matchAcpCliPreset } from "@t3tools/shared/vendorCliInstall";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { cliArchiveTarCommand } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { setWindowsPath } from "@t3tools/shared/shell";
import { agentEnvironment, PinnedEgress } from "@t3tools/shared/VibeBossEgress";
import { makeAgentDownload } from "@t3tools/shared/VibeBossAgentDownload";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { withDownloadRoute } from "../vibeboss/VibeBossWindowsProxy.ts";
import { makeDeepSeekPaths } from "./VibeBossDeepSeekRuntime.ts";
import { deepSeekVersion } from "./VibeBossDeepSeekPackages.ts";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";
import * as Npm from "./VibeBossNpmInstall.ts";

// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt — a mirror-only network needs no live trust bootstrap.
const nodeRelease = "v24.24.0";
const digests: Readonly<Record<string, string>> = {
  "darwin-arm64": "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
  "darwin-x64": "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
  "win-x64": "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
  "win-arm64": "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f",
};

type Reason = NonNullable<ProviderInstallState["failureReason"]>;
const problem = (failureReason: Reason, message: string) => ({
  phase: "failed" as const,
  failureReason,
  message,
});
const startup = problem("startup_failed", "DeepSeek Harness could not start.");
type Command = {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
};
export const verifyDeepSeek = Effect.fn("DeepSeek.verify")(
  function* (launch: Command, env: NodeJS.ProcessEnv, cwd: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const environment = launch.env ?? env;
    const child = yield* spawner.spawn(
      ChildProcess.make(launch.command, launch.args, {
        env: environment,
        cwd,
        shell: false,
        extendEnv: false,
        stdin: "ignore",
        stderr: "ignore",
      }),
    );
    const [code, out] = yield* Effect.all(
      [child.exitCode, collectUint8StreamText({ stream: child.stdout, maxBytes: 4096 })],
      { concurrency: "unbounded" },
    );
    const version = /\b\d+\.\d+\.\d+(?:-[\w.-]+)?/u.exec(out.text)?.[0];
    if (Number(code) !== 0 || !version) return yield* Effect.fail(startup);
    const acp = yield* Effect.promise(
      () => import("@t3tools/provider-acp/server/AcpSessionRuntime"),
    );
    const runtime = yield* acp.make({
      cwd,
      clientInfo: { name: "VibeBoss", version: "1" },
      spawn: {
        command: launch.command,
        args: [...launch.args.slice(0, -1), "--profile", "acp"],
        env: environment,
        shell: false,
        cwd,
      },
    });
    yield* runtime.initialize();
    return version;
  },
  Effect.scoped,
  Effect.timeout("90 seconds"),
  Effect.mapError(() => startup),
);

// Older discovery saved the resolved path. It is indistinguishable from a manual
// selection, so only offer repair for that exact launcher and ACP argument list.
export function savedDeepSeekPath(config: unknown, platform: NodeJS.Platform) {
  if (
    (platform !== "darwin" && platform !== "win32") ||
    !config ||
    typeof config !== "object" ||
    !("commandPath" in config) ||
    typeof config.commandPath !== "string"
  )
    return undefined;
  const file = config.commandPath.trim();
  const launcher =
    platform === "win32"
      ? /^(?:[a-z]:[\\/]|\\\\)(?:.*[\\/])?dsh(?:\.cmd|\.exe)?$/iu
      : /^\/(?:.*\/)?dsh$/u;
  if (!launcher.test(file)) return undefined;
  return matchAcpCliPreset({ ...config, commandPath: "dsh" }, platform) === "deepseek"
    ? file
    : undefined;
}

// Re-read after the download to keep edits to the account (including its secrets).
// Under the write lock, refuse to resurrect a removed entry or overwrite a newer path.
export const activateDeepSeekRepair = Effect.fn("DeepSeek.activateRepair")(function* (
  settings: ServerSettingsService["Service"],
  instanceId: ProviderInstanceId,
  saved: string,
  platform: NodeJS.Platform,
) {
  const current = (yield* settings.getSettings).providerInstances[instanceId];
  if (
    current?.driver !== "acpRegistry" ||
    !current.config ||
    typeof current.config !== "object" ||
    savedDeepSeekPath(current.config, platform) !== saved
  )
    return yield* Effect.fail("changed" as const);
  const updated = yield* settings.updateProviderInstance(
    {
      operation: "upsert",
      instanceId,
      instance: { ...current, config: { ...current.config, commandPath: "dsh" } },
    },
    {},
    (latest) => Equal.equals(latest.providerInstances[instanceId], current),
  );
  if (matchAcpCliPreset(updated.providerInstances[instanceId]?.config, platform) !== "deepseek")
    return yield* Effect.fail("changed" as const);
});

export const canLaunchDeepSeek = (
  catalog: AcpRegistryCatalog["Service"],
  config: AcpRegistrySettings,
  home: string,
  env: NodeJS.ProcessEnv,
) =>
  catalog.resolve({ ...config, commandArgs: ["--version"] }, home, env).pipe(
    Effect.flatMap(({ spawn }) => verifyDeepSeek(spawn, env, home)),
    Effect.scoped,
    Effect.isSuccess,
  );

// The Windows runtime is a pinned ZIP. Avoid passing non-ASCII or long user paths
// through tar.exe. Only regular files under this release's directory are allowed.
const extractWindowsNode = Effect.fn("DeepSeek.extractWindowsNode")(function* (
  archive: string,
  destination: string,
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const invalid = problem("missing_executable", "Node.js could not be extracted.");
  const zip = yield* openZipArchive(archive, () => invalid);
  for (;;) {
    const entry = yield* zip.next;
    if (!entry) break;
    if (!entry.fileName.startsWith(root)) return yield* Effect.fail(invalid);
    const relative = entry.fileName.slice(root.length);
    if (entry.fileName.endsWith("/")) continue;
    const type = (entry.externalFileAttributes >>> 16) & 0o170000;
    const target = path.resolve(destination, relative);
    if (
      (type !== 0 && type !== 0o100000) ||
      relative.includes(":") ||
      !target.startsWith(destination + path.sep)
    )
      return yield* Effect.fail(invalid);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* Effect.gen(function* () {
      const readable = yield* zip.streamEntry(entry);
      yield* NodeStream.fromReadable<Uint8Array, typeof invalid>({
        evaluate: () => readable,
        onError: () => invalid,
      }).pipe(Stream.run(fs.sink(target, { flag: "wx" })));
    }).pipe(Effect.scoped);
  }
}, Effect.scoped);

export const make = Effect.fn("DeepSeek.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const windows = platform === "win32";
  const home = yield* HostProcess.HomeDirectory;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const paths = yield* makeDeepSeekPaths;
  const npm = yield* Npm.make();
  const download = yield* makeAgentDownload();

  const runNpm = Effect.fn("DeepSeek.npm")(function* (
    runtime: ReturnType<typeof paths.files>,
    base: NodeJS.ProcessEnv,
  ) {
    const route = yield* PinnedEgress;
    if (route?.error) return problem("network_timeout", "Proxy unavailable.");
    const env = { ...agentEnvironment(base, route) };
    const oldPath = env.PATH ?? env.Path ?? "";
    const value = runtime.bin + (windows ? ";" : ":") + oldPath;
    if (windows) setWindowsPath(env, value);
    else env.PATH = value;
    // CLI-specific npm settings outrank HTTPS_PROXY, including stale user npmrc entries.
    if (route?.https && route.http) {
      for (const name of Object.keys(env))
        if (/^npm_config_(?:https_proxy|proxy|noproxy)$/iu.test(name)) delete env[name];
      env.npm_config_https_proxy = route.https;
      env.npm_config_proxy = route.http;
      env.npm_config_noproxy = env.NO_PROXY;
    }
    env.npm_config_cache = path.join(paths.root, "cache");
    return yield* npm("deepseek", env, runtime);
  });
  const checkVersion = Effect.gen(function* () {
    const current = yield* paths.current;
    if (!current) return;
    const manifest = yield* fs.readFileString(current.manifest).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
        ),
      ),
      Effect.orElseSucceed(() => null),
    );
    if (manifest && compareSemverVersions(manifest.version, deepSeekVersion) > 0)
      return yield* Effect.fail(
        problem("other", "A newer version of DeepSeek Harness is already installed."),
      );
  });

  const install = Effect.fn("DeepSeek.install")(
    function* (
      env: NodeJS.ProcessEnv,
      report?: (
        state: Pick<ProviderInstallState, "phase" | "downloadedBytes" | "totalBytes">,
      ) => Effect.Effect<void>,
    ) {
      yield* checkVersion;
      const target = (windows ? "win" : platform) + "-" + arch;
      const checksum = digests[target];
      if (!checksum)
        return yield* Effect.fail(problem("other", "Unsupported platform for DeepSeek Harness."));
      const release = "node-" + nodeRelease + "-" + target;
      const file = release + (windows ? ".zip" : ".tar.gz");
      yield* fs.makeDirectory(paths.root, { recursive: true });
      let activated = false;
      const staging = yield* Effect.acquireRelease(
        fs.makeTempDirectory({ directory: paths.root, prefix: "v-" }),
        (dir) =>
          activated
            ? Effect.void
            : fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
      );
      const runtime = paths.files(staging);
      yield* fs.writeFileString(path.join(staging, ".installing"), String(process.pid));
      const archive = path.join(staging, file);
      yield* download({
        url: "https://cdn.npmmirror.com/binaries/node/" + nodeRelease + "/" + file,
        fallbackUrl: "https://nodejs.org/dist/" + nodeRelease + "/" + file,
        checksum,
        path: archive,
        maxBytes: 80 * 1024 * 1024,
        timeout: null,
        resumeInterrupted: true,
        progress: (downloadedBytes, totalBytes) =>
          report?.({ phase: "downloading", downloadedBytes, totalBytes }) ?? Effect.void,
      }).pipe(
        Effect.catchTags({
          AgentDownloadError: (e) =>
            Effect.fail(
              e.reason === "network"
                ? problem("network_timeout", "Could not download Node.js.")
                : problem("checksum", "Node.js archive integrity check failed."),
            ),
        }),
      );
      yield* report?.({ phase: "extracting", downloadedBytes: 0, totalBytes: null }) ?? Effect.void;
      // Windows can read long files, but npm starts cmd.exe with each dependency as
      // its working directory. Keep that directory below MAX_PATH for dsh's postinstall.
      const helper = path.join(staging, "dsh/node_modules/@deepseek-ai/dsh-subprocess-local");
      const unpack =
        windows && helper.length >= 260
          ? path.resolve(
              yield* fs.makeTempDirectoryScoped({ directory: path.join(home, ".vibeboss") }),
            )
          : staging;
      const extractTar = Effect.gen(function* () {
        const tar = yield* spawner.spawn(
          ChildProcess.make(
            cliArchiveTarCommand(platform, env),
            ["-xf", archive, "-C", staging, "--strip-components", "1"],
            {
              env,
              extendEnv: false,
              stdin: "ignore",
              stdout: "ignore",
            },
          ),
        );
        const [code, output] = yield* Effect.all(
          [tar.exitCode, collectUint8StreamText({ stream: tar.stderr, maxBytes: 4096 })],
          { concurrency: "unbounded" },
        );
        if (Number(code) !== 0)
          return yield* Effect.fail(
            /ENOSPC|no space left|disk full/iu.test(output.text)
              ? problem("disk_full", "Insufficient disk space.")
              : problem("missing_executable", "Node.js could not be extracted."),
          );
      });
      yield* (
        windows
          ? extractWindowsNode(archive, unpack, release + "/").pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            )
          : extractTar
      ).pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: "3 minutes",
          orElse: () => Effect.fail(problem("missing_executable", "Node.js extraction timed out.")),
        }),
      );
      yield* fs.remove(archive);
      yield* (
        report?.({ phase: "downloading", downloadedBytes: 0, totalBytes: null }) ?? Effect.void
      );
      const failure = yield* runNpm(paths.files(unpack), env);
      if (failure) {
        if ("requiredNodeVersion" in failure || failure.failureReason === "missing_node_or_npm")
          return yield* Effect.fail(startup);
        return yield* Effect.fail(failure);
      }
      // Publish only after checking the final paths. An interrupted move leaves the old version active.
      if (unpack !== staging) {
        for (const name of yield* fs.readDirectory(unpack)) {
          yield* fs.rename(path.join(unpack, name), path.join(staging, name));
        }
      }
      yield* report?.({ phase: "verifying", downloadedBytes: 0, totalBytes: null }) ?? Effect.void;
      if (!(yield* fs.exists(runtime.script)))
        return yield* Effect.fail(
          problem("missing_executable", "DeepSeek Harness executable was not found."),
        );
      const version = yield* verifyDeepSeek(
        { command: runtime.node, args: [runtime.script, "--version"] },
        env,
        home,
      ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      if (version !== deepSeekVersion) return yield* Effect.fail(startup);
      yield* checkVersion;
      yield* writeFileStringAtomically({
        filePath: paths.active,
        contents: path.basename(staging),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.tap(() =>
          Effect.sync(() => {
            activated = true;
          }),
        ),
        Effect.uninterruptible,
      );
      // A running ACP process can still import modules from the previous release.
      yield* fs.remove(path.join(staging, ".installing"), { force: true }).pipe(Effect.ignore);
      return { executablePath: runtime.script, version };
    },
    withDownloadRoute("deepseek-install"),
    Effect.mapError((error) => {
      if (!PlatformError.isPlatformError(error)) return error;
      if (error.reason._tag === "PermissionDenied")
        return problem("permission_denied", "Could not write installation files.");
      if (/ENOSPC|no space left|disk full/iu.test(error.message))
        return problem("disk_full", "Insufficient disk space.");
      return problem("missing_executable", "Could not prepare the DeepSeek Harness runtime.");
    }),
  );
  return { install, current: paths.current, root: paths.root };
});
