import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

// The dedicated project and its active thread are registered in the next step.
export const IsSuperAgent = Context.Reference<
  (id: { threadId?: string; projectId?: string }) => Effect.Effect<boolean>
>("vibeboss/superAgent/IsSuperAgent", { defaultValue: () => () => Effect.succeed(false) });
