import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { HistoryIcon } from "lucide-react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle } from "~/components/ui/toggle";
import { cn } from "~/lib/utils";
import styles from "./DemoPanel.module.css";
import { useDemoLibrary } from "./VibeBossDemoLibrary";

/** The Demo panel's library toggle, shown in the right panel's tab row while Demo is selected. */
export function DemoVersionsButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
}) {
  // Rendered only beside the open Demo panel, whose subscription this shares.
  const library = useDemoLibrary(props.threadRef, props.workspaceRoot, true);
  return library.versionCount === null ? null : (
    <DemoVersionsToggle
      count={library.versionCount}
      open={library.open}
      unseen={library.unseen}
      onToggle={library.toggle}
    />
  );
}

/** The library toggle itself, for a panel that keeps its versions elsewhere. */
export function DemoVersionsToggle(props: {
  readonly count: number;
  readonly open: boolean;
  readonly unseen: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { count } = props;
  return (
    <SharedTooltipTrigger
      render={
        <Toggle
          // The desktop tab row is a window drag region.
          className="shrink-0 [-webkit-app-region:no-drag]"
          variant="ghost"
          size="sm"
          pressed={props.open}
          onPressedChange={props.onToggle}
          aria-label={
            props.unseen
              ? gt`Demo versions, ${{ count }} total, new versions`
              : gt`Demo versions, ${{ count }} total`
          }
        >
          <span
            className={cn(
              "flex items-center gap-1.75 pl-0.5",
              styles.versions,
              !props.open && "text-muted-foreground",
            )}
          >
            <HistoryIcon className="size-3.5 opacity-100" />
            <span className="tabular-nums pointer-coarse:@max-sm/panel-tabs:sr-only">
              {gt({ context: "demo drafts" })`Versions`} {count}
            </span>
          </span>
          {props.unseen ? <span className="size-1.5 rounded-full bg-primary" /> : null}
        </Toggle>
      }
      label={props.open ? gt`Close the version library` : gt`Open the version library`}
      side="bottom"
    />
  );
}
