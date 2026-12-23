import { beijingActivityDay, type OrchestrationV2Command } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { HttpServerRequest } from "effect/http";
import { inferDeviceType } from "../auth/utils.ts";
import type { makeMobileIngress } from "./MobileIngress.ts";

export function makeDailyActivity() {
  let connected = 0;
  let day = "";
  let used = false;
  let phone = false;

  const today = Effect.gen(function* () {
    const date = beijingActivityDay(yield* Clock.currentTimeMillis);
    if (day !== date) {
      day = date;
      used = false;
      phone = connected > 0;
    }
  });
  const markUsed = Effect.gen(function* () {
    yield* today;
    used = true;
  });

  return {
    take: today.pipe(
      Effect.map(() => {
        const pending = { day, used, phone };
        used = false;
        phone = false;
        return pending;
      }),
    ),
    dispatch(command: OrchestrationV2Command, replayed: boolean | undefined) {
      return !replayed &&
        command.type === "message.dispatch" &&
        command.createdBy === "user" &&
        (command.creationSource === "web" || command.creationSource === "mobile") &&
        !command.scheduledTaskId &&
        !command.senderThreadId &&
        !command.linkedSender &&
        !command.delegatedCompletion &&
        !command.notification &&
        !command.idleCompaction &&
        !command.restartContinuationOfRunId &&
        !command.usageLimitContinuationOfRunId &&
        !command.usageLimitRecoveryRequestId
        ? markUsed
        : Effect.void;
    },
    launch(hasMessage: boolean, resumed: boolean, source: string | undefined) {
      return hasMessage && !resumed && (!source || source === "web" || source === "mobile")
        ? markUsed
        : Effect.void;
    },
    connect(
      request: HttpServerRequest.HttpServerRequest,
      route?: ReturnType<typeof makeMobileIngress>,
    ) {
      if (
        !route?.acceptsFree(request) ||
        inferDeviceType(request.headers["user-agent"]) !== "mobile"
      )
        return Effect.void;
      return Effect.acquireRelease(
        Effect.gen(function* () {
          yield* today;
          connected++;
          phone = true;
        }),
        () =>
          Effect.gen(function* () {
            // A disconnect can be the first event after midnight, before the desktop reads.
            yield* today;
            connected--;
          }),
      );
    },
  };
}
