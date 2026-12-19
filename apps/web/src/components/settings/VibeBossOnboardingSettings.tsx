import { useGT } from "gt-react";
import { RotateCcwIcon } from "lucide-react";

import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { openOnboarding } from "../vibeboss/VibeBossOnboardingStore";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** First rows of Settings › General: replays the quick-start comic and shows the sample project. */
export function VibeBossOnboardingSettingsSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const sampleProjectHidden = useClientSettings((settings) => settings.sampleProjectHidden);
  return (
    <SettingsSection id="onboarding" title={gt`Onboarding guide`} hideTitle>
      <SettingsRow
        {...setting("onboarding-guide")}
        description={gt`Watch the quick-start comic again from the first chapter.`}
        control={
          <Button size="sm" variant="outline" onClick={() => openOnboarding({ chapter: 0 })}>
            <RotateCcwIcon />
            {gt({ context: "verb, replays the onboarding guide" })`Replay`}
          </Button>
        }
      />
      <SettingsRow
        {...setting("sample-project")}
        description={gt`Show five read-only sample threads in the sidebar.`}
        control={
          <Switch
            checked={!sampleProjectHidden}
            onCheckedChange={(checked) =>
              void persistClientSettingsUpdate((current) => ({
                ...current,
                sampleProjectHidden: !checked,
              }))
            }
            aria-label={gt`Show sample project`}
          />
        }
      />
    </SettingsSection>
  );
}
