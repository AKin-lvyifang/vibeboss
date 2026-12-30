import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PluginListing } from "@t3tools/contracts/vibebossPlugins";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useEffect } from "react";
import { useClosedViewStore } from "~/closedViewStore";
import { useRightPanelStore, type RightPanelSurface } from "~/rightPanelStore";
import { Button } from "../../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../../ui/menu";
import { PluginIcon } from "./PluginNavigation";
import { usePlugins, usePluginText } from "./usePlugins";

export interface PluginAction {
  plugin: PluginListing;
  name: string;
  open: () => void;
}

export function usePluginActions(
  thread: ScopedThreadRef | null,
  surfaces: readonly RightPanelSurface[],
  onRoute: boolean,
) {
  const { enabled, ready } = usePlugins(thread?.environmentId ?? null);
  const text = usePluginText();
  const router = useRouter();
  const requested = useLocation({
    select: (location) =>
      onRoute ? new URLSearchParams(location.searchStr).get("pluginPanel") : null,
  });
  const actions: PluginAction[] = thread
    ? enabled
        .filter(({ plugin }) => plugin.places.includes("panel"))
        .map(({ plugin }) => {
          const name = text(plugin.name);
          return {
            plugin,
            name,
            open: () => useRightPanelStore.getState().openPlugin(thread, plugin.id, name),
          };
        })
    : [];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconcile saved tabs with the server's enabled set and consume a community launch once.
  useEffect(() => {
    if (!ready || !thread) return;
    for (const surface of surfaces) {
      if (
        surface.kind === "plugin" &&
        !actions.some(({ plugin }) => plugin.id === surface.pluginId)
      ) {
        useRightPanelStore.getState().closeSurface(thread, surface.id);
        useClosedViewStore.getState().forget({ kind: "panel-tab", threadRef: thread, surface });
      }
    }
    if (!requested) return;
    const location = router.state.location;
    const params = new URLSearchParams(location.searchStr);
    if (params.get("pluginPanel") !== requested) return;
    params.delete("pluginPanel");
    actions.find(({ plugin }) => plugin.id === requested)?.open();
    void router.navigate({
      href:
        location.pathname +
        (params.size ? "?" + params.toString() : "") +
        (location.hash ? "#" + location.hash : ""),
      replace: true,
    });
  }, [actions, ready, requested, router, surfaces, thread]);
  return actions;
}

export function PluginPanelItems({
  actions,
  launcher = false,
  standalone = false,
}: {
  actions: readonly PluginAction[] | undefined;
  launcher?: boolean;
  standalone?: boolean;
}) {
  const gt = useGT();
  if (!actions?.length) return null;
  if (launcher)
    return (
      <>
        <div className="mt-2 px-2.5 py-1 text-muted-foreground text-xs">{gt`Plugins`}</div>
        {actions.map(({ plugin, name, open }) => (
          <button
            className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm hover:bg-accent/60"
            key={plugin.id}
            type="button"
            onClick={open}
          >
            <PluginIcon plugin={plugin} className="size-4 shrink-0" />
            <span className="truncate">{name}</span>
          </button>
        ))}
      </>
    );
  return (
    <>
      {!standalone && <MenuSeparator />}
      <MenuGroup>
        <MenuGroupLabel>{gt`Plugins`}</MenuGroupLabel>
        {actions.map(({ plugin, name, open }) => (
          <MenuItem key={plugin.id} onClick={open}>
            <PluginIcon plugin={plugin} className="size-4 shrink-0" />
            <span className="truncate">{name}</span>
          </MenuItem>
        ))}
      </MenuGroup>
    </>
  );
}

export function PluginPanelTrigger({ actions }: { actions: readonly PluginAction[] | undefined }) {
  const gt = useGT();
  if (!actions?.length) return null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Add panel`}
            className="shrink-0 [-webkit-app-region:no-drag]"
          />
        }
      >
        <PlusIcon />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={6}>
        <PluginPanelItems actions={actions} standalone />
      </MenuPopup>
    </Menu>
  );
}
