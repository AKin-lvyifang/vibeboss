import { useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";

import { summarizeInstalls, useInstallProgress } from "./VibeBossOnboardingInstalls";
import { useOnboardingStore } from "./VibeBossOnboardingStore";

/** The background install's progress in the bottom-right corner; gone once every install ends. */
export function VibeBossOnboardingInstallDock() {
  const gt = useGT();
  const installs = useOnboardingStore((state) => state.installs);
  const progress = useInstallProgress();
  const summary = summarizeInstalls(installs, progress);
  if (!summary.active) return null;
  const stage = installStageLabel(summary.percent, gt);
  return (
    <div
      role="status"
      className="fixed end-4 bottom-4 z-[60] grid w-fit min-w-72 max-w-96 gap-2 rounded-lg border bg-card px-3 py-2.5 text-xs text-foreground tabular-nums shadow-lg"
    >
      <div className="flex items-center gap-2">
        <DownloadIcon aria-hidden="true" className="size-3.5 text-primary" />
        <span className="min-w-0 flex-1 truncate">{gt`Installing agents in the background`}</span>
        <span className="shrink-0 text-muted-foreground">{`${stage} · ${summary.percent}%`}</span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-200"
          style={{ width: `${summary.percent}%` }}
        />
      </div>
    </div>
  );
}

export function installStageLabel(percent: number, gt: ReturnType<typeof useGT>) {
  if (percent < 65) return gt({ context: "install progress stage" })`Downloading`;
  if (percent < 84) return gt({ context: "install progress stage" })`Extracting`;
  if (percent < 100) return gt({ context: "install progress stage" })`Verifying`;
  return gt({ context: "install progress stage" })`Installed`;
}
