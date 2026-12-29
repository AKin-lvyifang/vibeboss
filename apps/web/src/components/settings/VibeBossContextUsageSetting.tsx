import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function VibeBossContextUsageSetting() {
  const gt = useGT();
  const setting = useSearchableSetting()("show-context-usage");
  const enabled = useScopedSettings((settings) => settings.showContextUsage);
  const updateSettings = useUpdateScopedSettings();
  const defaultValue = DEFAULT_CLIENT_SETTINGS.showContextUsage;

  return (
    <SettingsRow
      {...setting}
      description={gt`Show a ring in the composer. Click it to view usage and compact context.`}
      resetAction={
        enabled !== defaultValue ? (
          <SettingResetButton
            ariaLabel={gt`Reset context usage display to default`}
            onClick={() => updateSettings({ showContextUsage: defaultValue })}
          />
        ) : null
      }
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => updateSettings({ showContextUsage: checked })}
          aria-label={setting.title}
        />
      }
    />
  );
}
