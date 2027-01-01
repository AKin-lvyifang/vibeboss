import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { EnvironmentThemeFile, EnvironmentThemeId } from "@t3tools/contracts/server";
import { DefaultThemePreference } from "@t3tools/contracts/settings";
import { ThemeChatStyle } from "@t3tools/contracts/vibebossChatAppearance";
import { VIBEBOSS_SIDEBAR_ROW_LAYOUT } from "@t3tools/shared/VibeBossSidebarRowLayout";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as EnvironmentTheme from "../../../environmentTheme.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { SidebarRowLayout, withSidebarRowLayout } from "../../../vibeboss/sidebarRowLayout.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Appearance = Schema.Literals(["light", "dark", "system"]);

// Keep chat fields in the on-demand theme guide. Every thread receives the input schema.
const ThemeInput = Schema.Struct({
  ...EnvironmentThemeFile.fields,
  chat: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.decodeTo(ThemeChatStyle)),
  ),
});

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    EnvironmentTheme.EnvironmentThemeService,
    ThreadCommandExecutor.ThreadCommandExecutor,
  ],
};

const ThemeReadTool = Tool.make("t3_theme_read", {
  ...shared,
  description: VIBEBOSS_SIDEBAR_ROW_LAYOUT
    ? "Read VibeBoss's own themes, sidebar row layout, and the guide to change them: color roles, chat styles, CSS selectors, row items. Call before `t3_theme_set`."
    : "Read VibeBoss's own themes and the guide to restyle it: color roles, chat styles and CSS selectors. Call before `t3_theme_set`.",
  parameters: Schema.Struct({
    themeId: Schema.optionalKey(
      EnvironmentThemeId.annotate({ description: "Also return this published theme's file." }),
    ),
  }),
  success: withSidebarRowLayout(
    {
      current: DefaultThemePreference,
      builtIn: Schema.Array(Schema.String),
      published: Schema.Array(
        Schema.Struct({
          id: EnvironmentThemeId,
          name: Schema.String,
          hasCss: Schema.Boolean,
          hasBackground: Schema.Boolean,
        }),
      ),
      theme: Schema.optionalKey(EnvironmentThemeFile),
      themesDir: Schema.String,
      guide: Schema.String,
    },
    SidebarRowLayout,
  ),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ThemeSetTool = Tool.make("t3_theme_set", {
  ...shared,
  description: `Restyle VibeBoss only when the user asks. \`themeId\` selects a built-in or published theme for this server's web app and local desktop only. Include \`theme\` to publish or update it under that ID. \`appearance\` sets the mode.${VIBEBOSS_SIDEBAR_ROW_LAYOUT ? " `sidebarRowLayout` arranges thread rows in the sidebar and mobile list; see `t3_theme_read`'s guide." : ""} Live full-access or default caller thread only.`,
  parameters: withSidebarRowLayout(
    {
      themeId: Schema.optionalKey(EnvironmentThemeId),
      theme: Schema.optionalKey(ThemeInput),
      appearance: Schema.optionalKey(Appearance),
    },
    Schema.optionalKey(SidebarRowLayout),
  ),
  success: Schema.Struct({
    themeId: Schema.optionalKey(EnvironmentThemeId),
    appearance: Schema.optionalKey(Appearance),
    published: Schema.Boolean,
  }),
}).annotate(Tool.Destructive, true);

export const ThemeToolkit = Toolkit.make(ThemeReadTool, ThemeSetTool);
