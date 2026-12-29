import { T, useGT } from "gt-react";
import { DownloadIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { toastManager } from "../ui/toast";
import { summarizeInstalls, useInstallProgress } from "./VibeBossOnboardingInstalls";
import { setOnboardingTeamSyncIssue, useOnboardingStore } from "./VibeBossOnboardingStore";
import { retryOnboardingTeamSync } from "./VibeBossOnboardingTeam";

/**
 * Corner status stack kept above the dialog and after it closes:
 * - active background agent installs
 * - rule sync failures from automatic or deferred team initialization, with a Retry sync button
 */
export function VibeBossOnboardingInstallDock() {
  const gt = useGT();
  const installs = useOnboardingStore((state) => state.installs);
  const teamSyncIssue = useOnboardingStore((state) => state.teamSyncIssue);
  const viewingTeamTask = useOnboardingStore((state) => state.viewingTeamTask);
  const progress = useInstallProgress();
  const summary = summarizeInstalls(installs, progress);
  const [retrying, setRetrying] = useState(false);

  const showInstall = summary.active;
  const showSyncIssue = teamSyncIssue !== null && !viewingTeamTask;
  if (!showInstall && !showSyncIssue) return null;

  const stage = installStageLabel(summary.percent, gt);

  const handleRetry = () => {
    if (teamSyncIssue === null || retrying) return;
    setRetrying(true);
    void retryOnboardingTeamSync(teamSyncIssue.environmentId, teamSyncIssue.version).then(
      (outcome) => {
        setRetrying(false);
        if (outcome?.status === "success") {
          toastManager.add({ type: "success", title: gt`The team is now in effect.` });
        }
      },
      () => {
        setRetrying(false);
      },
    );
  };

  return (
    <div className="fixed end-4 bottom-4 z-[60] grid gap-2">
      {showSyncIssue ? (
        <div
          role="alert"
          className="grid w-96 max-w-[calc(100vw-2rem)] gap-2 rounded-lg border border-destructive/30 bg-card px-3 py-2.5 text-xs text-foreground shadow-lg"
        >
          <div className="flex items-start gap-2">
            <TriangleAlertIcon
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 text-destructive"
            />
            <span className="min-w-0 flex-1 break-all leading-relaxed">
              {teamSyncIssue.kind === "syncFailed"
                ? gt`Saved. The rules are waiting to sync.`
                : gt`Saved, but these rule files were not written: ${{ files: teamSyncIssue.files.join("、") }}`}
            </span>
            <button
              type="button"
              aria-label={gt`Dismiss`}
              className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
              onClick={() => setOnboardingTeamSyncIssue(null)}
            >
              <XIcon aria-hidden="true" className="size-3.5" />
            </button>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={retrying}
              className="rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground text-xs hover:opacity-90 disabled:opacity-50"
              onClick={handleRetry}
            >
              <T>Retry sync</T>
            </button>
          </div>
        </div>
      ) : null}
      {showInstall ? (
        <div
          role="status"
          className="grid w-fit min-w-72 max-w-96 gap-2 rounded-lg border bg-card px-3 py-2.5 text-xs text-foreground tabular-nums shadow-lg"
        >
          <div className="flex items-center gap-2">
            <DownloadIcon aria-hidden="true" className="size-3.5 text-primary" />
            <span className="min-w-0 flex-1 truncate">{gt`Installing agents in the background`}</span>
            {!summary.indeterminate ? (
              <span className="shrink-0 text-muted-foreground">{`${stage} · ${summary.percent}%`}</span>
            ) : null}
          </div>
          {!summary.indeterminate ? (
            <div className="h-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200"
                style={{ width: `${summary.percent}%` }}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function installStageLabel(percent: number, gt: ReturnType<typeof useGT>) {
  if (percent < 65) return gt({ context: "install progress stage" })`Downloading`;
  if (percent < 84) return gt({ context: "install progress stage" })`Extracting`;
  if (percent < 100) return gt({ context: "install progress stage" })`Verifying`;
  return gt({ context: "install progress stage" })`Installed`;
}
