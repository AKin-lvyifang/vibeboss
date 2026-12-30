import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { InfoIcon } from "lucide-react";
import { useEffect } from "react";
import { isElectron } from "~/env";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { Button } from "../../ui/button";
import { SidebarInset } from "../../ui/sidebar";
import { Spinner } from "../../ui/spinner";
import { usePlugins, usePluginText } from "./usePlugins";
import { PluginFrame } from "./PluginFrame";

export function PluginPage({
  environmentId,
  id,
}: {
  environmentId: EnvironmentId | null;
  id: string;
}) {
  const { enabled, ready, error, supported, capabilities } = usePlugins(environmentId);
  const entry = enabled.find(({ plugin }) => plugin.id === id && plugin.places.includes("side"));
  const gt = useGT();
  const text = usePluginText();
  const navigate = useNavigate();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a disabled or removed plugin no longer owns a route.
  useEffect(() => {
    if (ready && !entry && environmentId)
      void navigate({ to: "/community", search: { tab: "plugins", environmentId }, replace: true });
  }, [ready, entry, environmentId, navigate]);
  const title = entry ? text(entry.plugin.name) : gt`Plugins`;
  const details = gt`Plugin details`;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="min-w-0 flex-1 truncate font-medium text-sm">{title}</h1>
        {entry && environmentId ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={details}
            title={details}
            onClick={() =>
              void navigate({
                to: "/community",
                search: { tab: "plugins", environmentId, plugin: id },
              })
            }
          >
            <InfoIcon />
          </Button>
        ) : null}
      </WorkspacePageHeader>
      {entry && environmentId ? (
        <PluginFrame
          key={environmentId + ":" + id + ":" + entry.plugin.digest}
          environmentId={environmentId}
          name={title}
          input={{ id, surface: "side" }}
          revision={entry.revision}
        />
      ) : (
        <div className="grid flex-1 place-items-center text-muted-foreground text-sm">
          {error ?? (capabilities && !supported ? gt`Plugin unavailable` : <Spinner />)}
        </div>
      )}
    </SidebarInset>
  );
}
