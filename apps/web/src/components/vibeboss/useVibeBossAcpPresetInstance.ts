import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import {
  acpLocalPresetCommand,
  acpLocalPresetInstanceId,
  type AcpLocalPreset,
} from "../settings/acpLocalPresets";
import { createdPresetInstance, rememberCreatedPresetInstance } from "./acpPresetCreations";

const ACP_REGISTRY = ProviderDriverKind.make("acpRegistry");

const pendingByPreset = new Map<string, Promise<ProviderInstanceId | null>>();

/**
 * Returns the local ACP instance that launches a preset, adding it (or turning it back on) first.
 * Uses the same config the Add provider dialog writes, so the server recognizes it as installable.
 */
export function useEnsureAcpPresetInstance(environmentId: EnvironmentId) {
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);

  const ensure = async (preset: AcpLocalPreset): Promise<ProviderInstanceId | null> => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return null;
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    // Until the environment's settings load, "no instance yet" cannot be told from "not loaded".
    if (!config) return null;
    const instances = config.settings.providerInstances ?? {};
    const key = `${environmentId}:${preset.id}`;
    const created = createdPresetInstance(key);
    const existingId =
      acpLocalPresetInstanceId(instances, preset.id) ??
      (created === undefined ? undefined : ProviderInstanceId.make(created));
    const existing = existingId ? instances[existingId] : undefined;
    if (existingId && (existing === undefined || existing.enabled !== false)) return existingId;
    if (existingId && existing) {
      const result = await persist({
        operation: "upsert",
        instanceId: existingId,
        instance: { ...existing, enabled: true },
      });
      return result._tag === "Success" ? existingId : null;
    }

    const instanceId = ProviderInstanceId.make(
      deriveAvailableInstanceId(
        (label) => deriveInstanceId(ACP_REGISTRY, label),
        preset.id,
        new Set(["codex", "claudeAgent", ...Object.keys(instances)]),
      ),
    );
    const result = await persist({
      operation: "create",
      instanceId,
      instance: {
        driver: ACP_REGISTRY,
        enabled: true,
        displayName: preset.name,
        config: {
          source: "local",
          commandPath: acpLocalPresetCommand(preset, config.environment.platform.os),
          commandArgs: [...preset.commandArgs],
        },
      },
    });
    if (result._tag !== "Success") return null;
    rememberCreatedPresetInstance(key, instanceId, (onInstances) =>
      appAtomRegistry.subscribe(
        serverEnvironment.configValueAtom(environmentId),
        (next) => onInstances(next?.settings.providerInstances),
        { immediate: true },
      ),
    );
    return instanceId;
  };

  return (preset: AcpLocalPreset) => {
    const key = `${environmentId}:${preset.id}`;
    const pending = pendingByPreset.get(key);
    if (pending) return pending;
    const next = ensure(preset).finally(() => pendingByPreset.delete(key));
    pendingByPreset.set(key, next);
    return next;
  };
}
