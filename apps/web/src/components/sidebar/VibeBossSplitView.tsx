import { T, useGT, Var } from "gt-react";
import {
  CircleDashedIcon,
  Columns2Icon,
  ListFilterIcon,
  ListPlusIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { CustomSection } from "../../vibebossSplitView";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  MergedProjectIcon,
  SplitFolderList,
  SplitFolderTitle,
  type SplitFolderScope,
} from "../vibeboss/MergedProjectFolders";
import { SidebarProjectMemoryButton } from "../vibeboss/SidebarProjectMemoryButton";
import {
  moveSidebarRowToken,
  withoutSidebarRowItem,
  type SidebarRowLayout,
} from "./sidebarRowLayout";
import {
  NO_SPLIT_COUNTS,
  type SplitCounts,
  type SplitThreadTab,
  type SplitTimeRange,
} from "./vibebossSplitThreads.logic";

/** The project already labels the column. Move the title up beside the time. */
export function singleProjectCardLayout(layout: SidebarRowLayout) {
  const withoutProject = withoutSidebarRowItem(
    withoutSidebarRowItem(layout, "projectIcon"),
    "projectName",
  );
  return moveSidebarRowToken(withoutProject, "title", "top", 0);
}

function IconAction({
  label,
  active = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant={active ? "secondary" : "ghost-muted"}
            aria-label={label}
            aria-pressed={active}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function SplitToggle(props: { split: boolean; onToggleSplit: () => void }) {
  const gt = useGT();
  return (
    <IconAction label={gt`Split by project`} active={props.split} onClick={props.onToggleSplit}>
      <Columns2Icon aria-hidden />
    </IconAction>
  );
}

export function ProjectsHeading(props: {
  split: boolean;
  isMobile: boolean;
  projectScope: ReactNode;
  onToggleSplit: () => void;
  tab: SplitThreadTab;
  onTabChange: (tab: SplitThreadTab) => void;
  tabCounts: Record<SplitThreadTab, number>;
  range: SplitTimeRange;
  onRangeChange: (range: SplitTimeRange) => void;
}) {
  return (
    <div
      className={cn("mt-3 border-t border-sidebar-border pt-2", props.split && "border-b pb-1.5")}
    >
      <div className="flex h-8 items-center gap-1 pr-1">
        <div className="flex min-w-0 flex-1 items-center">{props.projectScope}</div>
        {!props.split ? (
          <ThreadRangeMenu
            iconOnly
            tab={props.tab}
            range={props.range}
            onRangeChange={props.onRangeChange}
          />
        ) : null}
        {!props.isMobile ? (
          <SplitToggle split={props.split} onToggleSplit={props.onToggleSplit} />
        ) : null}
      </div>
      {!props.split ? (
        <div className="scrollbar-none flex items-center overflow-x-auto border-b border-sidebar-border py-1.5">
          <ThreadTabs
            size="tab-compact"
            tab={props.tab}
            onTabChange={props.onTabChange}
            tabCounts={props.tabCounts}
          />
        </div>
      ) : null}
    </div>
  );
}

/** Waiting, unread and running counts; a zero stays out. */
function SplitCountMarks(props: { counts: SplitCounts; className?: string }) {
  const gt = useGT();
  const { attention, unread, running } = props.counts;
  if (attention + unread + running === 0) return null;
  return (
    <span
      className={cn(
        "ml-auto flex shrink-0 items-center gap-2 text-muted-foreground text-xs tabular-nums",
        props.className,
      )}
    >
      {attention > 0 ? (
        <span
          role="img"
          aria-label={gt`${{ count: attention }} waiting on you`}
          className="inline-flex items-center gap-1 font-semibold text-warning-foreground"
        >
          <span aria-hidden className="size-1.5 rounded-full bg-warning" />
          {attention}
        </span>
      ) : null}
      {unread > 0 ? (
        <span
          role="img"
          aria-label={gt`${{ count: unread }} unread`}
          className="inline-flex items-center gap-1 font-semibold text-primary"
        >
          <span aria-hidden className="size-1.5 rounded-full bg-primary" />
          {unread}
        </span>
      ) : null}
      {running > 0 ? (
        <span
          role="img"
          aria-label={gt`${{ count: running }} running`}
          className="inline-flex items-center gap-1"
        >
          <CircleDashedIcon aria-hidden className="size-3" />
          {running}
        </span>
      ) : null}
    </span>
  );
}

const SPLIT_ROW_CLASS_NAME =
  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const splitRowStateClassName = (selected: boolean) =>
  selected
    ? "bg-sidebar-row-active font-medium text-sidebar-foreground"
    : "text-sidebar-foreground/90 hover:bg-sidebar-row-hover";

/** The split view's first column: projects whose threads can fill the second column. */
export function SplitProjectList(props: {
  groups: ReadonlyArray<SidebarProjectSnapshot>;
  renderEnvironmentBadge: (group: SidebarProjectSnapshot) => ReactNode;
  selectedKey: string | null;
  folderScope: SplitFolderScope | null;
  countsByProject: ReadonlyMap<string, SplitCounts>;
  onSelect: (group: SidebarProjectSnapshot) => void;
  onOpenMemory: (group: SidebarProjectSnapshot) => void;
}) {
  return (
    <ul className="flex flex-col gap-px px-2 pb-2">
      {props.groups.map((group) => (
        <SplitProjectRow
          key={group.projectKey}
          group={group}
          environmentBadge={props.renderEnvironmentBadge(group)}
          selected={props.selectedKey === group.projectKey && !props.folderScope?.selected}
          folderScope={props.selectedKey === group.projectKey ? props.folderScope : null}
          counts={props.countsByProject.get(group.projectKey) ?? NO_SPLIT_COUNTS}
          onSelect={props.onSelect}
          onOpenMemory={props.onOpenMemory}
        />
      ))}
    </ul>
  );
}

function SplitProjectRow(props: {
  group: SidebarProjectSnapshot;
  environmentBadge: ReactNode;
  selected: boolean;
  folderScope: SplitFolderScope | null;
  counts: SplitCounts;
  onSelect: (group: SidebarProjectSnapshot) => void;
  onOpenMemory: (group: SidebarProjectSnapshot) => void;
}) {
  const { group } = props;
  const memoryTarget = props.folderScope?.selected?.project ?? group;
  const rowId = `split-project:${group.projectKey}`;
  const [touched, setTouched] = useState(false);
  return (
    <li className="list-none">
      <div
        className="group/split-project relative"
        onPointerEnter={() => setTouched(true)}
        onFocus={() => setTouched(true)}
      >
        <button
          type="button"
          data-sidebar-row={rowId}
          aria-current={props.selected}
          onClick={() => props.onSelect(group)}
          className={cn(SPLIT_ROW_CLASS_NAME, splitRowStateClassName(props.selected))}
        >
          <MergedProjectIcon group={group}>
            <ProjectFavicon project={group} className="size-4 shrink-0" />
          </MergedProjectIcon>
          <span className="flex min-w-0 flex-1 items-center gap-1.5 group-hover/split-project:pr-6 group-has-[[data-sidebar-action-for]:focus]/split-project:pr-6 pointer-coarse:pr-6">
            <span className="min-w-0 truncate">{group.displayName}</span>
            {props.environmentBadge}
          </span>
          {/* The memory button takes this place on hover. */}
          <SplitCountMarks
            counts={props.counts}
            className="group-focus-within/split-project:invisible group-hover/split-project:invisible pointer-coarse:invisible"
          />
        </button>
        <span className="absolute inset-y-0 right-1.5 flex items-center opacity-0 focus-within:opacity-100 group-hover/split-project:opacity-100 pointer-coarse:opacity-100">
          <SidebarProjectMemoryButton
            environmentId={memoryTarget.environmentId}
            projectId={memoryTarget.id}
            projectName={group.displayName}
            rowId={rowId}
            active={touched}
            onOpen={() => props.onOpenMemory(group)}
          />
        </span>
      </div>
      {props.folderScope ? <SplitFolderList scope={props.folderScope} parent={rowId} /> : null}
    </li>
  );
}

function useSplitRangeLabels(): Record<SplitTimeRange, string> {
  const gt = useGT();
  return {
    today: gt({ context: "thread list time filter" })`Today`,
    "3d": gt({ context: "thread list time filter" })`Last 3 days`,
    "7d": gt({ context: "thread list time filter" })`Last 7 days`,
    all: gt({ context: "thread list time filter" })`All time`,
  };
}

const SPLIT_RANGES: ReadonlyArray<SplitTimeRange> = ["today", "3d", "7d", "all"];
const SPLIT_TABS: ReadonlyArray<SplitThreadTab> = ["all", "attention", "unread", "running"];

/** How far back the All tab lists read threads. */
function ThreadRangeMenu(props: {
  iconOnly?: boolean;
  tab: SplitThreadTab;
  range: SplitTimeRange;
  onRangeChange: (range: SplitTimeRange) => void;
}) {
  const gt = useGT();
  const rangeLabels = useSplitRangeLabels();
  const narrowed = props.range !== "all";
  return (
    // Hidden, not removed, off the All tab: the title keeps its width.
    <span className={cn("flex shrink-0", props.tab !== "all" && "invisible")}>
      <Menu>
        <MenuTrigger
          render={
            props.iconOnly ? (
              <Button size="icon-xs" variant={narrowed ? "secondary" : "ghost-muted"} />
            ) : (
              <Button size="xs" variant="ghost-muted" />
            )
          }
          aria-label={gt`Time range for read threads: ${{ range: rangeLabels[props.range] }}`}
        >
          <ListFilterIcon
            aria-hidden
            className={props.iconOnly && narrowed ? "text-primary" : undefined}
          />
          {props.iconOnly ? null : rangeLabels[props.range]}
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuGroup>
            <MenuGroupLabel>
              <T>Time range for read threads</T>
            </MenuGroupLabel>
            <MenuRadioGroup
              value={props.range}
              onValueChange={(value) => props.onRangeChange(value as SplitTimeRange)}
            >
              {SPLIT_RANGES.map((range) => (
                <MenuRadioItem key={range} value={range} closeOnClick>
                  <span className="flex items-center justify-between gap-3">
                    {rangeLabels[range]}
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        </MenuPopup>
      </Menu>
    </span>
  );
}

function ThreadTabs(props: {
  size: "tab" | "tab-compact";
  tab: SplitThreadTab;
  onTabChange: (tab: SplitThreadTab) => void;
  tabCounts: Record<SplitThreadTab, number>;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const tabLabels: Record<SplitThreadTab, string> = {
    all: gt({ context: "thread list tab" })`All`,
    attention: gt({ context: "thread list tab: threads waiting on the user" })`Needs you`,
    unread: gt({ context: "thread list tab" })`Unread`,
    running: gt({ context: "thread list tab" })`Running`,
  };
  return (
    <ToggleGroup
      // The sliding highlight copies the chosen tab's color once; a theme change repaints it.
      key={resolvedTheme}
      aria-label={gt`Thread list tabs`}
      variant="tab"
      size={props.size}
      value={[props.tab]}
      onValueChange={(value) => {
        const next = value[0] as SplitThreadTab | undefined;
        if (next) props.onTabChange(next);
      }}
    >
      {SPLIT_TABS.map((tab) => {
        const count = props.tabCounts[tab];
        return (
          <Toggle key={tab} value={tab}>
            {tabLabels[tab]}
            {count > 0 ? <span className="tabular-nums">{count}</span> : null}
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
}

/** Top of the second column, level with the main header, with the tab row under it. */
export function SplitColumnHeader(props: {
  project: SidebarProjectSnapshot | null;
  folderScope: SplitFolderScope | null;
  environmentBadge: ReactNode;
  tab: SplitThreadTab;
  onTabChange: (tab: SplitThreadTab) => void;
  tabCounts: Record<SplitThreadTab, number>;
  range: SplitTimeRange;
  onRangeChange: (range: SplitTimeRange) => void;
  newThreadShortcutLabel?: string | null | undefined;
  onNewThread: () => void;
  onAddSection: () => void;
}) {
  const gt = useGT();
  return (
    <>
      <div
        className={cn(
          "flex h-(--workspace-topbar-height) shrink-0 items-center border-b border-sidebar-border",
          props.folderScope ? "gap-1 px-2" : "gap-2 px-3",
        )}
      >
        {props.project && props.folderScope ? (
          <SplitFolderTitle group={props.project} scope={props.folderScope} />
        ) : (
          <>
            {props.project ? (
              <ProjectFavicon project={props.project} className="size-4 shrink-0" />
            ) : null}
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <span className="min-w-0 truncate font-medium text-sm">
                {props.project ? props.project.displayName : gt`Threads`}
              </span>
              {props.environmentBadge}
            </span>
          </>
        )}
        <ThreadRangeMenu tab={props.tab} range={props.range} onRangeChange={props.onRangeChange} />
        {props.project && props.tab === "all" ? (
          <IconAction label={gt`New section`} onClick={props.onAddSection}>
            <ListPlusIcon aria-hidden />
          </IconAction>
        ) : null}
        <IconAction
          label={
            props.project
              ? gt`New thread in ${{ project: props.project.displayName }}`
              : gt`New thread`
          }
          onClick={props.onNewThread}
        >
          <SquarePenIcon aria-hidden />
        </IconAction>
      </div>
      <div className="scrollbar-none flex shrink-0 items-center overflow-x-auto border-b border-sidebar-border px-2 py-1.5">
        <ThreadTabs
          size="tab"
          tab={props.tab}
          onTabChange={props.onTabChange}
          tabCounts={props.tabCounts}
        />
      </div>
    </>
  );
}

/** Temporarily reveals older read threads without changing the time range. */
export function SplitOlderThreadsRow(props: {
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <li className="list-none">
      <button
        type="button"
        data-sidebar-row="split:older"
        aria-expanded={props.expanded}
        onClick={props.onToggle}
        className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-muted-foreground text-xs outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {props.expanded
          ? gt`Collapse older threads`
          : gt`Show ${{ count: props.count }} older threads`}
      </button>
    </li>
  );
}

/** A tab with nothing in it. */
export function SplitTabEmpty(props: { tab: SplitThreadTab }) {
  const gt = useGT();
  return (
    <li className="list-none px-2 py-10 text-center text-muted-foreground text-xs">
      {props.tab === "attention"
        ? gt`No threads waiting on you`
        : props.tab === "unread"
          ? gt`No unread threads`
          : gt`No running threads`}
    </li>
  );
}

/** A user-made section: click to fold, double-click to rename, × to remove (threads go back to Active). */
export function CustomSectionHeader(props: {
  section: CustomSection;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  onRename: (name: string) => void;
  onRemove: () => void;
  onTogglePin: () => void;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(props.section.name === "");
  const [name, setName] = useState(props.section.name);
  const commit = () => {
    setEditing(false);
    const next = name.trim() || props.section.name || gt`New section`;
    setName(next);
    if (next !== props.section.name) props.onRename(next);
  };

  return (
    <li className="group/custom-section relative mx-0.5 mt-2 list-none">
      {editing ? (
        <input
          autoFocus
          aria-label={gt`Section name`}
          className="h-8 w-full rounded-md border border-sidebar-border bg-transparent px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
            if (event.key === "Escape") {
              setName(props.section.name);
              setEditing(false);
            }
          }}
        />
      ) : (
        <>
          <CollapsibleSectionHeader
            expanded={!props.collapsed}
            onClick={props.onToggle}
            onDoubleClick={() => setEditing(true)}
            accessory={<span className="font-normal tabular-nums">{props.count}</span>}
          >
            <span className="inline-flex min-w-0 items-center gap-1">
              {props.section.pinned ? <PinIcon aria-hidden className="size-3 shrink-0" /> : null}
              <span className="truncate">{props.section.name}</span>
            </span>
          </CollapsibleSectionHeader>
          <span className="absolute inset-y-0 right-10 flex items-center opacity-0 focus-within:opacity-100 group-hover/custom-section:opacity-100 pointer-coarse:opacity-100">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={
                      props.section.pinned
                        ? gt`Unpin section ${{ name: props.section.name }}`
                        : gt`Pin section ${{ name: props.section.name }}`
                    }
                    onClick={props.onTogglePin}
                  />
                }
              >
                {props.section.pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
              </TooltipTrigger>
              <TooltipPopup>
                {props.section.pinned ? gt`Unpin section` : gt`Pin section to the top`}
              </TooltipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Remove section ${{ name: props.section.name }}`}
                    onClick={props.onRemove}
                  />
                }
              >
                <XIcon aria-hidden />
              </TooltipTrigger>
              <TooltipPopup>
                <T>
                  Remove <Var>{props.section.name}</Var>; its threads go back to Active
                </T>
              </TooltipPopup>
            </Tooltip>
          </span>
        </>
      )}
    </li>
  );
}
