import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProviderUpdatedPayload } from "@t3tools/contracts/server";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import { useEffect, useState } from "react";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";

type InstalledAgents = NonNullable<ServerProviderUpdatedPayload["installedAgents"]>;
export type InstalledAgent = InstalledAgents[number];

export function useInstalledAgents(
  environmentId: EnvironmentId,
  enabled: boolean,
): InstalledAgents {
  const [result, setResult] = useState<{ environmentId: EnvironmentId; agents: InstalledAgents }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- inspect the selected host only while the dialog is open
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.refreshProviders,
      { environmentId, input: { acpPresetsOnly: true } },
      { reportFailure: false, reportDefect: false },
    ).then((reply) => {
      if (current)
        setResult({
          environmentId,
          agents: reply._tag === "Success" ? (reply.value.installedAgents ?? []) : [],
        });
    });
    return () => {
      current = false;
    };
  }, [enabled, environmentId]);
  return enabled && result?.environmentId === environmentId ? result.agents : [];
}

export function providerTiles(
  options: readonly ProviderClientDefinition[],
  installed: InstalledAgents,
  agentsAllowed: boolean,
) {
  const native = options.map(({ driverKind, label, badgeLabel }) => ({
    key: String(driverKind),
    driverKind,
    label,
    badgeLabel,
    agent: installed.find((item) => item.driver === driverKind),
  }));
  const extra = agentsAllowed
    ? installed
        .filter((item) => item.driver === "acpRegistry")
        .map((agent) => ({
          key: "installed:" + agent.id,
          driverKind: agent.driver,
          label: agent.name,
          badgeLabel: undefined,
          agent,
        }))
    : [];
  const primary = ["codex", "claudeAgent", "antigravity"];
  const rank = (tile: (typeof native)[number]) => {
    const index = primary.indexOf(tile.driverKind);
    return index >= 0 ? index : tile.agent ? primary.length : primary.length + 1;
  };
  return [...native, ...extra].toSorted((a, b) => rank(a) - rank(b));
}
