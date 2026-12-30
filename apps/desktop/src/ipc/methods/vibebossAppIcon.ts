import { VibeBossAppIcon } from "@t3tools/contracts/vibebossAppIcon";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AppIcon from "../../vibeboss/AppIcon.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getVibeBossAppIcon = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.VIBEBOSS_APP_ICON_GET_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(VibeBossAppIcon),
  handler: Effect.fn("desktop.ipc.appIcon.get")(function* () {
    return yield* (yield* AppIcon.AppIcon).get;
  }),
});

export const setVibeBossAppIcon = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.VIBEBOSS_APP_ICON_SET_CHANNEL,
  payload: Schema.NullOr(VibeBossAppIcon),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.appIcon.set")(function* (value) {
    yield* (yield* AppIcon.AppIcon).set(value);
  }),
});
