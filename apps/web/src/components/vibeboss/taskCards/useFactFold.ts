import { useLayoutEffect, useRef } from "react";

import { observeResize } from "~/lib/observeResize";

const ORDER = ["machine", "priority", "kind", "project"] as const;

const spills = (row: HTMLElement, last: boolean) => {
  if (row.scrollWidth > row.clientWidth + 4) return true;
  const cut = (selector: string) => {
    const element = row.querySelector<HTMLElement>(selector);
    return element !== null && element.scrollWidth > element.clientWidth + 1;
  };
  // The reason is cut short before the project name goes.
  return cut("[data-fact=project]") || (!last && cut("[data-fact=reason]"));
};

function fold(row: HTMLElement) {
  delete row.dataset.fold;
  if (row.offsetWidth === 0) return;
  const folded: string[] = [];
  for (const fact of ORDER) {
    if (!spills(row, fact === "project")) return;
    folded.push(fact);
    row.dataset.fold = folded.join(" ");
  }
}

/**
 * Folds what does not fit in a card's second line to its icon: the computer, or how important an
 * idea is, then the kind, then the project name. Only the laid out width tells, so it measures after drawing.
 */
export function useFactFold() {
  const ref = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The width of the drawn text is known only after layout, and any render can change the text.
  useLayoutEffect(() => {
    if (ref.current !== null) fold(ref.current);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follows the width the user drags the panel to.
  useLayoutEffect(() => {
    const row = ref.current;
    if (row === null) return;
    let width = row.offsetWidth;
    return observeResize(row, () => {
      if (row.offsetWidth === width) return;
      width = row.offsetWidth;
      fold(row);
    });
  }, []);
  return ref;
}
