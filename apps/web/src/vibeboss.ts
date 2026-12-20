// VibeBoss product choices layered on top of T3 Code. Keep fork-specific switches here so
// upstream merges touch as few files as possible.

export {
  VIBEBOSS_HIDDEN_SETTING_ROWS,
  VIBEBOSS_MOBILE_DOWNLOAD_URL,
} from "@t3tools/shared/VibeBossSettingsVisibility";

/** Settings pages aimed at developers; VibeBoss hides them from navigation and search. */
export const VIBEBOSS_HIDDEN_SETTINGS: ReadonlySet<string> = new Set([
  "/settings/keybindings",
  "/settings/snap-shot",
  "/settings/devices",
  "/settings/secrets",
  "/settings/maintenance",
  // MCP servers every agent gets live in Skills, MCP & plugins instead.
  "/settings/tools",
]);

export { VIBEBOSS_THREAD_HANDOFF } from "@t3tools/shared/VibeBossThreadHandoff";

/** T3's anonymous usage analytics report to T3's servers; VibeBoss turns them off and hides the notices. */
export const VIBEBOSS_T3_TELEMETRY = false;

/**
 * The sidebar update button only covers VibeBoss itself. Agent CLIs update from their own rows in
 * Settings > Providers, so the sidebar neither checks nor prompts for them.
 */
export const VIBEBOSS_SIDEBAR_APP_UPDATES_ONLY = true;
