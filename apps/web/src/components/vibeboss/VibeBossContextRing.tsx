import { useGT } from "gt-react";
import { useRef, type ComponentProps, type RefObject } from "react";

import { ThreadDetailsContext } from "../chat/ThreadDetailsUsage";
import { composerFloatingLayerProps } from "../chat/composerEventScope";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

export function VibeBossContextRing({
  anchor,
  ...props
}: ComponentProps<typeof ThreadDetailsContext> & { anchor: RefObject<HTMLElement | null> }) {
  const gt = useGT();
  const popupRef = useRef<HTMLDivElement>(null);
  const percent = props.usage?.usedPercentage ?? 0;
  const label = gt`Context window`;

  return (
    <Popover>
      <PopoverTrigger render={<Button variant="link" size="icon-sm" aria-label={label} />}>
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="none"
          strokeWidth="2.5"
          className="size-4.5 -rotate-90"
        >
          <circle cx="10" cy="10" r="8" className="stroke-muted-foreground/30" />
          {percent > 0 ? (
            <circle
              cx="10"
              cy="10"
              r="8"
              pathLength="100"
              strokeDasharray={`${percent} 100`}
              className={percent > 90 ? "stroke-error" : "stroke-muted-foreground"}
            />
          ) : null}
        </svg>
      </PopoverTrigger>
      <PopoverPopup
        {...composerFloatingLayerProps}
        ref={popupRef}
        initialFocus={popupRef}
        anchor={anchor}
        aria-label={label}
        side="top"
        sideOffset={8}
        align="end"
        width="md"
        padding="none"
      >
        <ThreadDetailsContext {...props} />
      </PopoverPopup>
    </Popover>
  );
}
