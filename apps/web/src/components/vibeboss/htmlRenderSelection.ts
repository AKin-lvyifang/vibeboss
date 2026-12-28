import { MessageId } from "@t3tools/contracts/baseSchemas";
import { createAssistantTextSelector } from "@t3tools/shared/assistantCitations";
import {
  HTML_RENDER_CLEAR_SELECTION_MESSAGE,
  type HtmlRenderSelection,
  type HtmlRenderSelectionReport,
} from "@t3tools/shared/htmlRender";

const SELECTION_EVENT = "vibeboss:html-render-selection";

export interface HeldHtmlRenderSelection {
  readonly frame: HTMLIFrameElement;
  readonly selection: HtmlRenderSelection;
}

/** Passes a page's selection up the DOM, so the timeline that shows the page can offer actions. */
export function dispatchHtmlRenderSelection(
  frame: HTMLIFrameElement,
  report: HtmlRenderSelectionReport,
) {
  const view = frame.ownerDocument.defaultView ?? window;
  frame.dispatchEvent(new view.CustomEvent(SELECTION_EVENT, { bubbles: true, detail: report }));
}

export function listenForHtmlRenderSelection(
  viewport: HTMLElement,
  onSelection: (
    frame: HTMLIFrameElement,
    selection: HtmlRenderSelection | null,
    release: { x: number; y: number } | null,
  ) => void,
) {
  const listener = (event: Event) => {
    const { selection, release } = (event as CustomEvent<HtmlRenderSelectionReport>).detail;
    const frame = event.target as HTMLIFrameElement;
    const bounds = frame.getBoundingClientRect();
    onSelection(
      frame,
      selection,
      release && { x: bounds.left + release.x, y: bounds.top + release.y },
    );
  };
  viewport.addEventListener(SELECTION_EVENT, listener);
  return () => viewport.removeEventListener(SELECTION_EVENT, listener);
}

export function clearHtmlRenderSelection({ frame }: HeldHtmlRenderSelection) {
  frame.contentWindow?.postMessage(HTML_RENDER_CLEAR_SELECTION_MESSAGE, "*");
}

/** The held selection as a citation of the page's row, placed where the page is now. */
export function captureHtmlRenderSelection({ frame, selection }: HeldHtmlRenderSelection) {
  const source = frame.closest<HTMLElement>("[data-assistant-citation-source]");
  const messageId = source?.dataset.assistantCitationSource;
  if (!source || !messageId) return null;
  const { text, before, after, rect } = selection;
  const selector = createAssistantTextSelector(
    before + text + after,
    before.length,
    before.length + text.length,
  );
  if (!selector) return null;
  const bounds = frame.getBoundingClientRect();
  const sourceBounds = source.getBoundingClientRect();
  const placed = new DOMRect(
    bounds.left + rect.left,
    bounds.top + rect.top,
    rect.right - rect.left,
    rect.bottom - rect.top,
  );
  return {
    source,
    messageId: MessageId.make(messageId),
    selector,
    rect: placed,
    range: embeddedPageRange(source)!,
    anchorPoint: { x: placed.left - sourceBounds.left, y: placed.bottom - sourceBounds.top },
  };
}

/** The text inside a sandboxed page is out of reach, so the page as a whole stands for it. */
export function embeddedPageRange(source: HTMLElement): Range | null {
  const frame = source.querySelector("iframe");
  if (!source.hasAttribute("data-assistant-citation-source") || !frame) return null;
  const range = source.ownerDocument.createRange();
  range.selectNode(frame);
  return range;
}

/** A highlight on such a range would tint the whole page. */
export function isEmbeddedPageRange({ startContainer, startOffset }: Range): boolean {
  return startContainer.childNodes[startOffset]?.nodeName === "IFRAME";
}
