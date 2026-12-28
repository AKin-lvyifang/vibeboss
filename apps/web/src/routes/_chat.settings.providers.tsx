import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { useRef, useState } from "react";
import {
  ACP_LOCAL_PRESETS,
  type AcpLocalPreset,
  acpLocalPresetInstanceId,
} from "../components/settings/acpLocalPresets";
import { AddProviderInstanceDialog } from "../components/settings/AddProviderInstanceDialog";
import { ProviderSettingsPanel } from "../components/settings/ProviderSettingsPanel";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
} from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { serverEnvironment } from "../state/server";

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeProviderInstanceId = Schema.decodeUnknownOption(ProviderInstanceId);

function SettingsProvidersRoute() {
  const target = Route.useSearch();
  const { environment, scope, configPending } = useSettingsScope();
  const gt = useGT();
  if (!environment && configPending) {
    return (
      <SettingsPageContainer>
        <SettingsLoadingNotice />
      </SettingsPageContainer>
    );
  }
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? gt`Reconnect ${{ label: scope.label }} to set up its providers.`
          : gt`Connect an environment to set up its providers.`}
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
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const preset = ACP_LOCAL_PRESETS.find((item) => item.id === props.add);
  const presetInstanceId =
    preset && settings
      ? acpLocalPresetInstanceId(settings.providerInstances, preset.id)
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
        instanceId={instanceId}
        projectIds={props.projectIds}
      />
      {preset && settings ? (
        <PresetDialog
          key={`${props.environmentId}:${preset.id}`}
          existingId={presetInstanceId}
          environmentId={props.environmentId}
          environmentLabel={props.environmentLabel}
          preset={preset}
          onClose={leavePreset}
        />
      ) : null}
    </>
  );
}

// Keep a newly created preset in the wizard while its settings arrive and the user signs in.
function PresetDialog({
  existingId,
  environmentId,
  environmentLabel,
  preset,
  onClose,
}: {
  readonly existingId: ProviderInstanceId | undefined;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly preset: AcpLocalPreset;
  readonly onClose: (created?: ProviderInstanceId) => void;
}) {
  const [adding] = useState(existingId === undefined);
  const created = useRef<ProviderInstanceId | undefined>(undefined);
  return adding ? (
    <AddProviderInstanceDialog
      open
      environmentId={environmentId}
      environmentLabel={environmentLabel}
      preset={preset}
      onCreated={(id) => {
        created.current = id;
      }}
      onOpenChange={(open) => {
        if (!open) onClose(created.current);
      }}
    />
  ) : null;
}

export const Route = createFileRoute("/_chat/settings/providers")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): {
    environmentId?: EnvironmentId | undefined;
    instanceId?: ProviderInstanceId | undefined;
    add?: string;
  } => {
    const environmentId = Option.getOrUndefined(decodeEnvironmentId(raw.environmentId));
    return {
      ...(environmentId ? { environmentId } : {}),
      // An explicit undefined stops an invalid raw id from surviving the router's search merge.
      instanceId: Option.getOrUndefined(decodeProviderInstanceId(raw.instanceId)),
      // VibeBoss: `add` opens the add-provider dialog on a preset.
      ...(typeof raw.add === "string" && raw.add.trim() ? { add: raw.add } : {}),
    };
  },
  component: SettingsProvidersRoute,
});
