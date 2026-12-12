import * as Context from "effect/Context";

// Initiating a move only. Linked peers can still import and confirm moves.
// Keep in sync with apps/web/src/vibeboss.ts. Only the upstream move tests opt in.
export const VIBEBOSS_THREAD_HANDOFF = Context.Reference<boolean>("vibeboss/ThreadHandoff", {
  defaultValue: () => false,
});
