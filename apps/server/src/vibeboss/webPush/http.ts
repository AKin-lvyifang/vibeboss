import { AuthOrchestrationReadScope, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { failEnvironmentInternal, requireEnvironmentScope } from "../../auth/http.ts";
import * as WebPush from "./WebPush.ts";

const failure = () => failEnvironmentInternal("web_push_failed");

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "webPush",
  Effect.fnUntraced(function* (handlers) {
    const push = yield* WebPush.WebPush;
    const current = requireEnvironmentScope(AuthOrchestrationReadScope);
    return handlers
      .handle("config", () => current.pipe(Effect.andThen(push.config.pipe(Effect.catch(failure)))))
      .handle("status", ({ payload }) =>
        current.pipe(
          Effect.map(({ sessionId }) => ({
            registered: push.registered(sessionId, payload.endpoint),
          })),
        ),
      )
      .handle("subscribe", ({ payload }) =>
        current.pipe(
          Effect.flatMap(({ sessionId }) =>
            push
              .subscribe(sessionId, payload)
              .pipe(Effect.catch(failure), Effect.as({ registered: true as const })),
          ),
        ),
      )
      .handle("unsubscribe", ({ payload }) =>
        current.pipe(
          Effect.flatMap(({ sessionId }) =>
            push
              .unsubscribe(sessionId, payload.endpoint)
              .pipe(Effect.catch(failure), Effect.as({ registered: false as const })),
          ),
        ),
      )
      .handle("test", ({ payload }) =>
        current.pipe(
          Effect.flatMap(({ sessionId }) =>
            push.test(sessionId, payload.endpoint).pipe(Effect.map((accepted) => ({ accepted }))),
          ),
        ),
      );
  }),
);
