/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT } from "gt-react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  AntigravityIcon,
  ClaudeAI,
  DeepSeekIcon,
  DoubaoIcon,
  OpenAI,
  WorkBuddyIcon,
  type Icon,
} from "../Icons";
import {
  ACP_LOCAL_PRESETS,
  acpLocalPresetForInstance,
  acpLocalPresetInstanceId,
  type AcpLocalPreset,
} from "../settings/acpLocalPresets";

/** The agents chapter 1 offers, in the demo's order. Only the first three can lead. */
export type OnboardingAgentKey =
  | "claudeAgent"
  | "codex"
  | "antigravity"
  | "doubao"
  | "deepseek"
  | "workbuddy";

export interface OnboardingAgent {
  readonly key: OnboardingAgentKey;
  readonly Icon: Icon;
  readonly canLead: boolean;
  /** A built-in provider driver, or an ACP preset the guide adds first. */
  readonly driver?: "claudeAgent" | "codex" | "antigravity";
  readonly preset?: AcpLocalPreset;
}

const preset = (id: string) => ACP_LOCAL_PRESETS.find((item) => item.id === id);

export const ONBOARDING_AGENTS: ReadonlyArray<OnboardingAgent> = [
  { key: "claudeAgent", Icon: ClaudeAI, canLead: true, driver: "claudeAgent" },
  { key: "codex", Icon: OpenAI, canLead: true, driver: "codex" },
  { key: "antigravity", Icon: AntigravityIcon, canLead: true, driver: "antigravity" },
  { key: "doubao", Icon: DoubaoIcon, canLead: false, preset: preset("doubao")! },
  { key: "deepseek", Icon: DeepSeekIcon, canLead: false, preset: preset("deepseek")! },
  { key: "workbuddy", Icon: WorkBuddyIcon, canLead: false, preset: preset("workbuddy")! },
];

export function useAgentName() {
  const gt = useGT();
  return (key: OnboardingAgentKey) => {
    switch (key) {
      case "claudeAgent":
        return "Claude";
      case "codex":
        return "Codex";
      case "antigravity":
        return "Antigravity";
      case "doubao":
        return gt`Doubao Work`;
      case "deepseek":
        return "DeepSeek";
      case "workbuddy":
        return "WorkBuddy";
    }
  };
}

/** The environment's providers and provider settings, for every page of one guide run. */
export function useOnboardingProviders(environmentId: EnvironmentId) {
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const instances = useEnvironmentSettings(environmentId, (settings) => settings.providerInstances);
  const discovery = useEnvironmentSettings(
    environmentId,
    (settings) => settings.vibebossAgentDiscovery,
  );
  return { providers, instances: instances ?? {}, discovery: discovery ?? {} };
}

type Instances = Readonly<Record<string, ProviderInstanceConfig>>;

/** The provider instance behind one of the offered agents, when this computer has one. */
export function agentProvider(
  agent: OnboardingAgent,
  providers: ReadonlyArray<ServerProvider>,
  instances: Instances,
): ServerProvider | undefined {
  if (agent.driver) {
    const { driver } = agent;
    return (
      providers.find((item) => item.instanceId === driver && item.driver === driver) ??
      providers.find((item) => item.driver === driver)
    );
  }
  const id = agent.preset ? acpLocalPresetInstanceId(instances, agent.preset.id) : undefined;
  return id === undefined ? undefined : providers.find((item) => item.instanceId === id);
}

export const isAgentInstalled = (provider: ServerProvider | undefined) =>
  provider?.installed === true;

/** An instance's official mark: the built-in brands and presets, else the provider's own icon. */
export function AgentMark({
  instanceId,
  providers,
  instances,
}: {
  readonly instanceId: ProviderInstanceId | string;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly instances: Instances;
}) {
  const provider = providers.find((item) => item.instanceId === instanceId);
  const builtIn = ONBOARDING_AGENTS.find((agent) => agent.driver === provider?.driver);
  const PresetIcon = acpLocalPresetForInstance(instances[instanceId])?.Icon;
  const MarkIcon = builtIn?.Icon ?? PresetIcon;
  return (
    <span className="brand" aria-hidden="true">
      {MarkIcon ? (
        <MarkIcon />
      ) : provider ? (
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={resolveProviderInstanceDisplayName(provider)}
          acpRegistryIconUrl={provider.iconUrl}
        />
      ) : null}
    </span>
  );
}

export function instanceName(instanceId: string, providers: ReadonlyArray<ServerProvider>): string {
  const provider = providers.find((item) => item.instanceId === instanceId);
  return provider ? resolveProviderInstanceDisplayName(provider) : instanceId;
}
