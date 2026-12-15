import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { HistoryIcon } from "lucide-react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle } from "~/components/ui/toggle";
import { useDemoLibrary } from "./VibeBossDemoLibrary";

/** The Demo panel's library toggle, shown in the right panel's tab row while Demo is selected. */
export function DemoVersionsButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
}) {
  const gt = useGT();
  // Rendered only beside the open Demo panel, whose subscription this shares.
  const library = useDemoLibrary(props.threadRef, props.workspaceRoot, true);
  const count = library.versionCount;
  return count === null ? null : (
    <SharedTooltipTrigger
      render={
        <Toggle
          // The desktop tab row is a window drag region.
          className="shrink-0 [-webkit-app-region:no-drag]"
          variant="ghost"
          size="sm"
          pressed={library.open}
          onPressedChange={library.toggle}
          aria-label={
            library.unseen
              ? gt`Demo versions, ${{ count }} total, new versions`
              : gt`Demo versions, ${{ count }} total`
          }
        >
          <HistoryIcon />
          <span className="font-normal text-xs">{gt({
            context: "demo drafts",
          })`Versions`}</span>
          <span className="font-normal text-xs tabular-nums">{count}</span>
          {library.unseen ? <span className="size-1.5 rounded-full bg-primary" /> : null}
        </Toggle>
      }
      label={library.open ? gt`Close the version library` : gt`Open the version library`}
      side="bottom"
    />
  );
}
