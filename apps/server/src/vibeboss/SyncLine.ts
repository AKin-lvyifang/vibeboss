import type { VibeBossLineStatus } from "@t3tools/contracts/vibebossMobileAccess";
import type { SyncIssue } from "@t3tools/contracts/vibebossSync";
import type { Device } from "./SyncModel.ts";

export function lineView(line: VibeBossLineStatus | undefined): Device["line"] {
  return (
    line && {
      ...line,
      customConfigured: line.customConfigured ?? false,
      canStartTrial: line.canStartTrial ?? false,
    }
  );
}
export function lineProblem(
  line: Device["line"],
): Extract<SyncIssue, { pairId?: string }>["reason"] | undefined {
  if (!line) return;
  if (line.enabled && line.phase === "online") return;
  if (line.route === "custom" && line.customConfigured) return "custom_tunnel_failed";
  if (line.customConfigured) return "switch_to_custom";
  if (line.deviceMismatch || line.phase === "device-mismatch") return "device_mismatch";
  if (line.account === "signed-out" || line.account === "pending") return "login_required";
  if (line.account === "expired") return "subscription_expired";
  if (line.account === "none" || line.phase === "subscription-required")
    return "subscription_required";
  return "line_offline";
}
