import { VibeBossNoticesResult } from "@t3tools/contracts/vibebossNotices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { fetchNotices } from "../../vibeboss/Notices.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getVibeBossNotices = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.VIBEBOSS_NOTICES_GET_CHANNEL,
  payload: Schema.Void,
  result: VibeBossNoticesResult,
  handler: Effect.fn("desktop.ipc.getVibeBossNotices")(function* () {
    const host = yield* DesktopEnvironment.DesktopEnvironment;
    const env = yield* HostProcess.Environment;
    return yield* fetchNotices(host, env.VIBEBOSS_NOTICES_URL);
  }),
});
