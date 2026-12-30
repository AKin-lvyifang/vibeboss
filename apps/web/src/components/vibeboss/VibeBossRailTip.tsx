import { Tooltip as TooltipPrimitive } from "@animate-ui/react/primitives/base-ui/tooltip";
import type { ReactNode } from "react";
import { usePortalContainer } from "../ui/portal-container";
import styles from "./VibeBossRail.module.css";

export function VibeBossRailTip({ children }: { children: ReactNode }) {
  return (
    <TooltipPrimitive.Portal container={usePortalContainer()}>
      <TooltipPrimitive.Positioner
        side="right"
        sideOffset={8}
        className="pointer-events-none z-[130]"
      >
        <TooltipPrimitive.Popup
          className={`${styles.tip} max-w-80 bg-foreground px-2.25 py-1.25 text-xs leading-4 text-background`}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}
