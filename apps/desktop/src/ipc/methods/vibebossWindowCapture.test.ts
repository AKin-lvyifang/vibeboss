import { assert, it } from "@effect/vitest";
import type * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import { captureVibeBossWindow } from "./vibebossWindowCapture.ts";

const windowShowing = (byte: number, zoom: number) => {
  const capturePage = vi.fn(async () => ({
    isEmpty: () => false,
    toPNG: () => Buffer.from([byte]),
  }));
  const webContents = { getZoomFactor: () => zoom, capturePage };
  const window = { isDestroyed: () => false, webContents } as unknown as Electron.BrowserWindow;
  return { window, capturePage };
};

it.effect("pictures an area of the main window or a pop-out in unzoomed pixels", () => {
  const main = windowShowing(1, 1.25);
  const popout = windowShowing(2, 1);
  const area = { x: 100, y: 40.4, width: 300, height: 200 };
  return Effect.gen(function* () {
    assert.deepEqual(yield* captureVibeBossWindow.handler({ area }), new Uint8Array([1]));
    assert.deepEqual(main.capturePage.mock.calls as unknown, [
      [{ x: 125, y: 51, width: 375, height: 250 }],
    ]);
    const request = { area, threadPopoutName: "thread-1" };
    assert.deepEqual(yield* captureVibeBossWindow.handler(request), new Uint8Array([2]));
    assert.deepEqual(popout.capturePage.mock.calls as unknown, [
      [{ x: 100, y: 40, width: 300, height: 200 }],
    ]);
    assert.isNull(yield* captureVibeBossWindow.handler({ area, threadPopoutName: "closed" }));
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(ElectronWindow.ElectronWindow, {
          main: Effect.succeedSome(main.window),
        } as ElectronWindow.ElectronWindow["Service"]),
        Layer.succeed(DesktopWindow.DesktopWindow, {
          threadPopout: (name: string) =>
            Effect.succeed(name === "thread-1" ? Option.some(popout.window) : Option.none()),
        } as DesktopWindow.DesktopWindow["Service"]),
      ),
    ),
  );
});
