import * as Context from "effect/Context";

// The user explicitly chose the recipient of their full global declarations.
export const requireSelectedModel = Context.Reference<boolean>("vibeboss/requireSelectedModel", {
  defaultValue: () => false,
});
