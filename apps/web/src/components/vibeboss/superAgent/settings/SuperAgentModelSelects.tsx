import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { useGT, useMessages } from "gt-react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { SettingSelect } from "./parts";
import { selectAgent, selectLevel, selectModel, superAgentModelChoices } from "./superAgentModel";
import type { SuperAgentConfig } from "./useSuperAgentConfig";

const currentDriver = ({ drivers, modelSelection }: SuperAgentConfig) =>
  drivers.find((driver) => driver.providerInstanceId === modelSelection?.instanceId);

function DriverIcon({ driver }: { readonly driver: SuperAgentConfig["drivers"][number] }) {
  return (
    <ProviderInstanceIcon
      driverKind={ProviderDriverKind.make(driver.driver)}
      displayName={driver.label}
      badgeContent="none"
      iconClassName="size-4"
    />
  );
}

export function SuperAgentDriverIcon({ config }: { readonly config: SuperAgentConfig }) {
  const driver = currentDriver(config);
  return driver === undefined ? null : <DriverIcon driver={driver} />;
}

/** One of the three pickers for the Super Agent's model, alike in its settings and the roles table. */
export function SuperAgentModelSelects({
  config,
  field,
  withIcon = false,
  className,
}: {
  readonly config: SuperAgentConfig;
  readonly field: "agent" | "model" | "effort";
  /** Where no icon stands beside the picker, like the other rows of the roles table. */
  readonly withIcon?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { drivers, providers, modelSelection: selection } = config;
  const size = className === undefined ? {} : { className };
  if (field === "agent") {
    return (
      <SettingSelect<string>
        {...size}
        label={gt`Super Agent provider`}
        value={selection?.instanceId ?? ""}
        display={currentDriver(config)?.label ?? gt`Not chosen yet`}
        disabled={config.saving || drivers.length === 0}
        options={drivers.map((driver) => ({
          value: driver.providerInstanceId,
          label: driver.label,
          icon: withIcon ? <DriverIcon driver={driver} /> : undefined,
          blocked: driver.available
            ? undefined
            : (driver.note ?? gt`Not installed or not signed in`),
        }))}
        onChange={(value) => {
          const driver = drivers.find((item) => item.providerInstanceId === value);
          const next = driver && selectAgent(driver.providerInstanceId, providers);
          if (next) void config.save({ modelSelection: next });
        }}
      />
    );
  }
  const choices = superAgentModelChoices(selection, providers, m);
  return field === "model" ? (
    <SettingSelect
      {...size}
      label={gt`Super Agent model`}
      value={choices.model}
      display={choices.modelLabel || gt`Not chosen yet`}
      disabled={config.saving || selection === null || choices.models.length === 0}
      options={choices.models}
      onChange={(slug) => {
        if (selection)
          void config.save({ modelSelection: selectModel(selection, slug, providers) });
      }}
    />
  ) : (
    <SettingSelect
      {...size}
      label={gt({ context: "reasoning effort level of a model" })`Super Agent effort`}
      value={choices.level}
      display={choices.level || gt`Default`}
      disabled={config.saving || selection === null || choices.levels.length === 0}
      options={choices.levels}
      onChange={(level) => {
        if (selection)
          void config.save({ modelSelection: selectLevel(selection, level, providers) });
      }}
    />
  );
}
