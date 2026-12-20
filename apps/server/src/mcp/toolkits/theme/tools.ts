import {
  DefaultThemePreference,
  EnvironmentThemeFile,
  EnvironmentThemeId,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { VIBEBOSS_SIDEBAR_ROW_LAYOUT } from "@t3tools/shared/VibeBossSidebarRowLayout";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as EnvironmentTheme from "../../../environmentTheme.ts";
import { SidebarRowLayout, withSidebarRowLayout } from "../../../vibeboss/sidebarRowLayout.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const Appearance = Schema.Literals(["light", "dark", "system"]);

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
    ? "Read KevinHarness's own themes, sidebar row layout, and the guide to change them: color roles, CSS selectors, row items. Call before `t3_theme_set`."
    : "Read KevinHarness's own themes and the guide to restyle it: color roles and CSS selectors. Call before `t3_theme_set`.",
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
  description: `Restyle VibeBoss itself, only when the user asks. With \`theme\`, publish it as \`themeId\` (same id updates it) and switch this server's web app and this machine's desktop app to it, not remote desktop apps. Without \`theme\`, switch to a built-in or published \`themeId\`. \`appearance\` sets light, dark, or system mode.${VIBEBOSS_SIDEBAR_ROW_LAYOUT ? " `sidebarRowLayout` arranges thread rows in the sidebar and mobile list; see `t3_theme_read`'s guide." : ""} Live full-access or default caller thread only.`,
  parameters: withSidebarRowLayout(
    {
      themeId: Schema.optionalKey(EnvironmentThemeId),
      theme: Schema.optionalKey(EnvironmentThemeFile),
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
