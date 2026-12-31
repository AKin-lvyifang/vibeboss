import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MarketTargetKind } from "@t3tools/contracts/vibeboss";
import {
  marketAgentGroups,
  marketTargetNames,
  type MarketAgentGroup,
} from "@t3tools/shared/VibeBossMarketTargets";
import { useGT, useLocale } from "gt-react";
import { useContext } from "react";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";
import type { skillTarget } from "./community";

const targets = Object.keys(marketTargetNames);
const order = (group: MarketAgentGroup) =>
  group.kind ? targets.indexOf(group.kind) : targets.length;

export function useMarketAgents(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const separator = useLocale().startsWith("zh") ? "、" : ", ";
  const registry = useContext(RegistryContext);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const agents = config
    ? marketAgentGroups(config.providers, config.settings.providerInstances).sort(
        (a, b) => order(a) - order(b),
      )
    : [];
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));

  const label = (group: MarketAgentGroup) =>
    group.members.map((member) => member.label).join(separator);
  const names = (kinds: readonly MarketTargetKind[]) =>
    kinds
      .map((kind) => {
        const group = agents.find((agent) => agent.kind === kind);
        return group ? label(group) : marketTargetNames[kind];
      })
      .join(separator);
  const statusText = (status: ReturnType<typeof skillTarget>["status"]) => {
    switch (status) {
      case "unknown":
        return gt`Unknown skill directory`;
      case "update":
        return gt`Update the agent to select it`;
      case "legacy":
        return gt`Update VibeBoss on this computer to select it`;
      case "unsupported":
        return gt`Not supported by this skill`;
      case "private":
        return gt`Codex already has a skill with this name`;
      case "own":
        return gt`Already on this machine`;
      case "installed":
        return gt`Installed`;
      case "outdated":
        return gt`Outdated`;
      case "missing":
        return gt`Not installed`;
    }
  };

  function refreshAgents(kinds: readonly MarketTargetKind[], cwd?: string) {
    if (!environmentId || !kinds.length) return;
    registry.refresh(
      vibeBossEnvironment.capabilities({ environmentId, input: { targetVersion: 2 } }),
    );
    if (!canRefresh) return;
    for (const group of agents) {
      if (!group.kind || !kinds.includes(group.kind)) continue;
      for (const instanceId of group.members.flatMap((member) => member.instanceIds)) {
        void refresh({
          environmentId,
          input: { instanceId, ...(cwd ? { cwd } : {}), fresh: true },
        });
      }
    }
  }
  return { agents, config, environmentId, label, names, statusText, refreshAgents };
}
