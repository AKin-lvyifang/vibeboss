import { useGT } from "gt-react";
import { RotateCcwIcon } from "lucide-react";

import { Button } from "../ui/button";
import { openOnboarding } from "../vibeboss/VibeBossOnboardingStore";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** First row of Settings › General: replays the quick-start comic from chapter 0. */
export function VibeBossOnboardingSettingsSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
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
    </SettingsSection>
  );
}
