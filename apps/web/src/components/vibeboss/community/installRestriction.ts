import type { useGT } from "gt-react";

export function installRestriction(
  error: unknown,
  kind: "skill" | "plugin",
  gt: ReturnType<typeof useGT>,
) {
  if (typeof error !== "object" || !error || !("reason" in error)) return;
  switch (error.reason) {
    case "hold":
      return kind === "skill"
        ? gt`Installation is paused while we review a report about this skill.`
        : gt`Installation is paused while we review a report about this plugin.`;
    case "delist":
      return kind === "skill"
        ? gt`This skill is no longer available.`
        : gt`This plugin is no longer available.`;
    case "disable": {
      const reason =
        "policyReason" in error && typeof error.policyReason === "string"
          ? error.policyReason.trim()
          : "";
      return kind === "skill"
        ? gt`This skill has been disabled. ${{ reason }}`.trim()
        : gt`This plugin has been disabled. ${{ reason }}`.trim();
    }
  }
}
