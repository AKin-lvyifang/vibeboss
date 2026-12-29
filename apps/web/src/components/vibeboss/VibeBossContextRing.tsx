import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useGT } from "gt-react";
import { useRef, type ComponentProps, type PointerEvent, type RefObject } from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { ThreadDetailsContext } from "../chat/ThreadDetailsUsage";
import { composerFloatingLayerProps } from "../chat/composerEventScope";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

const CLOSE_DELAY = 350;

export function VibeBossContextRing({
  anchor,
  ...props
}: ComponentProps<typeof ThreadDetailsContext> & { anchor: RefObject<HTMLElement | null> }) {
  const gt = useGT();
  const view = useOwnerWindow();
  const actionsRef = useRef<PopoverPrimitive.Root.Actions>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const percent = props.usage?.usedPercentage ?? 0;
  const label = gt`Context window`;

  // Base UI can stay open if the mouse stops in the gap or clicks again after Escape.
  const cancelClose = () => view.clearTimeout(closeTimer.current);
  const mouseEvents = {
    onPointerEnter: cancelClose,
    onPointerLeave(event: PointerEvent) {
      if (event.pointerType !== "mouse") return;
      cancelClose();
      closeTimer.current = view.setTimeout(() => actionsRef.current?.close(), CLOSE_DELAY);
    },
  };

  return (
    <Popover actionsRef={actionsRef} onOpenChange={cancelClose}>
      <PopoverTrigger
        {...mouseEvents}
        openOnHover
        delay={0}
        closeDelay={CLOSE_DELAY}
        onClick={(event) => {
          // A click on a hover-open popover would otherwise pin it or dismiss it.
          if (
            event.detail > 0 &&
            event.currentTarget.matches("[data-popup-open]:not([data-pressed])")
          ) {
            event.preventBaseUIHandler();
          }
        }}
        render={<Button variant="link" size="icon-sm" aria-label={label} />}
      >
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
        {...mouseEvents}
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
