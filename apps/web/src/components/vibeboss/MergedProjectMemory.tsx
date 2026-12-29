import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  preferredMergedFolder,
  type MergedProjectFolder,
} from "@t3tools/client-runtime/state/vibeboss-project-folders";
import { LaptopIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useSidebarProjectGroups } from "~/hooks/useSidebarProjectGroups";
import { cn } from "~/lib/utils";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type MemorySurface,
} from "~/rightPanelStore";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { useUiStateStore } from "~/uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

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

function useMemoryFolders(surface: MemorySurface) {
  const excluded = useUiStateStore((state) => state.sidebarExcludedEnvironmentIds);
  const groups = useSidebarProjectGroups(new Set(excluded));
  const folders = groups.find((group) =>
    group.mergedFolders?.some((folder) => containsSurface(folder, surface)),
  )?.mergedFolders;
  return { folders, selected: folders?.find((folder) => containsSurface(folder, surface)) };
}

export function MemoryFolderTitle({
  surface,
  children,
}: {
  surface: MemorySurface;
  children: (name: string | undefined) => ReactNode;
}) {
  const { selected } = useMemoryFolders(surface);
  return children(selected?.name);
}

export function ProjectMemoryFolders({
  children,
  surface,
  threadRef,
}: {
  children: ReactNode;
  surface: MemorySurface;
  threadRef: ScopedThreadRef;
}) {
  const { folders, selected } = useMemoryFolders(surface);
  if (!folders) return children;
  return (
    <div className="@container/merged-memory flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b bg-sidebar px-3 py-2">
        {folders.map((folder) => (
          <SharedTooltipTrigger
            key={folder.key}
            label={`${folder.name} · ${folder.machine}`}
            render={
              <button
                type="button"
                aria-pressed={folder === selected}
                onClick={() => {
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
                }}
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
      {children}
    </div>
  );
}
