import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { MergedProjectFolder } from "@t3tools/client-runtime/state/vibeboss-project-folders";
import { useGT } from "gt-react";
import { ChevronsUpDownIcon, LaptopIcon, LayersIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function MergedProjectIcon({
  group,
  children,
}: {
  group: SidebarProjectSnapshot;
  children: ReactNode;
}) {
  if (!group.mergedFolders) return children;
  return (
    <span aria-hidden className="pointer-events-none relative inline-flex size-4.5 shrink-0">
      <span className="absolute right-0 bottom-0 size-3.5 rounded-sm border border-foreground/15 bg-input" />
      <span className="relative flex size-4 -translate-x-px -translate-y-px items-center justify-center rounded-sm bg-sidebar ring-1 ring-sidebar">
        {children}
      </span>
    </span>
  );
}

export interface SplitFolderScope {
  readonly folders: readonly MergedProjectFolder[];
  readonly selected: MergedProjectFolder | undefined;
  readonly counts: ReadonlyMap<string, number>;
  readonly onSelect: (key: string | null) => void;
}

function countFor(folder: MergedProjectFolder, counts: ReadonlyMap<string, number>) {
  return folder.memberProjectRefs.reduce(
    (sum, ref) => sum + (counts.get(scopedProjectKey(ref)) ?? 0),
    0,
  );
}

export function SplitFolderList({ scope, parent }: { scope: SplitFolderScope; parent: string }) {
  return (
    <div className="mt-0.5 mb-1 ml-4.5 flex flex-col gap-px border-l border-sidebar-border pl-2">
      {scope.folders.map((folder) => {
        const count = countFor(folder, scope.counts);
        return (
          <SharedTooltipTrigger
            key={folder.key}
            label={`${folder.name} · ${folder.machine}`}
            render={
              <button
                type="button"
                data-sidebar-row={`split-folder:${folder.key}`}
                data-sidebar-parent={parent}
                aria-current={scope.selected === folder}
                onClick={() => scope.onSelect(folder.key)}
                className="flex h-7.5 w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-muted-foreground text-xs outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-current:bg-sidebar-row-active aria-current:font-medium aria-current:text-sidebar-foreground"
              />
            }
          >
            <ProjectFavicon
              project={folder.project}
              monogramTitle={folder.name}
              className="size-3.5 shrink-0"
            />
            <span className="min-w-0 truncate" dir="auto">
              {folder.name}
            </span>
            {folder.remote ? <LaptopIcon aria-hidden className="size-3.5 shrink-0" /> : null}
            {folder.duplicate ? (
              <span
                className="max-w-18 shrink-0 truncate font-normal text-muted-foreground text-2xs"
                dir="auto"
              >
                {folder.machine}
              </span>
            ) : null}
            <span
              className={cn(
                "ml-auto shrink-0 font-normal text-muted-foreground text-2xs tabular-nums",
                count === 0 && "opacity-65",
              )}
            >
              {count}
            </span>
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}

export function SplitFolderTitle({
  group,
  scope,
}: {
  group: SidebarProjectSnapshot;
  scope: SplitFolderScope;
}) {
  const gt = useGT();
  const { folders, selected, counts } = scope;
  const all = gt`All environments`;
  const title = selected?.name ?? group.displayName;
  const subtitle =
    selected?.machine ??
    (folders.every((folder) => folder.name === folders[0]?.name)
      ? `${all} · ${folders.map((folder) => folder.machine).join(" / ")}`
      : folders.map((folder) => folder.name).join(" + "));
  const label = gt`Switch workspace environment`;
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-expanded:bg-sidebar-row-hover"
          />
        }
        aria-label={`${label} · ${title} · ${subtitle}`}
      >
        {selected ? (
          <ProjectFavicon
            project={selected.project}
            monogramTitle={selected.name}
            className="size-4 shrink-0"
          />
        ) : (
          <MergedProjectIcon group={group}>
            <ProjectFavicon project={group} className="size-4" />
          </MergedProjectIcon>
        )}
        <SharedTooltipTrigger
          label={`${title} · ${subtitle}`}
          render={<span className="flex min-w-0 flex-1 flex-col" />}
        >
          <span className="flex min-w-0 items-center gap-1 font-medium text-sm leading-tight">
            <span className="truncate" dir="auto">
              {title}
            </span>
            <ChevronsUpDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          </span>
          <span className="flex min-w-0 items-center gap-1 text-muted-foreground text-2xs leading-tight">
            {selected?.remote ? <LaptopIcon aria-hidden className="size-3 shrink-0" /> : null}
            <span className="truncate" dir="ltr">
              {subtitle}
            </span>
          </span>
        </SharedTooltipTrigger>
      </MenuTrigger>
      <MenuPopup align="start">
        <div className="w-68">
          <MenuGroup>
            <MenuGroupLabel>{label}</MenuGroupLabel>
            <MenuRadioGroup
              value={selected?.key ?? ""}
              onValueChange={(value) => scope.onSelect(value || null)}
            >
              <MenuRadioItem value="" closeOnClick>
                <span className="flex items-center gap-2">
                  <LayersIcon aria-hidden />
                  {all}
                  <span className="ml-auto text-muted-foreground text-xs tabular-nums">
                    {folders.reduce((sum, folder) => sum + countFor(folder, counts), 0)}
                  </span>
                  <span className="size-4">
                    <MenuRadioItemIndicator />
                  </span>
                </span>
              </MenuRadioItem>
              <MenuSeparator />
              {folders.map((folder) => (
                <MenuRadioItem key={folder.key} value={folder.key} closeOnClick>
                  <span className="flex items-center gap-2">
                    <ProjectFavicon
                      project={folder.project}
                      monogramTitle={folder.name}
                      className="size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      <bdi>{folder.name}</bdi>
                      <span className="flex items-center gap-1 text-muted-foreground text-2xs">
                        <LaptopIcon aria-hidden className="size-3" />
                        <bdi>{folder.machine}</bdi>
                      </span>
                    </span>
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {countFor(folder, counts)}
                    </span>
                    <span className="size-4">
                      <MenuRadioItemIndicator />
                    </span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
            <MenuSeparator />
            <div className="px-2 py-1 text-muted-foreground text-2xs wrap-anywhere" dir="auto">
              {group.displayName}
            </div>
          </MenuGroup>
        </div>
      </MenuPopup>
    </Menu>
  );
}

export function EmptyMergedFolder({
  folder,
  onNewThread,
}: {
  folder: MergedProjectFolder;
  onNewThread: () => void;
}) {
  const gt = useGT();
  return (
    <>
      <LaptopIcon aria-hidden className="size-5" />
      <span className="max-w-full text-muted-foreground wrap-anywhere">{gt`No threads in ${{ folder: folder.name }} (${{ machine: folder.machine }}) yet`}</span>
      <Button
        variant="outline"
        size="sm"
        onClick={onNewThread}
      >{gt`New thread on ${{ machine: folder.machine }}`}</Button>
    </>
  );
}
