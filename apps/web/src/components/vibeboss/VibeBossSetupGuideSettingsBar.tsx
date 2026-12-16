import type { EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";
import { ArrowLeftIcon, CompassIcon } from "lucide-react";

import { useCloseAppModal } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { openSetupGuide, useSetupGuideStore } from "./VibeBossSetupGuideStore";

/**
 * The strip above Settings › Providers. Opened from the guide it leads back to it; otherwise it
 * reopens the guide. Both close Settings the way its close button does, so the guide shows next.
 */
export function VibeBossSetupGuideSettingsBar({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const awaitingSettings = useSetupGuideStore((state) => state.awaitingSettings);
  const closeAppModal = useCloseAppModal();
  return (
    // The button leads: Settings' close tooltip opens below the top-right corner and would cover it.
    <div id="setup-guide" className="flex shrink-0 items-center gap-3 border-b px-5 py-2">
      {awaitingSettings ? (
        <Button size="xs" onClick={() => void closeAppModal()}>
          <ArrowLeftIcon />
          <T>Back to setup guide</T>
        </Button>
      ) : (
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            openSetupGuide({ environmentId });
            void closeAppModal();
          }}
        >
          <CompassIcon />
          <T>Open setup guide</T>
        </Button>
      )}
      <p className="min-w-0 truncate text-xs text-muted-foreground">
        {awaitingSettings ? (
          <T>Install or sign in here, then go back to the setup guide.</T>
        ) : (
          <T>New here? The setup guide checks which agents are ready.</T>
        )}
      </p>
    </div>
  );
}
