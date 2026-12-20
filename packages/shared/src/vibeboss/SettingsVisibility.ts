import { VIBEBOSS_SIDEBAR_ROW_LAYOUT } from "./SidebarRowLayout.ts";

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
