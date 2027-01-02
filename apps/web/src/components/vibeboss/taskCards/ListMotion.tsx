import { Component, createRef, type ReactNode } from "react";

import css from "./taskCards.module.css";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
interface Seen {
  readonly element: HTMLElement;
  readonly rect: DOMRect;
}
type Snapshot = ReadonlyMap<string, Seen>;

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const parentOf = (element: Element) =>
  element.parentElement?.closest<HTMLElement>("[data-motion]") ?? null;

function look(root: HTMLElement): Snapshot {
  const seen = new Map<string, Seen>();
  for (const element of root.querySelectorAll<HTMLElement>("[data-motion]")) {
    seen.set(element.dataset.motion!, { element, rect: element.getBoundingClientRect() });
  }
  return seen;
}

/** Moves what is there from where it was last seen, so a change half way through never jumps. */
function play(root: HTMLElement, before: Snapshot) {
  const after = look(root);
  const moved = new Map<Element, readonly [number, number]>();
  for (const [key, { element, rect }] of after) {
    const old = before.get(key)?.rect;
    if (old !== undefined) moved.set(element, [old.left - rect.left, old.top - rect.top]);
  }
  for (const [key, { element, rect }] of after) {
    const parent = parentOf(element);
    const old = before.get(key)?.rect;
    if (old === undefined) {
      // Something new inside something new arrives with it.
      if (parent !== null && !before.has(parent.dataset.motion!)) continue;
      if (key.startsWith("thumb:")) continue;
      element.animate(
        [
          { opacity: 0, transform: "translateY(8px) scale(0.985)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 260, easing: EASE },
      );
      continue;
    }
    const [x, y] = moved.get(element) ?? [0, 0];
    const [parentX, parentY] = (parent !== null && moved.get(parent)) || [0, 0];
    if (key.startsWith("thumb:")) {
      if (Math.abs(x) > 1) {
        element.animate(
          [
            { transform: `translateX(${x}px) scaleX(${old.width / rect.width})` },
            { transform: "none" },
          ],
          { duration: 240, easing: EASE },
        );
      }
      continue;
    }
    if (Math.abs(x - parentX) + Math.abs(y - parentY) > 1) {
      element.animate(
        [{ transform: `translate(${x - parentX}px, ${y - parentY}px)` }, { transform: "none" }],
        { duration: 340, easing: EASE },
      );
    }
    if (rect.height > old.height + 8) {
      element.animate(
        [
          { clipPath: `inset(-8px -8px ${rect.height - old.height}px)` },
          { clipPath: "inset(-8px)" },
        ],
        { duration: 300, easing: EASE },
      );
    }
  }

  const box = root.querySelector<HTMLElement>("[data-motion-box]")?.getBoundingClientRect();
  if (box === undefined) return;
  const gone = [...before].filter(([key, { element, rect }]) => {
    if (after.has(key) || key.startsWith("thumb:") || element.isConnected) return false;
    const parent = parentOf(element);
    // What leaves inside something that leaves goes with it.
    return (
      rect.bottom > box.top &&
      rect.top < box.bottom &&
      (parent === null || after.has(parent.dataset.motion!))
    );
  });
  if (gone.length === 0) return;
  const layer = document.createElement("div");
  layer.className = css.leaving!;
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  Object.assign(layer.style, {
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
  root.append(layer);
  gone.forEach(([, { element, rect }], index) => {
    Object.assign(element.style, {
      position: "absolute",
      margin: "0",
      left: `${rect.left - box.left}px`,
      top: `${rect.top - box.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    layer.append(element);
    element.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "translateX(20px)" },
      ],
      { duration: 180, delay: Math.min(index, 5) * 30, easing: "ease-out", fill: "both" },
    );
  });
  setTimeout(() => layer.remove(), 360);
}

/**
 * Moves the list when tasks arrive, leave, grow or change places. A class, because only
 * getSnapshotBeforeUpdate sees where things are on screen right before React changes them.
 */
export class ListMotion extends Component<{
  readonly className?: string;
  readonly children: ReactNode;
  /** Changes along with anything below that draws itself anew without new children. */
  readonly signal?: unknown;
}> {
  private readonly root = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate(): Snapshot | null {
    const root = this.root.current;
    return root === null || root.offsetWidth === 0 || reduced() ? null : look(root);
  }

  override componentDidUpdate(_props: unknown, _state: unknown, before: Snapshot | null) {
    if (before !== null && this.root.current !== null) play(this.root.current, before);
  }

  override render() {
    return (
      <div ref={this.root} className={this.props.className}>
        {this.props.children}
      </div>
    );
  }
}
