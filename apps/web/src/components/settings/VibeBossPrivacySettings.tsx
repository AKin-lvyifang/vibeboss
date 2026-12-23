import { useGT } from "gt-react";
import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function VibeBossPrivacySettings() {
  const gt = useGT();
  const setting = useSearchableSetting()("daily-activity");
  const enabled = useClientSettings((settings) => settings.dailyActivityEnabled);
  return (
    <SettingsSection id="privacy" title={gt`Privacy`}>
      <SettingsRow
        {...setting}
        description={gt`Does not include conversations, code, or files.`}
        control={
          <Switch
            checked={enabled}
            onCheckedChange={(dailyActivityEnabled) =>
              void persistClientSettingsUpdate((current) => ({ ...current, dailyActivityEnabled }))
            }
            aria-label={setting.title}
          />
        }
      />
    </SettingsSection>
  );
}
