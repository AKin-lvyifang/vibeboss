import { useNavigate, useParams } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDownIcon, FolderOpenIcon, Trash2Icon } from "lucide-react";
import { useState, type MouseEvent } from "react";

import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { persistClientSettingsUpdate, useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import {
  SAMPLE_THREAD_SLUGS,
  SAMPLE_THREAD_TITLES,
  type SampleThreadSlug,
} from "./sampleProjectData";

const setSampleProjectHidden = (hidden: boolean) =>
  persistClientSettingsUpdate((current) => ({ ...current, sampleProjectHidden: hidden }));

/**
 * The sample project under the sidebar's threads, shown once onboarding is done until the user
 * removes it. It is not a project: it never syncs and no project list or count includes it.
 */
export function VibeBossSampleProjectSidebar() {
  const gt = useGT();
  const visible = useClientSettings(
    (settings) => settings.onboardingCompletedAt !== null && !settings.sampleProjectHidden,
  );
  const navigate = useNavigate();
  const { sampleSlug } = useParams({ strict: false });
  const [collapsed, setCollapsed] = useState(false);
  if (!visible) return null;
  const remove = async () => {
    await setSampleProjectHidden(true);
    if (sampleSlug !== undefined) void navigate({ to: "/" });
    const toastId = toastManager.add({
      type: "success",
      title: gt`Sample project removed`,
      description: gt`You can show it again in Settings › General.`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          void setSampleProjectHidden(false);
        },
      },
    });
  };
  const openMenu = async (event: MouseEvent) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const action = await api.contextMenu.show(
      [{ id: "remove", label: gt`Remove sample project`, destructive: true, icon: "trash" }],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (action === "remove") await remove();
  };
  const open = (slug: SampleThreadSlug) =>
    void navigate({ to: "/sample/$sampleSlug", params: { sampleSlug: slug } });
  return (
    <ul className="mt-4 flex list-none flex-col gap-px px-2 pb-2" data-sample-project="">
      <li className="group/sample-project relative list-none">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
          onContextMenu={(event) => void openMenu(event)}
          className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <FolderOpenIcon className="pointer-events-none size-4 shrink-0 text-sidebar-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90">
            {gt`Sample project`}
          </span>
          {/* Room for the remove button while it shows. */}
          <span className="hidden w-5 shrink-0 group-focus-within/sample-project:block group-hover/sample-project:block pointer-coarse:block" />
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
              collapsed && "-rotate-90",
            )}
          />
        </button>
        <span className="absolute inset-y-0 right-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/sample-project:opacity-100 pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Remove sample project`}
                onClick={() => void remove()}
              />
            }
            label={gt`Remove sample project`}
          >
            <Trash2Icon aria-hidden />
          </SharedTooltipTrigger>
        </span>
      </li>
      {collapsed
        ? null
        : SAMPLE_THREAD_SLUGS.map((slug) => {
            const active = sampleSlug === slug;
            return (
              <li key={slug} className="list-none">
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => open(slug)}
                  onContextMenu={(event) => void openMenu(event)}
                  className={cn(
                    "group/sidebar-row relative flex h-9 w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-md px-2.5 ps-9 text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active
                      ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                      : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate text-start text-sm font-medium">
                    {SAMPLE_THREAD_TITLES[slug]}
                  </span>
                </button>
              </li>
            );
          })}
    </ul>
  );
}
