import type { MergedProjectFolder } from "@t3tools/client-runtime/state/vibeboss-project-folders";
import { useGT } from "gt-react";
import { ChevronDownIcon, LaptopIcon, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function MergedFolderSection(props: {
  folder: MergedProjectFolder;
  parent: string;
  row: string;
  collapsed: boolean;
  total: number;
  onToggle: () => void;
  onNew: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const { folder, collapsed, total, onNew } = props;
  const label = `${folder.name} · ${folder.machine}`;
  const action = gt`New thread in ${{ project: label }}`;
  return (
    <li className="mt-0.5 mb-1 ml-3.5 min-w-0 list-none border-l border-sidebar-border pl-2">
      <div className="group/checkout relative flex items-center">
        <SharedTooltipTrigger
          label={label}
          render={
            <button
              type="button"
              data-sidebar-row={props.row}
              data-sidebar-parent={props.parent}
              aria-expanded={!collapsed}
              onClick={props.onToggle}
              className="flex h-6.5 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left font-medium text-muted-foreground text-xs outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-md:h-9 max-md:pr-9 pointer-coarse:h-9 pointer-coarse:pr-9"
            />
          }
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", collapsed && "-rotate-90")}
          />
          {folder.remote ? <LaptopIcon aria-hidden className="size-3 shrink-0" /> : null}
          <span className="truncate" dir="auto">
            {folder.name}
          </span>
          {folder.duplicate ? (
            <span className="max-w-20 shrink-0 truncate" dir="auto">
              · {folder.machine}
            </span>
          ) : null}
          <span className="ml-auto shrink-0 font-normal text-2xs tabular-nums md:pointer-fine:group-focus-within/checkout:invisible md:pointer-fine:group-hover/checkout:invisible">
            {total}
          </span>
        </SharedTooltipTrigger>
        <span className="absolute right-0 flex opacity-0 group-focus-within/checkout:opacity-100 group-hover/checkout:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            label={action}
            render={
              <Button
                data-sidebar-action-for={props.row}
                aria-label={action}
                size="icon-xs"
                variant="ghost-muted"
                onClick={onNew}
              />
            }
          >
            <PlusIcon aria-hidden />
          </SharedTooltipTrigger>
        </span>
      </div>
      {!collapsed && total === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-1 pl-4 text-muted-foreground text-xs">
          {gt`No threads in this environment`}
          <Button variant="link" size="xs" onClick={onNew}>{gt({
            context: "create a thread in this folder",
          })`New`}</Button>
        </div>
      ) : (
        <ul>{props.children}</ul>
      )}
    </li>
  );
}
