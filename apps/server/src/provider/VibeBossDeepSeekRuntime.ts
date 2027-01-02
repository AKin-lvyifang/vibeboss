import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import { isProcessAlive } from "../serverRuntimeState.ts";
import { vendorPackageDirectory } from "@t3tools/shared/vendorCliInstall";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const releaseName = /^v-[a-zA-Z0-9]{6}$/u;
export const makeDeepSeekPaths = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const windows = platform === "win32";
  // Only the server's home owns managed executables. Never follow an instance's HOME override.
  const root = vendorPackageDirectory("deepseek", { platform, home, env: {} });
  const active = path.join(root, "active");
  const files = (prefix: string) => {
    const modules = path.join(prefix, windows ? "" : "lib", "node_modules");
    const bin = windows ? prefix : path.join(prefix, "bin");
    const dir = path.join(prefix, "dsh", "node_modules", "@deepseek-ai", "dsh");
    return {
      prefix,
      bin,
      node: path.join(bin, windows ? "node.exe" : "node"),
      npm: path.join(modules, "npm/bin/npm-cli.js"),
      script: path.join(dir, "lib/bin.js"),
      manifest: path.join(dir, "package.json"),
    };
  };
  const current = Effect.gen(function* () {
    if (platform !== "darwin" && !windows) return undefined;
    const name = yield* fs.readFileString(active).pipe(Effect.orElseSucceed(() => ""));
    if (!releaseName.test(name)) return undefined;
    const runtime = files(path.join(root, name));
    return (yield* fs.exists(runtime.node)) && (yield* fs.exists(runtime.script))
      ? runtime
      : undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));
  return { root, active, files, current };
});

// Snapshot only executable names. A previous server or a separate dsh web session can still
// have a release open. An incomplete listing must never authorize removal.
export const pruneDeepSeekReleases = Effect.fn("DeepSeek.pruneReleases")(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform !== "win32" && platform !== "darwin") return;
  const { root, active } = yield* makeDeepSeekPaths;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs.readDirectory(root);
  const current = fs.readFileString(active).pipe(
    Effect.catchIf(
      (e) => e.reason._tag === "NotFound",
      () => Effect.succeed(""),
    ),
  );
  const initial = yield* current;
  const candidates = names.filter((n) => releaseName.test(n) && n !== initial);
  if (
    !candidates.length ||
    (initial && !releaseName.test(initial)) ||
    (yield* Effect.isSuccess(fs.readLink(root)))
  )
    return;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const command =
    platform === "win32"
      ? ChildProcess.make(
          windowsPowerShellPath(yield* HostProcess.Environment),
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object { if (-not $_.ExecutablePath) { throw 'No image path' }; $_.ExecutablePath }; 'complete'`,
          ],
          { stdin: "ignore", stderr: "ignore" },
        )
      : ChildProcess.make("/bin/sh", ["-c", "/bin/ps -xww -o comm= && echo complete"], {
          stdin: "ignore",
          stderr: "ignore",
        });
  const output = yield* spawner.string(command).pipe(Effect.timeout("5 seconds"));
  if (!output.trimEnd().endsWith("complete")) return;
  const running = output.normalize().toLowerCase();
  const realRoot = yield* fs.realPath(root);
  for (const name of candidates) {
    const dir = path.join(root, name);
    if (
      [dir, path.join(realRoot, name)].some((prefix) =>
        running.includes(prefix.normalize().toLowerCase() + path.sep),
      )
    )
      continue;
    const pid = yield* fs.readFileString(path.join(dir, ".installing")).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(""),
      ),
    );
    if (pid && isProcessAlive(Number(pid))) continue;
    if ((yield* current) === name) continue;
    yield* fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore);
  }
}, Effect.ignore);
