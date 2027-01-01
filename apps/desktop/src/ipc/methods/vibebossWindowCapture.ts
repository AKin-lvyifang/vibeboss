import { VibeBossWindowCaptureInput } from "@t3tools/contracts/vibebossWindowCapture";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

class WindowCaptureError extends Schema.TaggedError<WindowCaptureError>()("WindowCaptureError", {
  cause: Schema.Defect(),
}) {
  override get message() {
    return "Could not take a picture of the window.";
  }
}

/** A PNG of what one of the app's own windows shows in an area, or null once it is gone. */
export const captureVibeBossWindow = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.VIBEBOSS_WINDOW_CAPTURE_CHANNEL,
  payload: VibeBossWindowCaptureInput,
  result: Schema.NullOr(Schema.Uint8Array),
  handler: Effect.fn("desktop.ipc.windowCapture")(function* ({ area, threadPopoutName }) {
    const target =
      threadPopoutName === undefined
        ? yield* (yield* ElectronWindow.ElectronWindow).main
        : yield* (yield* DesktopWindow.DesktopWindow).threadPopout(threadPopoutName);
    if (Option.isNone(target) || target.value.isDestroyed()) return null;
    const { webContents } = target.value;
    return yield* Effect.tryPromise({
      try: async () => {
        // The page measures in its own zoomed pixels, the window in unzoomed ones.
        const zoom = webContents.getZoomFactor();
        const left = Math.round(area.x * zoom);
        const top = Math.round(area.y * zoom);
        const image = await webContents.capturePage({
          x: left,
          y: top,
          width: Math.round((area.x + area.width) * zoom) - left,
          height: Math.round((area.y + area.height) * zoom) - top,
        });
        return image.isEmpty() ? null : new Uint8Array(image.toPNG());
      },
      catch: (cause) => new WindowCaptureError({ cause }),
    });
  }),
});
