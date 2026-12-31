import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";
import { PluginPage } from "../components/vibeboss/plugins/PluginPage";
import { usePrimaryEnvironmentId } from "../state/environments";

export const Route = createFileRoute("/_chat/vibeboss-plugin/$pluginId")({
  validateSearch: (raw: Record<string, unknown>): { environmentId?: EnvironmentId } =>
    typeof raw.environmentId === "string" && raw.environmentId.trim()
      ? { environmentId: EnvironmentId.make(raw.environmentId.trim()) }
      : {},
  component: PluginRoute,
});

function PluginRoute() {
  const { pluginId } = Route.useParams();
  const { environmentId } = Route.useSearch();
  const primary = usePrimaryEnvironmentId();
  return <PluginPage id={pluginId} environmentId={environmentId ?? primary} />;
}
