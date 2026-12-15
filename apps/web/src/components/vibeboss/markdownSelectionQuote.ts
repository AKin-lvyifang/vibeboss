import { buildFileReviewComment, type ReviewCommentContext } from "~/reviewCommentContext";

export type AddMarkdownSelectionToChat = (excerpt: ReviewCommentContext) => void;

/** Rendered-Markdown selection text, one entry per non-empty rendered line. */
function normalizeMarkdownSelectionText(text: string): string {
  return text
    .replace(/ /g, " ")
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Rendered text is already what the reader sees: only drop spaces and emphasis-like characters. */
function comparableRenderedText(line: string): string {
  return line.replace(/[*_`~|\\]/g, "").replace(/\s+/g, "");
}

/** A Markdown source line reduced to the text a reader sees, without spaces. */
function comparableSourceText(line: string): string {
  return comparableRenderedText(
    line
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/^\s{0,3}(?:#{1,6}\s|>\s?|[-*+]\s(?:\[[ xX]\]\s)?|\d+[.)]\s)+/, "")
      .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) => HTML_ENTITIES[name] ?? ""),
  );
}

function sourceText(line: string): string {
  // Code fence info strings and table delimiters are invisible in the rendered document.
  if (/^\s*(?:`{3,}|~{3,})/.test(line)) return "";
  if (line.includes("|") && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(line)) return "";
  return comparableSourceText(line);
}

/** 1-based source lines a rendered selection came from, or null when it cannot be placed. */
export function markdownSelectionLineRange(
  contents: string,
  selectedText: string,
): { startLine: number; endLine: number } | null {
  const rendered = normalizeMarkdownSelectionText(selectedText)
    .split("\n")
    .map(comparableRenderedText)
    .join("");
  if (!rendered) return null;
  // Match the entire selection, including partial lines on either side of a soft break.
  // A short heading or a shared word alone is not evidence that we found the right paragraph.
  const source = contents.split(/\r\n|\r|\n/).map(sourceText);
  const joined = source.join("");
  const first = joined.indexOf(rendered);
  if (first === -1) return null;
  const last = joined.lastIndexOf(rendered);
  let offset = 0;
  let startLine = 0;
  for (const [index, line] of source.entries()) {
    offset += line.length;
    if (offset <= first) continue;
    if (!startLine) {
      // Multiple possible source lines: quote the selection itself instead of guessing.
      if (last >= offset) return null;
      startLine = index + 1;
    }
    if (offset >= first + rendered.length) {
      return offset >= last + rendered.length ? { startLine, endLine: index + 1 } : null;
    }
  }
  return null;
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
    diff: input.selectedText,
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
