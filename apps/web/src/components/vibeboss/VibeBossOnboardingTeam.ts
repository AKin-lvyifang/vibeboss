import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderInstanceId,
  VibeBossApplyOnboardingTeamInput,
  VibeBossApplyOnboardingTeamResult,
  VibeBossOnboardingRole,
  VibeBossOnboardingTeam,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { vibeBossEnvironment } from "../../state/vibeboss";
import {
  summarizeInstalls,
  useInstallProgress,
  waitForOnboardingInstalls,
} from "./VibeBossOnboardingInstalls";
import {
  setOnboardingTeamSyncIssue,
  settleOnboardingTeam,
  useOnboardingStore,
} from "./VibeBossOnboardingStore";

const TEAM_TIMEOUT_MS = 20_000;
const QUIET = { reportFailure: false, reportDefect: false } as const;

export const onboardingTeamAtom = (
  environmentId: EnvironmentId,
  installedInstanceIds: ReadonlyArray<ProviderInstanceId>,
) =>
  vibeBossEnvironment.getOnboardingTeam({
    environmentId,
    input: { installedInstanceIds: [...installedInstanceIds] },
  });

const NO_ENVIRONMENT = "" as EnvironmentId;

export type DeferredTeamAction =
  | { readonly mode: "skip" }
  | {
      readonly mode: "confirm";
      readonly leadInstanceId: string | null;
      readonly roleChoices: Readonly<Record<string, VibeBossOnboardingRole>>;
    };

let pendingAction: {
  readonly environmentId: EnvironmentId;
  readonly action: DeferredTeamAction;
} | null = null;
let runner: Promise<void> | null = null;

function hasActiveOnboardingInstalls(): boolean {
  return summarizeInstalls(useOnboardingStore.getState().installs, useInstallProgress.getState())
    .active;
}

export function clearPendingOnboardingTeamAction() {
  pendingAction = null;
}

function buildApplyInput(
  team: VibeBossOnboardingTeam,
  action: DeferredTeamAction,
  installedIds: ReadonlyArray<ProviderInstanceId>,
): VibeBossApplyOnboardingTeamInput | null {
  if (action.mode === "skip") {
    return {
      mode: "skip",
      expectedVersion: team.configVersion,
      installedInstanceIds: [...installedIds],
    };
  }
  const leads = team.providers.filter((provider) => provider.canLead);
  const lead =
    action.leadInstanceId !== null &&
    leads.some((provider) => provider.instanceId === action.leadInstanceId)
      ? action.leadInstanceId
      : team.leadInstanceId;
  if (lead === null) return null;
  const members = team.providers
    .filter((provider) => provider.instanceId !== lead)
    .map((member) => ({
      instanceId: member.instanceId,
      role: action.roleChoices[member.instanceId] ?? member.role,
    }));
  return {
    mode: "confirm",
    expectedVersion: team.configVersion,
    installedInstanceIds: [...installedIds],
    leadInstanceId: lead as ProviderInstanceId,
    members,
  };
}

function fetchFreshOnboardingTeam(
  environmentId: EnvironmentId,
  installedIds: ReadonlyArray<ProviderInstanceId>,
): Promise<VibeBossOnboardingTeam | undefined> {
  const atom = onboardingTeamAtom(environmentId, installedIds);
  return new Promise((resolve) => {
    const signal = AbortSignal.timeout(TEAM_TIMEOUT_MS);
    let done = false;
    let sawWaiting = false;
    let unsubscribe: (() => void) | undefined;
    const finish = (value: VibeBossOnboardingTeam | undefined) => {
      if (done) return;
      done = true;
      unsubscribe?.();
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => finish(undefined);
    signal.addEventListener("abort", onAbort);
    unsubscribe = appAtomRegistry.subscribe(atom, (result) => {
      if (result.waiting) {
        sawWaiting = true;
        return;
      }
      if (!sawWaiting) return;
      if (AsyncResult.isFailure(result)) {
        finish(undefined);
        return;
      }
      if (AsyncResult.isSuccess(result)) finish(result.value);
    });
    appAtomRegistry.refresh(atom);
    // A first query can already be in flight before we subscribe, so its waiting state never reaches the callback.
    if (appAtomRegistry.get(atom).waiting) sawWaiting = true;
    if (done) unsubscribe();
  });
}

async function executeDeferredTeamAction(
  environmentId: EnvironmentId,
  action: DeferredTeamAction,
  attempt = 0,
): Promise<void> {
  const { installedIds, environmentId: current, teamSettled } = useOnboardingStore.getState();
  if (environmentId !== current || teamSettled) return;
  const team = await fetchFreshOnboardingTeam(environmentId, installedIds);
  if (team === undefined) {
    if (attempt < 1) await executeDeferredTeamAction(environmentId, action, attempt + 1);
    return;
  }
  if (team.status === "unchanged") {
    settleOnboardingTeam();
    return;
  }
  if (team.status !== "ready") return;
  const input = buildApplyInput(team, action, installedIds);
  if (input === null) return;
  const result = await runAtomCommand(
    appAtomRegistry,
    vibeBossEnvironment.applyOnboardingTeam,
    { environmentId, input },
    QUIET,
  );
  if (result._tag !== "Success") return;
  const outcome = result.value;
  appAtomRegistry.refresh(vibeBossEnvironment.state({ environmentId, input: {} }));
  switch (outcome.status) {
    case "success":
    case "unchanged":
      settleOnboardingTeam();
      setOnboardingTeamSyncIssue(null);
      return;
    case "conflict":
      if (attempt < 1) {
        await executeDeferredTeamAction(environmentId, action, attempt + 1);
      }
      return;
    case "needsLead":
      return;
    case "syncFailed":
    case "partial":
      settleOnboardingTeam();
      setOnboardingTeamSyncIssue({
        environmentId,
        kind: outcome.status,
        version: outcome.configVersion,
        files: outcome.pendingFiles,
      });
      return;
  }
}

function startRunner() {
  if (runner !== null) return;
  runner = (async () => {
    while (pendingAction !== null) {
      while (hasActiveOnboardingInstalls()) {
        await waitForOnboardingInstalls();
      }
      const next = pendingAction;
      pendingAction = null;
      if (next === null) break;
      await executeDeferredTeamAction(next.environmentId, next.action);
    }
  })().then(
    () => {
      runner = null;
      if (pendingAction !== null) startRunner();
    },
    () => {
      runner = null;
      if (pendingAction !== null) startRunner();
    },
  );
}

/**
 * Schedules team initialization (confirm or skip) to run once all background installs finish, so
 * late-finishing agents are included in `installedInstanceIds` and sync failures are surfaced.
 */
export function scheduleOnboardingTeamAction(
  environmentId: EnvironmentId,
  action: DeferredTeamAction,
) {
  const { teamSettled } = useOnboardingStore.getState();
  if (teamSettled) return;
  // Never downgrade an explicit deferred confirm back to a skip when closing or turning pages.
  if (
    pendingAction !== null &&
    pendingAction.environmentId === environmentId &&
    pendingAction.action.mode === "confirm" &&
    action.mode === "skip"
  ) {
    return;
  }
  pendingAction = { environmentId, action };
  startRunner();
}

/** Retries writing rule files after a manual or automatic syncFailed / partial outcome. */
export async function retryOnboardingTeamSync(
  environmentId: EnvironmentId,
  expectedVersion: string,
): Promise<VibeBossApplyOnboardingTeamResult | null> {
  const result = await runAtomCommand(
    appAtomRegistry,
    vibeBossEnvironment.applyOnboardingTeam,
    { environmentId, input: { mode: "retry", expectedVersion } },
    QUIET,
  );
  appAtomRegistry.refresh(vibeBossEnvironment.state({ environmentId, input: {} }));
  if (result._tag !== "Success") return null;
  const outcome = result.value;
  switch (outcome.status) {
    case "success":
    case "unchanged":
      setOnboardingTeamSyncIssue(null);
      break;
    case "syncFailed":
    case "partial":
      setOnboardingTeamSyncIssue({
        environmentId,
        kind: outcome.status,
        version: outcome.configVersion,
        files: outcome.pendingFiles,
      });
      break;
    case "conflict": {
      const currentIssue = useOnboardingStore.getState().teamSyncIssue;
      if (currentIssue !== null && currentIssue.environmentId === environmentId) {
        setOnboardingTeamSyncIssue({ ...currentIssue, version: outcome.configVersion });
      }
      break;
    }
    case "needsLead":
      setOnboardingTeamSyncIssue(null);
      break;
  }
  return outcome;
}

/**
 * Keeps the recommended team when the reader moves past chapter 2 or closes the guide without
 * confirming. Waits for any running background installs before initializing.
 */
export function useSkipOnboardingTeam() {
  const environmentId = useOnboardingStore((state) => state.environmentId);
  const canWrite = useAtomValue(
    vibeBossEnvironment.applyOnboardingTeam.permissionAtom(environmentId ?? NO_ENVIRONMENT),
  );
  return () => {
    const { teamSettled } = useOnboardingStore.getState();
    if (teamSettled || environmentId === null || !canWrite) return;
    scheduleOnboardingTeamAction(environmentId, { mode: "skip" });
  };
}
