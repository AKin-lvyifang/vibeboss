import { DesktopCommunityCommand, CommunityReply } from "@t3tools/contracts/vibebossCommunity";
import * as Effect from "effect/Effect";
import * as MobileAccess from "../../vibeboss/MobileAccess.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const community = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.COMMUNITY_CHANNEL,
  payload: DesktopCommunityCommand,
  result: CommunityReply,
  handler: Effect.fn("desktop.ipc.community")(function* (command) {
    return yield* (yield* MobileAccess.MobileAccess).community(command);
  }),
});
