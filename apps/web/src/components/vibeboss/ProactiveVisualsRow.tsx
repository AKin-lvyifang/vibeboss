import { useGT } from "gt-react";

import { ScopedSwitch } from "../settings/ScopedSwitch";
import { SettingsRow } from "../settings/settingsLayout";
import { useSearchableSetting } from "../settings/settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "../settings/useScopedSettings";

export function ProactiveVisualsRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("proactive-visuals-beta")}
      settingKeys={["proactiveVisualsEnabled"]}
      description={gt`Agents explain complex questions with an inline visual on their own. When off, they still draw when you ask or chart data trends and comparisons. Applies to new threads.`}
      control={
        <ScopedSwitch
          settingKeys={["proactiveVisualsEnabled"]}
          checked={settings.proactiveVisualsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ proactiveVisualsEnabled: Boolean(checked) })
          }
          aria-label={gt`Draw complex answers`}
        />
      }
    />
  );
}
