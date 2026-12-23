import * as Context from "effect/Context";

// VibeBoss already provides preview tools. Avoid loading a second browser tool set
// in every Claude session just because the extension is installed. Manual --chrome still works.
export const VIBEBOSS_CLAUDE_IN_CHROME_AUTO = Context.Reference<boolean>(
  "vibeboss/ClaudeInChromeAuto",
  {
    defaultValue: () => false,
  },
);
