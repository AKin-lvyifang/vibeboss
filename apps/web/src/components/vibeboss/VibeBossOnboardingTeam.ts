import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { waitForQuerySettled } from "../../state/waitForQuerySettled";
import { waitForOnboardingInstalls } from "./VibeBossOnboardingInstalls";
import { settleOnboardingTeam, useOnboardingStore } from "./VibeBossOnboardingStore";

const TEAM_TIMEOUT_MS = 20_000;

export const onboardingTeamAtom = (
  environmentId: EnvironmentId,
  installedInstanceIds: ReadonlyArray<ProviderInstanceId>,
) =>
  vibeBossEnvironment.getOnboardingTeam({
    environmentId,
    input: { installedInstanceIds: [...installedInstanceIds] },
  });

const NO_ENVIRONMENT = "" as EnvironmentId;

/**
 * Keeps the recommended team when the reader moves past chapter 2 or closes the guide without
 * confirming. The server only applies it to a brand-new configuration, so a replay changes nothing.
 */
export function useSkipOnboardingTeam() {
  const environmentId = useOnboardingStore((state) => state.environmentId);
  const apply = useAtomCommand(vibeBossEnvironment.applyOnboardingTeam, {
    reportFailure: false,
    reportDefect: false,
  });
  const canWrite = useAtomValue(
    vibeBossEnvironment.applyOnboardingTeam.permissionAtom(environmentId ?? NO_ENVIRONMENT),
  );
  return () => {
    const { teamSettled } = useOnboardingStore.getState();
    if (teamSettled || environmentId === null || !canWrite) return;
    settleOnboardingTeam();
    void (async () => {
      await waitForOnboardingInstalls();
      const { installedIds, environmentId: current } = useOnboardingStore.getState();
      if (environmentId !== current) return;
      const team = await waitForQuerySettled({
        registry: appAtomRegistry,
        atom: onboardingTeamAtom(environmentId, installedIds),
        settle: (value) => value ?? undefined,
        signal: AbortSignal.timeout(TEAM_TIMEOUT_MS),
      });
      if (team === undefined || team.status !== "ready") return;
      const result = await apply({
        environmentId,
        input: {
          mode: "skip",
          expectedVersion: team.configVersion,
          installedInstanceIds: [...installedIds],
        },
      });
      if (result._tag === "Success") {
        appAtomRegistry.refresh(vibeBossEnvironment.state({ environmentId, input: {} }));
      }
    })();
  };
}
