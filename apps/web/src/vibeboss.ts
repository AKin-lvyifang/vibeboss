// VibeBoss product choices layered on top of T3 Code. Keep fork-specific switches here so
// upstream merges touch as few files as possible.

import { VIBEBOSS_SIDEBAR_ROW_LAYOUT } from "@t3tools/shared/VibeBossSidebarRowLayout";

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

export const VIBEBOSS_MOBILE_DOWNLOAD_URL: string = "";

/** Setting rows VibeBoss has no use for (switches all off by default); hidden from the page and search. */
export const VIBEBOSS_HIDDEN_SETTING_ROWS: ReadonlySet<string> = new Set([
  "guest-links",
  "privacy-policy",
  "telemetry-export",
  "simlock-hosts",
  "agent-feedback",
  "cli-command",
  ...(!VIBEBOSS_MOBILE_DOWNLOAD_URL ? ["mobile-app"] : []),
  "workflows-beta",
  "workflow-skipped-runs",
  // Rows keep VibeBoss's own layout; the upstream row editor stays out of the way.
  ...(VIBEBOSS_SIDEBAR_ROW_LAYOUT ? [] : ["sidebar-row-layout"]),
]);

/** First run opens agent setup directly. Connect remains available in Settings. */
export const VIBEBOSS_WELCOME_T3_CONNECT = false;

/** Moving a thread to another linked machine; VibeBoss runs on one computer, so the menu item is hidden. */
export const VIBEBOSS_THREAD_HANDOFF = false;

/** T3's anonymous usage analytics report to T3's servers; VibeBoss turns them off and hides the notices. */
export const VIBEBOSS_T3_TELEMETRY = false;

/**
 * The sidebar update button only covers VibeBoss itself. Agent CLIs update from their own rows in
 * Settings > Providers, so the sidebar neither checks nor prompts for them.
 */
export const VIBEBOSS_SIDEBAR_APP_UPDATES_ONLY = true;
