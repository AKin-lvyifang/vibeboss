import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

export interface LocalNodeLaunch {
  readonly node: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>>;
}

// The launcher DeepSeek Harness for Windows ships (apps/desktop/cli/dsh.cmd). It runs the app
// itself as Node, because only Electron can read the script inside app.asar.
const LAUNCHER_RUN =
  /^"%~dp0([^"%]+\.exe)" --expose-internals "%~dp0([^"%]+[\\/]@deepseek-ai[\\/]dsh-desktop-host[\\/]lib[\\/]cli\.js)" %\*$/imu;

/** What the desktop app's own `dsh.cmd` starts, for launching without a shell. */
export const deepSeekDesktopLaunch = Effect.fn("DeepSeekDesktop.launch")(function* (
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
