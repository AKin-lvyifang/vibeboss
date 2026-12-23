import { T, useGT, Var } from "gt-react";
import {
  CircleDashedIcon,
  Columns2Icon,
  LayersIcon,
  ListFilterIcon,
  ListPlusIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { CustomSection } from "../../vibebossSplitView";
import { useTheme } from "../../hooks/useTheme";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SidebarProjectMemoryButton } from "../vibeboss/SidebarProjectMemoryButton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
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
import {
  NO_SPLIT_COUNTS,
  type SplitCounts,
  type SplitThreadTab,
  type SplitTimeRange,
} from "./vibebossSplitThreads.logic";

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

/** Split view: separates the nav rows above from the project list, and closes the split view. */
export function SplitProjectsHeading(props: { onToggleSplit: () => void }) {
  return (
    <div className="mt-3 flex h-8 items-center gap-2 border-t border-sidebar-border px-2 pt-3">
      <span className="flex-1 font-medium text-sm text-sidebar-foreground">
        <T>Projects</T>
      </span>
      <SplitToggle split onToggleSplit={props.onToggleSplit} />
    </div>
  );
}

/** Single column: the project picker, the time filter and the split switch, with the tabs under them. */
export function SingleColumnHeading(props: {
  projectScope: ReactNode;
  onToggleSplit: () => void;
  tab: SplitThreadTab;
  onTabChange: (tab: SplitThreadTab) => void;
  tabCounts: Record<SplitThreadTab, number>;
  range: SplitTimeRange;
  onRangeChange: (range: SplitTimeRange) => void;
}) {
  return (
    <div className="mt-3 border-t border-sidebar-border pt-2">
      <div className="flex h-8 items-center gap-1 pr-1">
        <div className="flex min-w-0 flex-1">{props.projectScope}</div>
        <ThreadRangeMenu
          iconOnly
          tab={props.tab}
          range={props.range}
          onRangeChange={props.onRangeChange}
        />
        <SplitToggle split={false} onToggleSplit={props.onToggleSplit} />
      </div>
      <div className="scrollbar-none flex items-center overflow-x-auto border-b border-sidebar-border py-1.5">
        <ThreadTabs
          size="tab-compact"
          tab={props.tab}
          onTabChange={props.onTabChange}
          tabCounts={props.tabCounts}
        />
      </div>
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

/** The split view's first column: All projects, then each project whose threads can fill the second column. */
export function SplitProjectList(props: {
  groups: ReadonlyArray<SidebarProjectSnapshot>;
  selectedKey: string | null;
  countsByProject: ReadonlyMap<string, SplitCounts>;
  totalCounts: SplitCounts;
  onSelectAll: () => void;
  onSelect: (group: SidebarProjectSnapshot) => void;
  onOpenMemory: (group: SidebarProjectSnapshot) => void;
}) {
  const allSelected = props.selectedKey === null;
  return (
    <ul className="flex flex-col gap-px px-2 pb-2">
      <li className="list-none">
        <button
          type="button"
          data-sidebar-row="split-project:all"
          aria-current={allSelected}
          onClick={props.onSelectAll}
          className={cn(SPLIT_ROW_CLASS_NAME, splitRowStateClassName(allSelected))}
        >
          <LayersIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            <T>All projects</T>
          </span>
          <SplitCountMarks counts={props.totalCounts} />
        </button>
      </li>
      <li aria-hidden className="mx-2.5 my-1.5 h-px list-none bg-sidebar-border" />
      {props.groups.map((group) => (
        <SplitProjectRow
          key={group.projectKey}
          group={group}
          selected={props.selectedKey === group.projectKey}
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
  selected: boolean;
  counts: SplitCounts;
  onSelect: (group: SidebarProjectSnapshot) => void;
  onOpenMemory: (group: SidebarProjectSnapshot) => void;
}) {
  const { group } = props;
  const rowId = `split-project:${group.projectKey}`;
  const [touched, setTouched] = useState(false);
  return (
    <li
      className="group/split-project relative list-none"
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
        <ProjectFavicon project={group} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate group-hover/split-project:pr-6 pointer-coarse:pr-6">
          {group.displayName}
        </span>
        {/* The memory button takes this place on hover. */}
        <SplitCountMarks
          counts={props.counts}
          className="group-focus-within/split-project:invisible group-hover/split-project:invisible pointer-coarse:invisible"
        />
      </button>
      <span className="absolute inset-y-0 right-1.5 flex items-center opacity-0 focus-within:opacity-100 group-hover/split-project:opacity-100 pointer-coarse:opacity-100">
        <SidebarProjectMemoryButton
          environmentId={group.environmentId}
          projectId={group.id}
          projectName={group.displayName}
          rowId={rowId}
          active={touched}
          onOpen={() => props.onOpenMemory(group)}
        />
      </span>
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
      <div className="flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 border-b border-sidebar-border px-3">
        {props.project ? (
          <ProjectFavicon project={props.project} className="size-4 shrink-0" />
        ) : (
          <LayersIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-sm">
          {props.project ? props.project.displayName : <T>All projects</T>}
        </span>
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

/** Ends the All tab when the time filter hides older read threads. */
export function SplitOlderThreadsRow(props: { count: number; onShow: () => void }) {
  const gt = useGT();
  return (
    <li className="list-none">
      <button
        type="button"
        data-sidebar-row="split:older"
        onClick={props.onShow}
        className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-muted-foreground text-xs outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {gt`Show ${{ count: props.count }} older threads`}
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
