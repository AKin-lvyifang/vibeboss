import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { EnvironmentId, type ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { AddProviderInstanceDialog } from "../components/settings/AddProviderInstanceDialog";
import { ProviderSettingsPanel } from "../components/settings/ProviderSettingsPanel";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import {
  ACP_LOCAL_PRESETS,
  acpLocalPresetInstanceId,
} from "../components/settings/acpLocalPresets";
import { useEnvironmentSettings } from "../hooks/useSettings";

function SettingsProvidersRoute() {
  const target = Route.useSearch();
  const { environment, scope } = useSettingsScope();
  const gt = useGT();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? gt("Reconnect {label} to set up its providers.", { label: scope.label })
          : gt("Connect an environment to set up its providers.")}
      </p>
    );
  }
  return (
    <EnvironmentProviders
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      instanceId={target.instanceId}
      add={target.add}
      projectIds={
        scope.kind === "project" || scope.kind === "checkout"
          ? scope.members
              .filter((member) => member.environmentId === environment.environmentId)
              .map((member) => member.id)
          : []
      }
    />
  );
}

// VibeBoss: `?add=<preset>` (Today links here) opens that preset ready to add, or selects it once added.
function EnvironmentProviders(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly add: string | undefined;
  readonly projectIds: readonly ProjectId[];
}) {
  const navigate = useNavigate();
  const providerInstances = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.providerInstances,
  );
  const preset = ACP_LOCAL_PRESETS.find((item) => item.id === props.add);
  const presetInstanceId = preset
    ? acpLocalPresetInstanceId(providerInstances ?? {}, preset.id)
    : undefined;
  const instanceId = props.instanceId ?? presetInstanceId;
  const leavePreset = (created?: ProviderInstanceId) =>
    void navigate({
      to: "/settings/providers",
      search: ({ add: _add, ...rest }) => ({
        ...rest,
        ...(created ? { instanceId: created } : {}),
      }),
      replace: true,
    });
  return (
    <>
      <ProviderSettingsPanel
        environmentId={props.environmentId}
        {...(instanceId ? { instanceId } : {})}
        projectIds={props.projectIds}
        scoped
      />
      {preset && presetInstanceId === undefined ? (
        <AddProviderInstanceDialog
          open
          environmentId={props.environmentId}
          environmentLabel={props.environmentLabel}
          preset={preset}
          onOpenChange={(open) => {
            if (!open) leavePreset();
          }}
          onCreated={leavePreset}
        />
      ) : null}
    </>
  );
}

export const Route = createFileRoute("/_chat/settings/providers")({
  validateSearch: (raw: Record<string, unknown>) => ({
    ...(typeof raw.environmentId === "string" && raw.environmentId.trim()
      ? { environmentId: EnvironmentId.make(raw.environmentId) }
      : {}),
    ...(typeof raw.instanceId === "string" && raw.instanceId.trim()
      ? { instanceId: ProviderInstanceId.make(raw.instanceId) }
      : {}),
    ...(typeof raw.add === "string" && raw.add.trim() ? { add: raw.add } : {}),
  }),
  component: SettingsProvidersRoute,
});
