import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PluginListing } from "@t3tools/contracts/vibebossPlugins";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { ChartColumnIcon, Columns3Icon, PuzzleIcon } from "lucide-react";
import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { Button } from "../../ui/button";
import { PluginStartupFeedback } from "./PluginActivation";
import { usePlugins, usePluginText } from "./usePlugins";

export function PluginIcon({
  plugin,
  className,
}: {
  plugin: Pick<PluginListing, "id" | "icon">;
  className?: string;
}) {
  const Icon =
    plugin.id === "vibeboss.kanban"
      ? Columns3Icon
      : plugin.id === "vibeboss.table-chart-panel"
        ? ChartColumnIcon
        : PuzzleIcon;
  const fallback = <Icon className={className} />;
  return plugin.icon ? (
    <PluginImage key={plugin.icon} src={plugin.icon} className={className}>
      {fallback}
    </PluginImage>
  ) : (
    fallback
  );
}

function PluginImage({
  src,
  className,
  children,
}: {
  src: string;
  className?: string | undefined;
  children: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    children
  ) : (
    <img
      alt=""
      src={src}
      referrerPolicy="no-referrer"
      className={className}
      onError={() => setFailed(true)}
    />
  );
}

export function usePluginNavigation() {
  const primary = usePrimaryEnvironmentId();
  const thread = useThreadRouteRef();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (l) => l.pathname });
  const searchEnvironment = useLocation({ select: (l) => l.search.environmentId });
  const environmentId =
    thread?.environmentId ??
    (typeof searchEnvironment === "string" && searchEnvironment.trim()
      ? EnvironmentId.make(searchEnvironment)
      : primary);
  const { enabled, running, installed } = usePlugins(environmentId);
  const text = usePluginText();
  const plugins = enabled
    .filter(({ plugin }) => plugin.places.includes("side"))
    .map(({ plugin }) => ({
      id: plugin.id,
      name: text(plugin.name),
      icon: <PluginIcon plugin={plugin} />,
      active: pathname === "/vibeboss-plugin/" + plugin.id,
      open: () => {
        if (environmentId)
          void navigate({
            to: "/vibeboss-plugin/$pluginId",
            params: { pluginId: plugin.id },
            search: { environmentId },
          });
      },
    }));
  return {
    plugins,
    jobs:
      environmentId && installed?.length ? (
        <>
          <PluginStartupFeedback key={environmentId} items={installed} />
          {running.length ? <RunningPlugins environmentId={environmentId} /> : null}
        </>
      ) : null,
  };
}

function RunningPlugins({ environmentId }: { environmentId: EnvironmentId }) {
  const { running, enabled } = usePlugins(environmentId);
  const gt = useGT();
  const text = usePluginText();
  const stop = useAtomCommand(vibeBossEnvironment.plugins.stop);
  return (
    <div className="fixed right-3 bottom-3 z-50 grid max-w-full gap-1">
      {running.map(({ id, jobId, tool }) => {
        const entry = enabled.find(({ plugin }) => plugin.id === id);
        if (entry?.plugin.runtime !== "process") return null;
        return (
          <div
            key={jobId}
            role="status"
            className="flex items-center gap-2 rounded-lg border bg-popover py-1 pr-1 pl-3 text-sm shadow-sm"
          >
            <span className="min-w-0 truncate">
              {text(entry.plugin.name)} · {tool} · {gt`Running`}
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void stop({ environmentId, input: { jobId } })}
            >{gt`Stop`}</Button>
          </div>
        );
      })}
    </div>
  );
}
