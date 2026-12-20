import { OrchestratorMcpFailure } from "@t3tools/contracts";
import {
  DEFAULT_STORED_SIDEBAR_ROW_LAYOUT,
  SIDEBAR_ROW_LAYOUT_GUIDE,
  sidebarRowLayoutProblem,
} from "@t3tools/shared/sidebarRowLayout";
import { VIBEBOSS_SIDEBAR_ROW_LAYOUT } from "@t3tools/shared/VibeBossSidebarRowLayout";
import { THEME_GUIDE } from "@t3tools/shared/themeCss";
import { MOBILE_THEME_IDS } from "@t3tools/shared/themePalettes";
import * as Effect from "effect/Effect";
import * as Struct from "effect/Struct";
import * as EnvironmentTheme from "../../../environmentTheme.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { ThemeToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ThemeToolkit, {
  t3_theme_read: McpToolAccess.reads(({ themeId }) =>
    Effect.gen(function* () {
      const themes = yield* EnvironmentTheme.EnvironmentThemeService;
      const {
        current,
        sidebarRowLayout,
        themesDir,
        themes: published,
        theme,
      } = yield* themes.read(themeId).pipe(
        Effect.catchTags({
          EnvironmentThemeRefusedError: (error) =>
            Effect.fail(
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
            ),
          ServerSettingsError: () => Effect.fail(unavailable()),
        }),
      );
      return {
        current,
        // Written out, so an agent moving one item knows where the others are.
        ...(VIBEBOSS_SIDEBAR_ROW_LAYOUT
          ? {
              sidebarRowLayout:
                Object.keys(sidebarRowLayout).length > 0
                  ? sidebarRowLayout
                  : DEFAULT_STORED_SIDEBAR_ROW_LAYOUT,
            }
          : {}),
        builtIn: MOBILE_THEME_IDS,
        published: published.map(({ id, name, css, background }) => ({
          id,
          name,
          hasCss: Boolean(css),
          hasBackground: background !== undefined,
        })),
        ...(theme === undefined ? {} : { theme: Struct.omit(theme, ["id", "background"]) }),
        themesDir,
        guide: VIBEBOSS_SIDEBAR_ROW_LAYOUT
          ? `${THEME_GUIDE}\n\n${SIDEBAR_ROW_LAYOUT_GUIDE}`
          : THEME_GUIDE,
      };
    }),
  ),
  t3_theme_set: McpToolAccess.writesEnvironment((params, check) =>
    Effect.gen(function* () {
      const { themeId, theme, appearance } = params;
      const sidebarRowLayout = "sidebarRowLayout" in params ? params.sidebarRowLayout : undefined;
      if (!VIBEBOSS_SIDEBAR_ROW_LAYOUT && sidebarRowLayout !== undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "KevinHarness has disabled sidebar row layout changes.",
        });
      }
      if (
        (themeId === undefined && theme !== undefined) ||
        (themeId === undefined && appearance === undefined && sidebarRowLayout === undefined)
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: VIBEBOSS_SIDEBAR_ROW_LAYOUT
            ? "Give `themeId`, `appearance`, `sidebarRowLayout`, or several. `theme` needs a `themeId`."
            : "Give `themeId`, `appearance`, or both. `theme` needs a `themeId`.",
        });
      }
      const layoutProblem =
        sidebarRowLayout === undefined ? null : sidebarRowLayoutProblem(sidebarRowLayout);
      if (layoutProblem !== null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `\`sidebarRowLayout\` was not set: ${layoutProblem}`,
        });
      }
      const input =
        themeId === undefined
          ? { appearance, sidebarRowLayout }
          : { themeId, theme, appearance, sidebarRowLayout };
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const themes = yield* EnvironmentTheme.EnvironmentThemeService;
      const set = Effect.gen(function* () {
        // The turn may have ended, or the thread's modes changed, while this waited for the lock.
        yield* check;
        yield* themes.apply(input).pipe(
          Effect.catchTags({
            EnvironmentThemeRefusedError: (error) =>
              Effect.fail(
                new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
              ),
            EnvironmentThemeNotSelectedError: () => Effect.fail(unavailable()),
          }),
        );
        return {
          ...(themeId === undefined ? {} : { themeId }),
          ...(appearance === undefined ? {} : { appearance }),
          published: theme !== undefined,
        };
      });
      return yield* scope.thread === undefined
        ? set
        : executor.withLock(scope.thread.threadId, set);
    }),
  ),
});
