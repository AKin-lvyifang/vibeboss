import { buildFileReviewComment, type ReviewCommentContext } from "~/reviewCommentContext";

export type AddMarkdownSelectionToChat = (excerpt: ReviewCommentContext) => void;

/** Rendered-Markdown selection text, one entry per non-empty rendered line. */
export function normalizeMarkdownSelectionText(text: string): string {
  return text
    .replace(/ /g, " ")
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/** A Markdown source line or rendered line reduced to the text a reader sees, without spaces. */
function comparableText(line: string): string {
  return line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}(?:#{1,6}\s|>\s?|[-*+]\s(?:\[[ xX]\]\s)?|\d+[.)]\s)+/, "")
    .replace(/[*_`~|\\]/g, "")
    .replace(/\s+/g, "");
}

function linesMatch(source: string, rendered: string): boolean {
  if (source.length === 0 || rendered.length === 0) return false;
  return source.includes(rendered) || rendered.includes(source);
}

/** 1-based source lines a rendered selection came from, or null when it cannot be placed. */
export function markdownSelectionLineRange(
  contents: string,
  selectedText: string,
): { startLine: number; endLine: number } | null {
  const rendered = normalizeMarkdownSelectionText(selectedText).split("\n").map(comparableText);
  const first = rendered.find((line) => line.length > 0);
  const last = rendered.findLast((line) => line.length > 0);
  if (first === undefined || last === undefined) return null;
  const source = contents.split(/\r\n|\r|\n/).map(comparableText);
  const start = source.findIndex((line) => linesMatch(line, first));
  if (start === -1) return null;
  let end = source.findIndex((line, index) => index >= start && linesMatch(line, last));
  if (end === -1) end = start;
  // A paragraph wrapped over several source lines renders as one line that contains each of them.
  while (
    end + 1 < source.length &&
    source[end + 1]!.length > 0 &&
    last.includes(source[end + 1]!)
  ) {
    end += 1;
  }
  return { startLine: start + 1, endLine: end + 1 };
}

/**
 * The selection as a file excerpt, the same context the source view's quote makes: the agent gets
 * the path, line range and source lines. Unplaceable text is sent as selected, without a range.
 */
export function buildMarkdownSelectionExcerpt(input: {
  readonly id: string;
  readonly filePath: string;
  readonly contents: string;
  readonly selectedText: string;
}): ReviewCommentContext | null {
  const selected = normalizeMarkdownSelectionText(input.selectedText);
  if (selected.length === 0) return null;
  const range = markdownSelectionLineRange(input.contents, selected);
  if (range) {
    return buildFileReviewComment({
      id: input.id,
      filePath: input.filePath,
      ...range,
      text: "",
      contents: input.contents,
    });
  }
  return {
    ...buildFileReviewComment({
      id: input.id,
      filePath: input.filePath,
      startLine: 1,
      endLine: 1,
      text: "",
      contents: selected,
    }),
    rangeLabel: "",
    diff: selected,
  };
}

/** The selection inside `container`, read through its shadow root when it has one. */
export function readSelectionTextWithin(container: HTMLElement): string | null {
  const root = container.getRootNode();
  const selection =
    root instanceof ShadowRoot && "getSelection" in root
      ? (root as ShadowRoot & { getSelection(): Selection | null }).getSelection()
      : container.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }
  const text = selection.toString();
  return normalizeMarkdownSelectionText(text).length > 0 ? text : null;
}
