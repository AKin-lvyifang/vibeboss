import type { Nodes } from "hast";

/** `nth` counts every heading of the piece, so it finds the same heading among the rendered ones. */
export interface PieceHeading {
  readonly level: number;
  readonly text: string;
  readonly nth: number;
}

export interface OutlineHeading extends PieceHeading {
  readonly piece: number;
}

export interface OutlineRange {
  readonly first: number;
  readonly last: number;
}

export const OUTLINE_TARGET_OFFSET = 24;

const HEADING_TAG = /^h([1-6])$/;
const HEADING_SOURCE = /#|<h[1-6]|^[ \t>]*(?:=+|-+)[ \t]*\r?$/im;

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
  let nth = 0;
  const visit = (node: Nodes) => {
    if (node.type !== "element" && node.type !== "root") return;
    const level = node.type === "element" ? HEADING_TAG.exec(node.tagName)?.[1] : undefined;
    // The footnotes label is a heading only screen readers get.
    if (level && !isScreenReaderOnly(node)) {
      const text = headingText(node).replace(/\s+/g, " ").trim();
      if (text) headings.push({ level: Number(level), text, nth });
      nth += 1;
    }
    node.children.forEach(visit);
  };
  visit(root);
  return headings;
}

/**
 * The headings whose section is on screen, from each heading's top edge. A section scrolled up to
 * where a jump puts the next heading no longer counts.
 */
export function resolveOutlineRange(
  tops: readonly number[],
  viewTop: number,
  viewBottom: number,
): OutlineRange {
  let first = 0;
  while (first < tops.length - 1 && tops[first + 1]! <= viewTop + OUTLINE_TARGET_OFFSET + 2) {
    first += 1;
  }
  let last = first - 1;
  while (last < tops.length - 1 && tops[last + 1]! < viewBottom) last += 1;
  return { first, last };
}
