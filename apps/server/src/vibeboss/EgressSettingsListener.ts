import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";

type Apply = (settings: ServerSettings) => Effect.Effect<void>;
let apply: Apply | undefined;
export const installEgressListener = (listener: Apply | undefined) => {
  apply = listener;
};
export const applyEgressSettings = (settings: ServerSettings, publish = Effect.void) =>
  apply ? apply(settings).pipe(Effect.andThen(publish)) : publish;
