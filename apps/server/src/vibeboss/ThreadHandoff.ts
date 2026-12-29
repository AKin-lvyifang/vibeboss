import * as Context from "effect/Context";

// False stops this machine from starting a move. Linked peers still import and confirm moves:
// closing that too leaves both ends writable. Keep in sync with
// packages/shared/src/vibeboss/ThreadHandoff.ts.
export const VIBEBOSS_THREAD_HANDOFF = Context.Reference<boolean>("vibeboss/ThreadHandoff", {
  defaultValue: () => true,
});
