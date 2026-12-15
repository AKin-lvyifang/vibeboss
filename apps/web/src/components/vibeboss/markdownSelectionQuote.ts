export interface MarkdownSelectionToChat {
  readonly path: string;
  readonly text: string;
}

export type AddMarkdownSelectionToChat = (selection: MarkdownSelectionToChat) => void;

/** Rendered-Markdown selection text, one quoted line per non-empty rendered line. */
export function normalizeMarkdownSelectionText(text: string): string {
  return text
    .replace(/ /g, " ")
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/**
 * Text appended to the composer for a quoted preview selection. It is sent to agents as written,
 * so it is not translated; the blank line after the quote keeps the next sentence out of it.
 */
export function markdownSelectionQuoteToAppend(
  currentDraft: string,
  { path, text }: MarkdownSelectionToChat,
): string | null {
  const normalized = normalizeMarkdownSelectionText(text);
  if (normalized.length === 0) return null;
  const quote = normalized
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const separator = currentDraft.trim().length === 0 ? "" : currentDraft.endsWith("\n") ? "" : "\n";
  return `${separator}\`${path}\` 里这段：\n${quote}\n\n`;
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
  const text = normalizeMarkdownSelectionText(selection.toString());
  return text.length > 0 ? selection.toString() : null;
}
