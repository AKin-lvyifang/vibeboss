import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveMemoryModelSelection } from "@t3tools/shared/serverSettings";
import { T, useGT } from "gt-react";

import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useTextGenerationTargets } from "../../textGenerators";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

function useMemoryModelTargets() {
  const { environment } = useSettingsScope();
  const settings = useScopedSettings();
  const providersByEnvironment = useEnvironmentProviders();
  const providers =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const targets = useTextGenerationTargets({
    environmentId: environment?.environmentId ?? null,
    settings,
    providers: providers.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: null,
    selections: [settings.memoryModelSelection, settings.textGenerationModelSelection],
  });
  return { settings, targets };
}

/** VibeBoss: the memory model's name, or the text generation model it follows. */
export function useMemoryModelLabel(): string {
  const gt = useGT();
  const { settings, targets } = useMemoryModelTargets();
  const selection =
    settings.memoryModelSelection ?? resolveMemoryModelSelection(settings, targets.providers);
  const entry = targets.entries.find((item) => item.instanceId === selection.instanceId);
  const model =
    entry?.models.find((item) => item.slug === selection.model)?.name ?? selection.model;
  return settings.memoryModelSelection === null
    ? gt`Follows the text generation model (${{ model }})`
    : model;
}

/**
 * VibeBoss: one model for project memory, taste memory and the workflow chart. Set `searchable`
 * where search should land on it; a second copy of the row on the page leaves it off.
 */
export function MemoryModelRows({ searchable = true }: { readonly searchable?: boolean }) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const { environment, connectedEnvironments } = useSettingsScope();
  const updateSettings = useUpdateScopedSettings();
  const { settings, targets } = useMemoryModelTargets();

  const hasProvider = targets.entries.some((entry) => entry.enabled && entry.isAvailable);
  const dedicated = settings.memoryModelSelection !== null;
  const selection = resolveAppModelSelectionState(
    {
      ...settings,
      textGenerationModelSelection: resolveMemoryModelSelection(settings, targets.providers),
    },
    targets.providers,
  );
  const modelOptionsByInstance = getTextGenerationModelOptionsByInstance(
    settings,
    targets.providers,
    selection.instanceId,
    selection.model,
  );
  const instanceEntry = targets.entries.find((entry) => entry.instanceId === selection.instanceId);
  const modelDisabledReason = useScopedModelDisabledReason(settings, targets.entries, true);
  const setModel = (next: ReturnType<typeof createModelSelection>) => {
    const reason = modelDisabledReason(next.instanceId, next.model);
    if (reason) {
      toastManager.add({ type: "error", title: gt`Memory model not saved`, description: reason });
      return;
    }
    updateSettings({ memoryModelSelection: next });
  };
  const label = useMemoryModelLabel();
  if (connectedEnvironments.length === 0) {
    return (
      <SettingsRow
        title={setting("memory-model").title}
        control={
          <span className="text-sm text-muted-foreground">
            <T>Connect an environment first.</T>
          </span>
        }
      />
    );
  }
  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["memoryModelSelection"]}
        {...(searchable ? { id: setting("memory-model").id } : {})}
        title={gt`Use a separate memory model`}
        control={
          <div className="flex min-w-0 items-center gap-2">
            {dedicated ? null : <span className="text-sm text-muted-foreground">{label}</span>}
            <Switch
              checked={dedicated}
              disabled={!dedicated && !hasProvider}
              onCheckedChange={(checked) =>
                updateSettings({
                  memoryModelSelection: checked
                    ? createModelSelection(
                        settings.textGenerationModelSelection.instanceId,
                        settings.textGenerationModelSelection.model,
                        settings.textGenerationModelSelection.options,
                      )
                    : null,
                })
              }
              aria-label={gt`Use a separate memory model`}
            />
          </div>
        }
      />
      {dedicated ? (
        <SettingsRow
          serverScoped
          settingKeys={["memoryModelSelection"]}
          title={gt`Model and thinking level`}
          control={
            !hasProvider || !instanceEntry ? (
              <span className="text-sm text-muted-foreground">
                <T>No text generation providers available.</T>
              </span>
            ) : (
              <div className="flex min-w-0 flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
                <ProviderModelPicker
                  environmentId={environment?.environmentId ?? null}
                  activeInstanceId={selection.instanceId}
                  model={selection.model}
                  lockedProvider={null}
                  instanceEntries={targets.entries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  getModelDisabledReason={modelDisabledReason}
                  onInstanceModelChange={(instanceId, model) =>
                    setModel(pickModelSelection(selection, instanceId, model))
                  }
                />
                <TraitsPicker
                  provider={instanceEntry.driverKind}
                  models={instanceEntry.models}
                  model={selection.model}
                  modelOptions={selection.options ?? []}
                  allowPromptInjectedEffort={false}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onModelOptionsChange={(options) =>
                    setModel(createModelSelection(selection.instanceId, selection.model, options))
                  }
                />
              </div>
            )
          }
        />
      ) : null}
    </>
  );
}
