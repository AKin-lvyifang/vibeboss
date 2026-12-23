import type { Nodes } from "hast";

/**
 * A heading's place in its piece. A closed fold keeps its contents out of the DOM, so each fold
 * numbers its own headings and folds, and what is closed never shifts what comes after it.
 */
export interface PieceHeading {
  readonly level: number;
  readonly text: string;
  /** The folds around the heading, outermost first, each by its number in the one around it. */
  readonly folds: readonly number[];
  /** Counts every heading directly in the innermost fold, or in the piece. */
  readonly nth: number;
  /** One of the folds starts closed. */
  readonly startsHidden: boolean;
}

export interface OutlineHeading extends PieceHeading {
  readonly piece: number;
}

export interface OutlineView {
  /** The heading being read. */
  readonly current: number;
  /** The headings whose section is on screen, in order. */
  readonly inView: readonly number[];
}

export const OUTLINE_TARGET_OFFSET = 24;

const HEADING_TAG = /^h([1-6])$/;
const HEADING_SOURCE = /#|<h[1-6]|^[ \t>]*(?:=+|-+)[ \t]*\r?$/im;

export function headingPlace(folds: readonly number[], nth: number): string {
  return [...folds, nth].join("/");
}

/** Cheap and never wrong about "no", so prose and code pieces skip the parse. */
export function mayHaveHeadings(markdown: string): boolean {
  return HEADING_SOURCE.test(markdown);
}

function isScreenReaderOnly(node: Nodes): boolean {
  const className = node.type === "element" ? node.properties.className : undefined;
  return Array.isArray(className) && className.includes("sr-only");
}

function headingText(node: Nodes): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  if (node.properties.dataFootnoteRef !== undefined) return "";
  if (node.properties.dataMarkdownMath !== undefined) {
    const image = node.children[0];
    return image?.type === "element" ? String(image.properties.ariaLabel ?? "") : "";
  }
  if (node.tagName === "img") return String(node.properties.alt ?? "");
  if (node.tagName === "br") return " ";
  return node.children.map(headingText).join("");
}

export function collectPieceHeadings(root: Nodes): PieceHeading[] {
  const headings: PieceHeading[] = [];
  const visitFold = (nodes: readonly Nodes[], folds: readonly number[], startsHidden: boolean) => {
    let nth = 0;
    let foldCount = 0;
    const visit = (node: Nodes) => {
      if (node.type !== "element" && node.type !== "root") return;
      if (node.type === "element" && node.tagName === "details") {
        const fold = foldCount;
        foldCount += 1;
        // The summary stays in view, so its headings belong to what is around the fold.
        const summary = node.children.find(
          (child) => child.type === "element" && child.tagName === "summary",
        );
        if (summary) visit(summary);
        visitFold(
          node.children.filter((child) => child !== summary),
          [...folds, fold],
          startsHidden || !node.properties.open,
        );
        return;
      }
      const level = node.type === "element" ? HEADING_TAG.exec(node.tagName)?.[1] : undefined;
      // The footnotes label is a heading only screen readers get.
      if (level && !isScreenReaderOnly(node)) {
        const text = headingText(node).replace(/\s+/g, " ").trim();
        if (text) headings.push({ level: Number(level), text, folds, nth, startsHidden });
        nth += 1;
      }
      node.children.forEach(visit);
    };
    nodes.forEach(visit);
  };
  visitFold([root], [], false);
  return headings;
}

/**
 * Which sections are on screen, from each heading's top edge; null for one inside a closed fold.
 * A section scrolled up to where a jump puts the next heading no longer counts.
 */
export function resolveOutlineView(
  tops: readonly (number | null)[],
  viewTop: number,
  viewBottom: number,
): OutlineView {
  let current: number | null = null;
  const below: number[] = [];
  for (const [index, top] of tops.entries()) {
    if (top === null) continue;
    if (current === null || top <= viewTop + OUTLINE_TARGET_OFFSET + 2) current = index;
    else if (top < viewBottom) below.push(index);
  }
  if (current === null) return { current: 0, inView: [] };
  return { current, inView: tops[current]! < viewBottom ? [current, ...below] : below };
}
