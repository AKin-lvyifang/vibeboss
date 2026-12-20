import { createFileRoute } from "@tanstack/react-router";

import { CapabilitiesPage } from "../components/vibeboss/CapabilitiesPage";
import { VibeBossPageInSettings } from "../components/vibeboss/VibeBossShared";

function SettingsCapabilitiesRoute() {
  return (
    <VibeBossPageInSettings value>
      <CapabilitiesPage />
    </VibeBossPageInSettings>
  );
}

export const Route = createFileRoute("/_chat/settings/capabilities")({
  component: SettingsCapabilitiesRoute,
});
