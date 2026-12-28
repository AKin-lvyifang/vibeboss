import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { VibeBossBailianUsageSnapshot } from "@t3tools/contracts/vibebossBailianUsage";

const trimTrailingZeros = (value: string): string =>
  value.includes(".") ? value.replace(/\.?0+$/u, "") : value;

export function formatBailianUsedPercent(usedPercent: number): string {
  if (usedPercent === 0) return "0";
  if (usedPercent === 100) return "100";
  if (usedPercent < 0.01) return "<0.01";
  if (usedPercent > 99.99) return ">99.99";
  return trimTrailingZeros(usedPercent.toFixed(2));
}

export function formatBailianRemainingPercent(usedPercent: number): string {
  if (usedPercent === 0) return "100";
  if (usedPercent === 100) return "0";
  if (usedPercent < 0.01) return ">99.99";
  if (usedPercent > 99.99) return "<0.01";
  return trimTrailingZeros((100 - usedPercent).toFixed(2));
}

export function bailianDisplayPercent(usedPercent: number, showUsed: boolean): number {
  return showUsed ? usedPercent : 100 - usedPercent;
}

export function bailianQuotaWindow(
  snapshot: VibeBossBailianUsageSnapshot,
): ServerProviderUsageWindow | undefined {
  if (snapshot.status !== "ok" || snapshot.usedPercent === undefined) return undefined;
  return {
    id: "bailian_token_plan_monthly",
    kind: "monthly",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- stable window label for reset formatting, not rendered in the UI
    label: "Monthly",
    usedPercent: snapshot.usedPercent,
    ...(snapshot.resetsAt === undefined ? {} : { resetsAt: snapshot.resetsAt }),
  };
}
