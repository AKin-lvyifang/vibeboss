// VibeBoss product choices layered on top of T3 Code. Keep fork-specific switches here so
// upstream merges touch as few files as possible.

export {
  VIBEBOSS_HIDDEN_SETTINGS,
  VIBEBOSS_HIDDEN_SETTING_ROWS,
  VIBEBOSS_MOBILE_DOWNLOAD_URL,
  VIBEBOSS_WRAPPED,
} from "@t3tools/shared/VibeBossSettingsVisibility";

export { VIBEBOSS_THREAD_HANDOFF } from "@t3tools/shared/VibeBossThreadHandoff";

/** Keep links in messages readable, but hide the dedicated thread and prompt copy actions. */
export const VIBEBOSS_THREAD_LINK_COPY: boolean = false;
export const VIBEBOSS_PROMPT_LINK_COPY = false;

/** T3's anonymous usage analytics report to T3's servers; VibeBoss turns them off and hides the notices. */
export const VIBEBOSS_T3_TELEMETRY = false;

/**
 * The sidebar update button only covers VibeBoss itself. Agent CLIs update from their own rows in
 * Settings > Providers, so the sidebar neither checks nor prompts for them.
 */
export const VIBEBOSS_SIDEBAR_APP_UPDATES_ONLY = true;

/** Keep navigation visible when the desktop-width thread sidebar is collapsed. */
export const VIBEBOSS_RAIL = true;
