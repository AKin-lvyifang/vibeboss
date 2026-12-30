import type { LocalNodeLaunch } from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expandLocalCommandPath } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

// The launcher DeepSeek Harness for Windows ships (apps/desktop/cli/dsh.cmd). It runs the app
// itself as Node, because only Electron can read the script inside app.asar.
const LAUNCHER_RUN =
  /^"%~dp0([^"%]+\.exe)" --expose-internals "%~dp0([^"%]+[\\/]@deepseek-ai[\\/]dsh-desktop-host[\\/]lib[\\/]cli\.js)" %\*$/imu;

/** What the desktop app's own `dsh.cmd` starts, for launching without a shell. */
const deepSeekDesktopLaunch = Effect.fn("DeepSeekDesktop.launch")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  launcher: string,
): Effect.fn.Return<LocalNodeLaunch | undefined> {
  if (path.basename(launcher).toLowerCase() !== "dsh.cmd") return undefined;
  const text = yield* fs.readFileString(launcher).pipe(Effect.orElseSucceed(() => ""));
  const run = LAUNCHER_RUN.exec(text.replaceAll("\r", ""));
  if (!run) return undefined;
  const target = (relative: string) =>
    path.resolve(path.dirname(launcher), ...relative.split(/[\\/]/u));
  const node = target(run[1]!);
  const script = target(run[2]!);
  // The script sits inside the archive, so only the archive itself can be checked.
  const archive = /^(.*?\.asar)[\\/]/iu.exec(script)?.[1] ?? script;
  for (const file of [node, archive])
    if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return undefined;
  return {
    node,
    args: ["--expose-internals", script],
    env: { ELECTRON_RUN_AS_NODE: "1" },
  };
});

export const makeDesktopLaunch = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  return Effect.fn("DeepSeekDesktop.resolveLocalLaunch")(function* (
    executable: string,
    command: string | undefined,
    environment: NodeJS.ProcessEnv,
  ): Effect.fn.Return<LocalNodeLaunch | undefined> {
    if (platform !== "win32") return undefined;
    if (command !== undefined)
      return yield* deepSeekDesktopLaunch(fileSystem, path, path.resolve(command));
    // The Windows desktop app bundles both Node and dsh without adding them to PATH.
    if (executable !== "dsh") return undefined;
    const resources = expandLocalCommandPath(
      "%LOCALAPPDATA%/Programs/DeepSeek Harness/resources",
      environment,
      platform,
      homeDirectory,
      path,
    );
    if (!path.isAbsolute(resources)) return undefined;
    const desktop = yield* deepSeekDesktopLaunch(
      fileSystem,
      path,
      path.join(resources, "runtime", "cli", "bin", "dsh.cmd"),
    );
    if (desktop !== undefined) return desktop;
    // Installations whose app.asar was unpacked have no such launcher target.
    const node = path.join(
      resources,
      "runtime",
      "primary-runtime",
      "dependencies",
      "node",
      "bin",
      "node.exe",
    );
    const script = path.join(
      resources,
      "app",
      "dsh",
      "node_modules",
      "@deepseek-ai",
      "dsh",
      "lib",
      "bin.js",
    );
    for (const file of [node, script]) {
      const info = yield* fileSystem.stat(file).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File") return undefined;
    }
    return { node, args: [script] };
  });
});
