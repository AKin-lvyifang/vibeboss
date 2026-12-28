import { CLEAR_SELECTION_METHOD, VIBEBOSS_SELECTION_METHOD } from "./protocol.ts";

const MAX_TEXT = 8_001;
const CONTEXT = 200;

document.currentScript?.remove();

function rendered(node) {
  const element = node.parentElement;
  return (
    !!element &&
    !element.closest("script,style,noscript,template") &&
    element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false
  );
}

// Selection.toString leaves out hidden text but keeps transparent text, so hide that while reading.
function visibleText(selection, range) {
  const root = range.commonAncestorContainer;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const transparent = new Set();
  for (let node = walker.currentNode; node; node = walker.nextNode()) {
    const element = node.parentElement;
    if (node.nodeType !== Node.TEXT_NODE || !element || !range.intersectsNode(node)) continue;
    if (element.checkVisibility?.() && !rendered(node)) transparent.add(element);
  }
  const restore = [...transparent].map((element) => {
    const style = element.getAttribute("style");
    element.style.setProperty("transition", "none", "important");
    element.style.setProperty("visibility", "hidden", "important");
    return () =>
      style === null ? element.removeAttribute("style") : element.setAttribute("style", style);
  });
  try {
    return selection.toString();
  } finally {
    for (const undo of restore) undo();
  }
}

// Text beside the selection tells apart quotes the page repeats, such as column labels.
function surroundings(range) {
  let before = "";
  let after = "";
  let reached = false;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && after.length < CONTEXT; node = walker.nextNode()) {
    if (!rendered(node)) continue;
    if (range.intersectsNode(node)) {
      reached = true;
      if (node === range.startContainer) before += node.data.slice(0, range.startOffset);
      if (node === range.endContainer) after += node.data.slice(range.endOffset) + " ";
    } else if (reached || range.comparePoint(node, 0) > 0) {
      reached = true;
      after += node.data + " ";
    } else {
      before = (before + node.data + " ").slice(-CONTEXT);
    }
  }
  return { before: before.slice(-CONTEXT), after: after.slice(0, CONTEXT) };
}

function readSelection() {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  // Follows the layout, with a line break between blocks.
  const text = visibleText(selection, range).trim().slice(0, MAX_TEXT);
  if (!text) return null;
  const { left, top, right, bottom } = range.getBoundingClientRect();
  return { text, ...surroundings(range), rect: { left, top, right, bottom } };
}

if (window.parent !== window) {
  let pointerDown = false;
  let touch = false;
  let timer = 0;
  let reported = null;

  const report = (release) => {
    clearTimeout(timer);
    const selection = readSelection();
    const key = selection && JSON.stringify(selection);
    if (key === reported) return;
    reported = key;
    window.parent.postMessage(
      { jsonrpc: "2.0", method: VIBEBOSS_SELECTION_METHOD, params: { selection, release } },
      "*",
    );
  };
  const dismiss = () => {
    clearTimeout(timer);
    if (reported === null) return;
    reported = null;
    window.parent.postMessage(
      {
        jsonrpc: "2.0",
        method: VIBEBOSS_SELECTION_METHOD,
        params: { selection: null, release: null },
      },
      "*",
    );
  };

  window.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.isPrimary) return;
      pointerDown = event.button === 0;
      touch = event.pointerType === "touch";
      dismiss();
    },
    true,
  );
  for (const type of ["pointerup", "pointercancel"]) {
    window.addEventListener(type, () => (pointerDown = false), true);
  }
  window.addEventListener(
    "mouseup",
    (event) => {
      if (event.button !== 0) return;
      pointerDown = false;
      const release = touch || event.detail >= 2 ? null : { x: event.clientX, y: event.clientY };
      // A click inside a selection collapses it only after mouseup.
      clearTimeout(timer);
      timer = setTimeout(report, 0, release);
    },
    true,
  );
  document.addEventListener("selectionchange", () => {
    if (pointerDown) return;
    clearTimeout(timer);
    timer = setTimeout(report, 150, null);
  });
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") dismiss();
    },
    true,
  );
  window.addEventListener("message", ({ data }) => {
    if (data?.jsonrpc === "2.0" && data.method === CLEAR_SELECTION_METHOD) {
      getSelection()?.removeAllRanges();
    }
  });
}
