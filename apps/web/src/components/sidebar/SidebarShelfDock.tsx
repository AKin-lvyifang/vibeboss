import type { ClientRect, Modifier } from "@dnd-kit/core";
import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { cn } from "~/lib/utils";
import { createSidebarListMotion } from "../Sidebar.motion";
import { createSidebarShiftGuard } from "../Sidebar.shiftGuard";

type ListMotion = ReturnType<typeof createSidebarListMotion>;
type ShiftGuard = ReturnType<typeof createSidebarShiftGuard>;

const HEADER_TOP = ["top-0", "top-8", "top-16"] as const;
const HEADER_BOTTOM = ["bottom-0", "bottom-8", "bottom-16"] as const;

/**
 * Pins shelf header `index` of `count` inside the dock: stacked from the top for the headers
 * before it and from the bottom for those after, so every header stays visible while rows scroll.
 */
export function shelfDockHeaderClassName(index: number, count: number) {
  return cn(
    "sticky z-[2] bg-sidebar surface-grain [@container_(max-height:14rem)]:static",
    HEADER_TOP[index],
    HEADER_BOTTOM[count - 1 - index],
  );
}

// The divider shows only while the dock is pinned over rows; browsers without scroll-state
// queries always show it. A list too short for half of it to hold the headers drops the dock
// into the list's flow, so everything scrolls together.
const DOCK_CLASS_NAME =
  "[@container_(max-height:14rem)]:static [@container_(max-height:14rem)]:max-h-none [@container_(max-height:14rem)]:overflow-visible sticky bottom-0 z-[1] mt-auto max-h-[50cqh] list-none overflow-y-auto overscroll-contain bg-sidebar surface-grain [container-type:scroll-state] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [@container_scroll-state(stuck:bottom)]:[&>ul>:first-child]:border-t [@container_scroll-state(stuck:bottom)]:[&>ul>:first-child]:border-sidebar-border not-supports-[container-type:scroll-state]:[&>ul>:first-child]:border-t not-supports-[container-type:scroll-state]:[&>ul>:first-child]:border-sidebar-border";

/**
 * Keeps the Working, Snoozed and Settled shelves on the sidebar's bottom edge however long the
 * list above grows. Its rows get their own list motion and press guard, since the outer list's
 * see only this sticky item, whose offset follows scrolling.
 */
export function SidebarShelfDock(props: {
  children: ReactNode;
  motionRef: RefObject<ListMotion | null>;
  shiftGuardRef: RefObject<ShiftGuard | null>;
}) {
  const { motionRef, shiftGuardRef } = props;
  const attachList = (node: HTMLUListElement) => {
    const motion = createSidebarListMotion(node, node.parentElement);
    motionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      motion.dispose();
      shiftGuard.dispose();
      if (motionRef.current === motion) motionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
    };
  };
  return (
    <li role="presentation" data-sidebar-dock="" className={DOCK_CLASS_NAME}>
      <ul ref={attachList} role="presentation" className="relative flex flex-col gap-px">
        {props.children}
      </ul>
    </li>
  );
}

/**
 * The drag preview for a row picked up in the dock. The dock clips its own rows, so the preview
 * renders in dnd-kit's overlay as a copy of the row.
 */
export function ShelfDragPreview(props: { threadKey: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- copies the dragged row's DOM into the overlay outside the dock's clip
  useLayoutEffect(() => {
    const host = hostRef.current;
    const source = host?.ownerDocument.querySelector<HTMLElement>(
      `[data-sidebar-dock] li[data-thread-item="${CSS.escape(props.threadKey)}"]`,
    );
    if (!host || !source) return;
    const clone = source.cloneNode(true) as HTMLElement;
    for (const element of [clone, ...clone.querySelectorAll("*")]) {
      for (const name of ["id", "data-thread-item", "data-sidebar-row", "data-testid"]) {
        element.removeAttribute(name);
      }
    }
    clone.inert = true;
    Object.assign(clone.style, { transform: "none", transition: "none", opacity: "1" });
    host.style.width = `${source.offsetWidth}px`;
    host.replaceChildren(clone);
  }, [props.threadKey]);
  return <div ref={hostRef} aria-hidden className="pointer-events-none list-none" />;
}

/** Keeps the dragged row inside `bounds`, the sidebar list's viewport. */
export function restrictToSidebarBounds(
  args: Parameters<Modifier>[0],
  bounds: ClientRect | null,
): ReturnType<Modifier> {
  const rect = args.draggingNodeRect;
  if (!bounds || !rect) return args.transform;
  const { transform } = args;
  if (rect.top + transform.y < bounds.top) return { ...transform, y: bounds.top - rect.top };
  if (rect.bottom + transform.y > bounds.bottom) {
    return { ...transform, y: bounds.bottom - rect.bottom };
  }
  return transform;
}
