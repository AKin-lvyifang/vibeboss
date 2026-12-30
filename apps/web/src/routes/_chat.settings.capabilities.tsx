import { createFileRoute } from "@tanstack/react-router";

import { CapabilitiesPage } from "../components/vibeboss/CapabilitiesPage";
import { VibeBossPageInSettings } from "../components/vibeboss/VibeBossShared";

function SettingsCapabilitiesRoute() {
  const { tab } = Route.useSearch();
  return (
    <VibeBossPageInSettings value>
      <CapabilitiesPage key={tab} initialSection={tab} />
    </VibeBossPageInSettings>
  );
}

export const Route = createFileRoute("/_chat/settings/capabilities")({
  validateSearch: (raw: Record<string, unknown>): { tab?: "plugins" | "skills" } =>
    raw.tab === "plugins" || raw.tab === "skills" ? { tab: raw.tab } : {},
  component: SettingsCapabilitiesRoute,
});
