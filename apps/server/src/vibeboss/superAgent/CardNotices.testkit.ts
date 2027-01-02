import * as Effect from "effect/Effect";
import type { Actions, Ports } from "../taskCards/TaskCardActions.ts";
import type { Store } from "../taskCards/TaskCardStore.ts";
import * as CardNotices from "./CardNotices.ts";
import { threadId } from "./Identity.ts";

/** Sends real notices to a Super Agent hosted on this computer, without linking another one. */
export const hostHere = Effect.fn("CardNotices.hostHere")(function* (
  store: Store,
  io: Ports,
  actions: Actions,
) {
  const { environmentId } = io;
  const notices = yield* CardNotices.make(
    {
      store,
      local: { environmentId, label: Effect.succeed("Mac") },
      agent: { state: Effect.succeed({ host: { environmentId, epoch: 1 }, threadId }) },
    } as unknown as Parameters<typeof CardNotices.make>[0],
    actions,
  );
  io.notifyHost = notices.deliver(undefined).pipe(Effect.orDie);
});
