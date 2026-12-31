import { autoStartHours } from "@t3tools/client-runtime/vibeboss-super-agent";
import { useGT } from "gt-react";

import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { Switch } from "~/components/ui/switch";
import { SettingLine } from "./parts";
import { type SuperAgentConfig, useSuperAgentConfig } from "./useSuperAgentConfig";

/** Built in, so it stands before the user's own scheduled tasks and cannot be deleted. */
export function AutoStartRow() {
  const config = useSuperAgentConfig();
  return config.loading ? null : <AutoStartRowView config={config} />;
}

export function AutoStartRowView({ config }: { readonly config: SuperAgentConfig }) {
  const gt = useGT();
  const { autoStart, locked, saving, save } = config;
  const hours = autoStartHours(autoStart);
  return (
    <SettingsGroup>
      <SettingLine
        title={gt`Super Agent starts tasks`}
        description={
          autoStart.enabled
            ? gt`Built in · ${{ hours }}, checks every hour`
            : gt`Built in · ${{ hours }}, checks every hour · Paused`
        }
        locked={locked}
      >
        <Switch
          checked={autoStart.enabled}
          disabled={saving}
          aria-label={gt`Start tasks automatically`}
          onCheckedChange={(enabled) => void save({ autoStart: { ...autoStart, enabled } })}
        />
      </SettingLine>
    </SettingsGroup>
  );
}
