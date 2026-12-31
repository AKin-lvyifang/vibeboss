import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { createFileRoute } from "@tanstack/react-router";

import { CapabilitiesPage } from "../components/vibeboss/CapabilitiesPage";
import { VibeBossPageInSettings } from "../components/vibeboss/VibeBossShared";
import { usePrimaryEnvironmentId } from "../state/environments";

const isEnvironmentId = Schema.is(EnvironmentId);

function SettingsCapabilitiesRoute() {
  const { tab, environmentId: target } = Route.useSearch();
  const primary = usePrimaryEnvironmentId();
  const environmentId = target ?? primary;
  return (
    <VibeBossPageInSettings value>
      <CapabilitiesPage
        key={`${environmentId}:${tab}`}
        environmentId={environmentId}
        initialSection={tab}
      />
    </VibeBossPageInSettings>
  );
}

export const Route = createFileRoute("/_chat/settings/capabilities")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): {
    tab?: "plugins" | "skills" | "mcpServers";
    environmentId?: EnvironmentId;
  } => ({
    ...(raw.tab === "plugins" || raw.tab === "skills" || raw.tab === "mcpServers"
      ? { tab: raw.tab }
      : {}),
    ...(isEnvironmentId(raw.environmentId) ? { environmentId: raw.environmentId } : {}),
  }),
  component: SettingsCapabilitiesRoute,
});
