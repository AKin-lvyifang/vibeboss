import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PluginSurface } from "~/rightPanelStore";
import { PluginFrame } from "./PluginFrame";
import { usePlugins, usePluginText } from "./usePlugins";

export default function PluginPanel({
  threadRef,
  serverThreadRef,
  projectId,
  surface,
}: {
  threadRef: ScopedThreadRef;
  serverThreadRef: ScopedThreadRef | null;
  projectId: ProjectId;
  surface: PluginSurface;
}) {
  const { environmentId } = threadRef;
  const { enabled, error } = usePlugins(environmentId);
  const text = usePluginText();
  const entry = enabled.find(
    ({ plugin }) => plugin.id === surface.pluginId && plugin.places.includes("panel"),
  );
  if (!entry) return error;
  const source = surface.source;
  const threadId = source?.threadId ?? serverThreadRef?.threadId;
  return (
    <PluginFrame
      key={entry.plugin.digest}
      environmentId={environmentId}
      name={text(entry.plugin.name)}
      initialChartType={source?.mode}
      revision={source ? 0 : entry.revision}
      input={{
        id: entry.plugin.id,
        surface: "panel",
        projectId,
        ...(threadId ? { threadId } : {}),
        ...(source ? { itemId: source.itemId } : {}),
      }}
    />
  );
}
