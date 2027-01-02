import { VIBEBOSS_SIDEBAR_ROW_LAYOUT } from "./SidebarRowLayout.ts";

export const VIBEBOSS_MOBILE_DOWNLOAD_URL: string = "";

/** Setting rows VibeBoss has no use for; hidden from the page and search. */
export const VIBEBOSS_HIDDEN_SETTING_ROWS: ReadonlySet<string> = new Set([
  "working-shelf",
  "guest-links",
  "shared-threads",
  "host-request-notifications",
  "phone-alert-hold",
  "fold-background-updates",
  "privacy-policy",
  "telemetry",
  "telemetry-export",
  "simlock-hosts",
  "connect-device-approval",
  "agent-feedback",
  "cli-command",
  ...(!VIBEBOSS_MOBILE_DOWNLOAD_URL ? ["mobile-app"] : []),
  "workflows-beta",
  "workflow-skipped-runs",
  // Rows keep VibeBoss's own layout; the upstream row editor stays out of the way.
  ...(VIBEBOSS_SIDEBAR_ROW_LAYOUT ? [] : ["sidebar-row-layout"]),
]);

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

export const VIBEBOSS_WRAPPED = false;

/** Controls legacy mobile store lookups, update notices and rating prompts. */
export const VIBEBOSS_MOBILE_STORE_FEATURES = false;
