import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import type { VibeBossTodayLogin } from "@t3tools/contracts/vibebossToday";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { create } from "zustand";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { vibeBossEnvironment } from "../../state/vibeboss";
import {
  markOnboardingInstalled,
  trackOnboardingInstalls,
  useOnboardingStore,
  type OnboardingInstall,
} from "./VibeBossOnboardingStore";

export type InstallPhase = "running" | "succeeded" | "failed" | "cancelled";

export interface InstallProgress {
  readonly phase: InstallPhase;
  readonly problem?: Pick<
    ProviderInstallState,
    "message" | "requiredNodeVersion" | "failureReason"
  >;
  readonly downloadPercent?: number;
  /** 0–100, the share of the work done, for the progress bar. */
  readonly percent: number;
  /** Set while the provider installer runs, for Cancel. */
  readonly operationId: ProviderInstallState["operationId"];
}

/** Each tracked install's latest progress, kept outside the dialog so closing it loses nothing. */
export const useInstallProgress = create<Readonly<Record<string, InstallProgress>>>(() => ({}));

const DOUBAO_POLL_MS = 2000;
let currentBatch: Promise<void> = Promise.resolve();

export const waitForOnboardingInstalls = () => currentBatch;

function providerProgress(state: ProviderInstallState | null): InstallProgress {
  const operationId = state?.operationId ?? null;
  switch (state?.phase) {
    case "downloading": {
      const share =
        state.totalBytes && state.totalBytes > 0 ? state.downloadedBytes / state.totalBytes : 0.3;
      return {
        phase: "running",
        percent: Math.max(1, Math.round(share * 64)),
        operationId,
        ...(state.totalBytes && state.totalBytes > 0
          ? { downloadPercent: Math.floor(share * 100) }
          : {}),
      };
    }
    case "extracting":
      return { phase: "running", percent: 74, operationId };
    case "verifying":
      return { phase: "running", percent: 90, operationId };
    case "succeeded":
      return { phase: "succeeded", percent: 100, operationId: null };
    case "failed": {
      const { message, requiredNodeVersion, failureReason } = state;
      return {
        phase: "failed",
        percent: 0,
        operationId: null,
        problem: {
          message,
          ...(requiredNodeVersion ? { requiredNodeVersion } : {}),
          ...(failureReason ? { failureReason } : {}),
        },
      };
    }
    case "cancelled":
      return { phase: "cancelled", percent: 0, operationId: null };
    default:
      return { phase: "running", percent: 1, operationId };
  }
}

function doubaoProgress(login: VibeBossTodayLogin | null): InstallProgress {
  if (login === null || login.phase === "installing")
    return { phase: "running", percent: 40, operationId: null };
  if (login.phase === "failed" || login.phase === "missing")
    return { phase: "failed", percent: 0, operationId: null };
  return { phase: "succeeded", percent: 100, operationId: null };
}

function report(instanceId: ProviderInstanceId, progress: InstallProgress) {
  useInstallProgress.setState((current) => ({ ...current, [instanceId]: progress }));
  if (progress.phase === "succeeded") markOnboardingInstalled(instanceId);
}

function followInstall(environmentId: EnvironmentId, install: OnboardingInstall) {
  return new Promise<void>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let timer: number | undefined;
    let finished = false;
    const update = (progress: InstallProgress) => {
      if (finished) return;
      if (useOnboardingStore.getState().environmentId === environmentId) {
        report(install.instanceId, progress);
      }
      if (progress.phase === "running") return;
      finished = true;
      window.clearInterval(timer);
      unsubscribe?.();
      resolve();
    };
    const failed = { phase: "failed", percent: 0, operationId: null } as const;
    if (install.doubao) {
      const atom = vibeBossEnvironment.todayLoginStatus({ environmentId, input: {} });
      timer = window.setInterval(() => appAtomRegistry.refresh(atom), DOUBAO_POLL_MS);
      unsubscribe = appAtomRegistry.subscribe(atom, (result) => {
        if (result.waiting) return;
        if (AsyncResult.isFailure(result)) update(failed);
        if (AsyncResult.isSuccess(result)) update(doubaoProgress(result.value));
      });
      appAtomRegistry.refresh(atom);
    } else {
      const expectedOp = install.operationId ?? null;
      if (expectedOp !== null && useOnboardingStore.getState().environmentId === environmentId) {
        report(install.instanceId, { phase: "running", percent: 1, operationId: expectedOp });
      }
      const atom = serverEnvironment.providerInstallState({
        environmentId,
        input: { instanceId: install.instanceId },
      });
      unsubscribe = appAtomRegistry.subscribe(
        atom,
        (result) => {
          if (AsyncResult.isFailure(result)) {
            update(failed);
            return;
          }
          if (!AsyncResult.isSuccess(result)) return;
          const state = result.value;
          if (
            expectedOp !== null &&
            state !== null &&
            state.operationId !== null &&
            state.operationId !== expectedOp
          ) {
            return;
          }
          update(providerProgress(state));
        },
        { immediate: true },
      );
    }
    // The initial subscription callback can already have seen a terminal state.
    if (finished) unsubscribe();
  });
}

/** Track even the preset creation phase, before the first installer accepts the request. */
export function watchOnboardingInstalls(
  environmentId: EnvironmentId,
  requested: ReadonlyArray<OnboardingInstall>,
  start: (index: number) => Promise<OnboardingInstall | { message: string } | null>,
) {
  const installs = [...requested];
  useInstallProgress.setState(
    Object.fromEntries(installs.map(({ instanceId }) => [instanceId, providerProgress(null)])),
    true,
  );
  trackOnboardingInstalls(installs);
  currentBatch = Promise.all(
    requested.map(async (request, index) => {
      const install = await start(index);
      if (useOnboardingStore.getState().environmentId !== environmentId) return;
      if (!install || "message" in install) {
        report(request.instanceId, {
          phase: "failed",
          percent: 0,
          operationId: null,
          ...(install ? { problem: install } : {}),
        });
        return;
      }
      if (install.instanceId !== request.instanceId) {
        report(install.instanceId, providerProgress(null));
        installs[index] = install;
        trackOnboardingInstalls([...installs]);
      }
      await followInstall(environmentId, install);
    }),
  ).then(() => undefined);
}

export function summarizeInstalls(
  installs: ReadonlyArray<OnboardingInstall>,
  progress: Readonly<Record<string, InstallProgress>>,
) {
  const entries = installs.map((install) => progress[install.instanceId]);
  const running = entries.filter((entry) => entry?.phase === "running");
  const percent =
    entries.length === 0
      ? 0
      : Math.round(entries.reduce((sum, entry) => sum + (entry?.percent ?? 0), 0) / entries.length);
  return {
    active: running.length > 0,
    // The runtime reports bytes. npm does not.
    indeterminate: installs.some(
      (install) =>
        install.key === "deepseek" &&
        progress[install.instanceId]?.phase === "running" &&
        progress[install.instanceId]?.downloadPercent === undefined,
    ),
    percent: Math.min(running.length > 0 ? 99 : 100, Math.max(1, percent)),
    failed: installs.filter((install) => progress[install.instanceId]?.phase === "failed"),
    cancelled: installs.some((install) => progress[install.instanceId]?.phase === "cancelled"),
    succeeded: installs.filter((install) => progress[install.instanceId]?.phase === "succeeded"),
  };
}
