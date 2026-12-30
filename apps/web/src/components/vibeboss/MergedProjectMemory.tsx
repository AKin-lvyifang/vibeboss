import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  mergedMemorySync,
  preferredMergedFolder,
  type MergedProjectFolder,
} from "@t3tools/client-runtime/state/vibeboss-project-folders";
import { useGT } from "gt-react";
import { LaptopIcon, Link2OffIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useSidebarProjectGroups } from "~/hooks/useSidebarProjectGroups";
import { cn } from "~/lib/utils";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type MemorySurface,
} from "~/rightPanelStore";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { useUiStateStore } from "~/uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { MemorySyncBar } from "./MemorySyncBar";

function containsSurface(folder: MergedProjectFolder, surface: MemorySurface) {
  return folder.memberProjectRefs.some(
    (ref) => ref.environmentId === surface.environmentId && ref.projectId === surface.projectId,
  );
}

export function openSidebarProjectMemory(
  ref: ScopedThreadRef,
  group: SidebarProjectSnapshot,
  selected: MergedProjectFolder | undefined,
) {
  const store = useRightPanelStore.getState();
  const folders = group.mergedFolders;
  const target = (preferredMergedFolder(folders, selected) ?? folders?.[0])?.project ?? group;
  const existing =
    folders &&
    selectThreadRightPanelState(store.byThreadKey, ref).surfaces.find(
      (surface) =>
        surface.kind === "memory" && folders.some((folder) => containsSurface(folder, surface)),
    );
  store.openMemory(
    ref,
    { environmentId: target.environmentId, projectId: target.id },
    existing?.id,
  );
}

function useMemoryFolders(surface: MemorySurface, visible: boolean) {
  const excluded = useUiStateStore((state) => state.sidebarExcludedEnvironmentIds);
  const groups = useSidebarProjectGroups(new Set(excluded));
  const group = groups.find((group) =>
    group.mergedFolders?.some((folder) => containsSurface(folder, surface)),
  );
  const folders = group?.mergedFolders;
  const selected = folders?.find((folder) => containsSurface(folder, surface));
  // The local folder sorts first. Inspecting the other computer must not switch sync groups.
  const environment = useEnvironment(
    visible ? (folders?.[0]?.project.environmentId ?? null) : null,
  );
  const live = useEnvironmentQuery(
    environment?.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.linkFileSync
      ? vibeBossEnvironment.sync.subscribe({ environmentId: environment.environmentId, input: {} })
      : null,
  );
  const state = live.isSuccess ? live.data : null;
  const sync = folders ? mergedMemorySync(state, folders) : null;
  return {
    folders,
    selected,
    state,
    sync,
    title: sync && sync.status !== "off" ? group?.displayName : selected?.name,
  };
}

export function MemoryFolderTitle({
  surface,
  visible,
  children,
}: {
  surface: MemorySurface;
  visible: boolean;
  children: (name: string | undefined) => ReactNode;
}) {
  const { title } = useMemoryFolders(surface, visible);
  return children(title);
}

export function ProjectMemoryFolders({
  children,
  surface,
  threadRef,
  visible,
}: {
  children: ReactNode;
  surface: MemorySurface;
  threadRef: ScopedThreadRef;
  visible: boolean;
}) {
  const gt = useGT();
  const { folders, selected, state, sync } = useMemoryFolders(surface, visible);
  if (!folders || !selected) return children;
  const select = (folder: MergedProjectFolder) => {
    if (folder === selected) return;
    useRightPanelStore.getState().openMemory(
      threadRef,
      {
        environmentId: folder.project.environmentId,
        projectId: folder.project.id,
        ...(surface.view === undefined ? {} : { view: surface.view }),
      },
      surface.id,
    );
  };
  return (
    <div className="@container/merged-memory flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b bg-sidebar px-3 py-2 text-xs">
        {state && sync && sync.status !== "off" ? (
          <MemorySyncBar
            folders={folders}
            selected={selected}
            onSelect={select}
            state={state}
            sync={sync}
          />
        ) : (
          <>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
              {folders.map((folder) => (
                <SharedTooltipTrigger
                  key={folder.key}
                  label={`${folder.name} · ${folder.machine}`}
                  render={
                    <button
                      type="button"
                      aria-pressed={folder === selected}
                      onClick={() => select(folder)}
                      className={cn(
                        "flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @max-md/merged-memory:h-8",
                        folder === selected
                          ? "bg-sidebar-row-active font-medium text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    />
                  }
                >
                  {folder.remote ? (
                    <LaptopIcon aria-hidden className="size-3.5 shrink-0" />
                  ) : (
                    <ProjectFavicon
                      project={folder.project}
                      monogramTitle={folder.name}
                      className="size-4 shrink-0"
                    />
                  )}
                  <span className="max-w-48 truncate @max-md/merged-memory:max-w-32" dir="auto">
                    {folder.name}
                  </span>
                  {folder.duplicate ? (
                    <span className="max-w-24 shrink-0 truncate" dir="auto">
                      · {folder.machine}
                    </span>
                  ) : null}
                </SharedTooltipTrigger>
              ))}
            </div>
            {sync?.status === "off" ? (
              <SharedTooltipTrigger
                label={gt`Project memory is not synced. Each computer keeps its own copy.`}
                render={
                  <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground" />
                }
              >
                <Link2OffIcon aria-hidden className="size-3.5" />
                {gt`Not synced`}
              </SharedTooltipTrigger>
            ) : null}
          </>
        )}
      </div>
      {children}
    </div>
  );
}
