import { VibeBossAppIcon } from "@t3tools/contracts/vibebossAppIcon";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Electron from "electron";
import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import { JXA_STDIN_ARGS } from "../electron/MacJxa.ts";
import { makeWindowsIcon, syncWindowsShortcuts } from "./AppIconWindows.ts";

class AppIconError extends Schema.TaggedError<AppIconError>()("AppIconError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export class AppIcon extends Context.Service<
  AppIcon,
  {
    readonly get: Effect.Effect<VibeBossAppIcon | null, AppIconError>;
    readonly set: (value: VibeBossAppIcon | null) => Effect.Effect<void, AppIconError>;
    readonly start: Effect.Effect<void, never, Scope.Scope>;
    readonly connectTray: (tray: Electron.Tray | null) => void;
  }
>()("@t3tools/desktop/vibeboss/AppIcon") {}

const stored = Schema.fromJsonString(Schema.NullOr(VibeBossAppIcon));
const invalid = new AppIconError({ message: "Invalid application icon" });

function decodeDataUrl(value: string, prefix: RegExp, limit: number) {
  const match = prefix.exec(value);
  if (!match) return null;
  const data = value.slice(match[0].length);
  if (!data || data.length > 4 * Math.ceil(limit / 3)) return null;
  const bytes = Buffer.from(data, "base64");
  return bytes.length <= limit && bytes.toString("base64") === data ? bytes : null;
}

const decode = Effect.fn("desktop.appIcon.decode")(function* (value: VibeBossAppIcon | null) {
  if (value === null) return null;
  if (!decodeDataUrl(value.source, /^data:image\/[a-z0-9.+-]+;base64,/i, 2 * 1024 * 1024)) {
    return yield* invalid;
  }
  const png = decodeDataUrl(value.icon, /^data:image\/png;base64,/i, 6 * 1024 * 1024);
  if (!png || !png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    return yield* invalid;
  }
  const header = readImageDimensions(png);
  if (header?.width !== 1024 || header.height !== 1024) return yield* invalid;
  const image = Electron.nativeImage.createFromBuffer(png);
  const size = image.getSize();
  if (image.isEmpty() || size.width !== 1024 || size.height !== 1024) return yield* invalid;
  return { png, image };
});

const macScript = `
ObjC.import("AppKit")
function run(argv) {
  // $() bridges to Objective-C nil. JavaScript null becomes NSNull, which AppKit treats as an image.
  const image = argv.length > 1 ? $.NSImage.alloc.initWithContentsOfFile(argv[1]) : $()
  if (argv.length > 1 && (!image || image.isNil())) return false
  return $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, argv[0], 0)
}
`;

/** @public */
export const make = Effect.gen(function* () {
  const env = yield* DesktopEnvironment.DesktopEnvironment;
  const state = yield* DesktopState.DesktopState;
  const assets = yield* DesktopAssets.DesktopAssets;
  const app = yield* ElectronApp.ElectronApp;
  const fs = yield* FileSystem.FileSystem;
  const digest = yield* Digest.Digest;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const { path, platform } = env;
  const directory = path.join(env.stateDir, "vibeboss-app-icon");
  const saved = path.join(directory, "icon.json");
  const supported = platform === "win32" || platform === "darwin";
  let windowIcon: string | null = null;
  let tray: Electron.Tray | null = null;

  const get = Effect.gen(function* () {
    if (!supported || !(yield* fs.exists(saved))) return null;
    return yield* Schema.decodeEffect(stored)(yield* fs.readFileString(saved));
  }).pipe(
    Effect.mapError(
      (cause) => new AppIconError({ message: "Could not read application icon", cause }),
    ),
  );

  const writeBundle = Effect.fn("desktop.appIcon.writeBundle")(function* (
    png: Buffer | null,
    startup: boolean,
  ) {
    if (!env.isPackaged) return;
    const bundle = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(Electron.app.getPath("exe"))?.[1];
    if (!bundle) return yield* new AppIconError({ message: "Missing application bundle" });
    if (startup && (yield* fs.exists(path.join(bundle, "Icon\r")))) return;
    const args = [...JXA_STDIN_ARGS, bundle];
    if (png) {
      const file = yield* fs.makeTempFileScoped({ directory, suffix: ".png" });
      yield* fs.writeFile(file, png);
      args.push(file);
    }
    const result = yield* spawner
      .string(
        ChildProcess.make("/usr/bin/osascript", args, {
          stdin: Stream.make(new TextEncoder().encode(macScript)),
          stderr: "ignore",
          forceKillAfter: "1 second",
        }),
      )
      .pipe(Effect.timeout("8 seconds"));
    if (result.trim() !== "true") {
      return yield* new AppIconError({ message: "Could not apply application bundle icon" });
    }
  });

  const setDock = Effect.fn("desktop.appIcon.setDock")(function* (
    image: Electron.NativeImage | null,
  ) {
    const icon =
      image ??
      (env.isPackaged
        ? Electron.nativeImage.createEmpty()
        : Option.getOrThrow((yield* assets.iconPaths).png));
    Electron.app.dock?.setIcon(icon);
  });

  const setWindows = Effect.fn("desktop.appIcon.setWindows")(function* (icon: string | null) {
    const image = icon ?? Option.getOrThrow((yield* assets.iconPaths).ico);
    windowIcon = icon;
    for (const window of Electron.BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.setIcon(image);
    }
    tray?.setImage(image);
  });

  const busy = Effect.gen(function* () {
    return (yield* Ref.get(state.quitting)) || (yield* Ref.get(state.previousInstallPending));
  });

  // The pending JSON and any new ICO live on the same volume as the committed settings.
  const apply = Effect.fn("desktop.appIcon.apply")(
    function* (requested: VibeBossAppIcon | null, startup: boolean) {
      if (yield* busy) {
        if (startup) return;
        return yield* new AppIconError({ message: "Application is exiting or updating" });
      }
      if (!supported) return yield* new AppIconError({ message: "Unsupported application icon" });
      const previous = yield* get;
      const value = startup ? previous : requested;
      if (!value && !previous) return;
      const next = yield* decode(value);
      yield* fs.makeDirectory(directory, { recursive: true });
      const temp = yield* fs.makeTempDirectoryScoped({ directory });
      const pending = path.join(temp, "icon.json");
      if (!startup) yield* fs.writeFileString(pending, yield* Schema.encodeEffect(stored)(value));
      const commit = startup ? Effect.void : fs.rename(pending, saved);

      if (platform === "darwin") {
        yield* writeBundle(next?.png ?? null, startup);
        yield* setDock(next?.image ?? null).pipe(
          Effect.andThen(commit),
          Effect.onError(() =>
            Effect.gen(function* () {
              if (startup) return;
              const old = yield* decode(previous);
              yield* writeBundle(old?.png ?? null, false);
              yield* setDock(old?.image ?? null);
            }).pipe(
              Effect.catchCause(() =>
                Effect.logWarning("Could not restore the previous application icon"),
              ),
            ),
          ),
        );
        return;
      }

      let icon: string | null = null;
      let createdIcon: string | null = null;
      if (next) {
        const hash = Buffer.from(yield* digest.digest(Digest.sha256, next.png)).toString("hex");
        icon = path.join(directory, "icon-" + hash + ".ico");
        if (!(yield* fs.exists(icon))) {
          const ico = makeWindowsIcon((size) =>
            next.image.resize({ width: size, height: size, quality: "best" }).toPNG(),
          );
          const staged = path.join(temp, "icon.ico");
          yield* fs.writeFile(staged, ico);
          yield* fs.rename(staged, icon);
          createdIcon = icon;
        }
      }
      const oldIcon = windowIcon;
      yield* setWindows(icon).pipe(
        Effect.andThen(commit),
        Effect.onError(() =>
          setWindows(oldIcon).pipe(
            Effect.andThen(createdIcon ? fs.remove(createdIcon, { force: true }) : Effect.void),
            Effect.catchCause(() =>
              Effect.logWarning("Could not restore the previous application icon"),
            ),
          ),
        ),
      );
      // Shortcut failures are local to the individual link and never roll back a successful change.
      yield* syncWindowsShortcuts({
        fs,
        path,
        shell: Electron.shell,
        desktop: Electron.app.getPath("desktop"),
        appData: env.appDataDirectory,
        directory,
        exe: Electron.app.getPath("exe"),
        icon,
      }).pipe(
        Effect.catchCause(() => Effect.logWarning("Could not finish application shortcut updates")),
      );
    },
    Effect.scoped,
    state.appIconLock.withPermits(1),
  );

  return AppIcon.of({
    get,
    set: Effect.fn("desktop.appIcon.set")((value) =>
      apply(value, false).pipe(
        Effect.mapError(
          (cause) => new AppIconError({ message: "Could not change application icon", cause }),
        ),
      ),
    ),
    connectTray: (target) => {
      tray = target;
      if (windowIcon) tray?.setImage(windowIcon);
    },
    start: Effect.gen(function* () {
      if (!supported) return;
      if (platform === "win32") {
        yield* app.on(
          "browser-window-created",
          (_event: Electron.Event, window: Electron.BrowserWindow) => {
            if (windowIcon) window.setIcon(windowIcon);
          },
        );
      }
      yield* apply(null, true).pipe(
        Effect.catchCause(() => Effect.logWarning("Could not restore the saved application icon")),
        Effect.forkScoped,
      );
    }),
  });
});

export const layer = Layer.effect(AppIcon, make);
