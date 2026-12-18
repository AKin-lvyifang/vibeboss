import { VibeBossMobileAccessCommand, VibeBossMobileAccessState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as MobileAccess from "../../vibeboss/MobileAccess.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const mobileAccess = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.MOBILE_ACCESS_CHANNEL,
  payload: VibeBossMobileAccessCommand,
  result: VibeBossMobileAccessState,
  handler: Effect.fn("desktop.ipc.mobileAccess")(function* (command) {
    return yield* (yield* MobileAccess.MobileAccess).execute(command);
  }),
});
