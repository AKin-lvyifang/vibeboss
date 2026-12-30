import type * as Electron from "electron";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

import { encodePngIco, WINDOWS_ICON_SIZES } from "../../../../scripts/lib/icon-export.ts";

export function makeWindowsIcon(pngAtSize: (size: number) => Buffer): Buffer {
  return encodePngIco(WINDOWS_ICON_SIZES.map((size) => ({ size, contents: pngAtSize(size) })));
}

const windowsPath = (path: string) => path.replaceAll("/", "\\").toLowerCase();

export const syncWindowsShortcuts = Effect.fn("desktop.appIcon.syncShortcuts")(function* (input: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly shell: {
    readShortcutLink(path: string): Electron.ShortcutDetails;
    writeShortcutLink(
      path: string,
      operation: "update",
      details: Electron.ShortcutDetails,
    ): boolean;
  };
  readonly desktop: string;
  readonly appData: string;
  readonly directory: string;
  readonly exe: string;
  readonly icon: string | null;
}) {
  const { fs, path, shell, desktop, appData, directory, exe, icon } = input;
  const desired = icon ?? exe;
  const windows = path.join(appData, "Microsoft", "Windows");
  const folders = [
    { root: desktop, recursive: false },
    { root: path.join(windows, "Start Menu", "Programs"), recursive: true },
    {
      root: path.join(
        appData,
        "Microsoft",
        "Internet Explorer",
        "Quick Launch",
        "User Pinned",
        "TaskBar",
      ),
      recursive: false,
    },
  ];
  let safeToRemoveOldIcons = true;
  for (const { root, recursive } of folders) {
    const entries = yield* fs.readDirectory(root, { recursive }).pipe(
      Effect.catch((error) => {
        if (error.reason._tag === "NotFound") return Effect.succeed([]);
        safeToRemoveOldIcons = false;
        return Effect.logWarning("Could not read the shortcut folder", root).pipe(Effect.as([]));
      }),
    );
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith(".lnk")) continue;
      const link = path.join(root, entry);
      // Shell APIs are synchronous. Let pending window events run between links.
      yield* Effect.yieldNow;
      const ok = yield* Effect.try({
        try: () => {
          const shortcut = shell.readShortcutLink(link);
          if (windowsPath(shortcut.target) !== windowsPath(exe)) return true;
          if (
            windowsPath(shortcut.icon || shortcut.target) === windowsPath(desired) &&
            (shortcut.iconIndex ?? 0) === 0
          )
            return true;
          return shell.writeShortcutLink(link, "update", {
            target: shortcut.target,
            icon: desired,
            iconIndex: 0,
          });
        },
        catch: (cause) => ({ link, cause }),
      }).pipe(Effect.orElseSucceed(() => false));
      if (ok) continue;
      // An unreadable link may still reference the last icon.
      safeToRemoveOldIcons = false;
      yield* Effect.logWarning("Could not read or update a shortcut", link);
    }
  }

  if (!safeToRemoveOldIcons) return;
  for (const file of yield* fs.readDirectory(directory)) {
    if (!/^icon-[a-f0-9]{64}\.ico$/.test(file)) continue;
    const candidate = path.join(directory, file);
    if (candidate !== icon) yield* fs.remove(candidate, { force: true });
  }
});
