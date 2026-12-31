import {
  DEMO_LOCATE_METHOD,
  DEMO_LOCATED_METHOD,
  DEMO_PLACES_METHOD,
  DEMO_READY_METHOD,
  DEMO_TRACK_METHOD,
} from "./protocol.ts";

const MAX_TEXT = 80;
const MAX_SELECTOR = 500;

document.currentScript?.remove();

const clean = (text) =>
  (text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT)
    // Never half of an emoji.
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();

const nameOf = (element) =>
  clean(element.innerText) ||
  clean(
    element.getAttribute("aria-label") ||
      element.getAttribute("alt") ||
      element.getAttribute("placeholder") ||
      element.getAttribute("title"),
  );

/** The shortest path that finds only this element, starting from the nearest ID. */
function selectorOf(element) {
  let path = "";
  for (let node = element; node; node = node.parentElement) {
    const tag = CSS.escape(node.localName);
    const twins = [...(node.parentElement?.children ?? [])].filter(
      (other) => other.localName === node.localName,
    );
    const byId = node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1;
    const step = byId
      ? `#${CSS.escape(node.id)}`
      : twins.length > 1
        ? `${tag}:nth-of-type(${twins.indexOf(node) + 1})`
        : tag;
    path = path ? `${step} > ${path}` : step;
    if (document.querySelectorAll(path).length === 1) break;
  }
  return path;
}

const scrolls = (element) => {
  const { overflowX, overflowY } = getComputedStyle(element);
  return (
    (element.scrollHeight > element.clientHeight && /auto|scroll/.test(overflowY)) ||
    (element.scrollWidth > element.clientWidth && /auto|scroll/.test(overflowX))
  );
};

function areaScrollOf(element) {
  for (let node = element; node; node = node.parentElement) {
    if (node === document.body || node === document.documentElement) return undefined;
    if (scrolls(node)) return { x: node.scrollLeft, y: node.scrollTop };
  }
  return undefined;
}

const share = (part, whole) => (whole > 0 ? Math.min(1, Math.max(0, part / whole)) : 0);

function locate(x, y) {
  const hit = document.elementFromPoint(x, y);
  if (!hit || hit === document.body || hit === document.documentElement) return null;
  // A click on a button's icon means the button.
  const element =
    hit.closest("button,a,label,summary,[role=button],[role=tab]") ??
    hit.closest("svg")?.closest(":not(svg, svg *)") ??
    hit;
  const selector = selectorOf(element);
  if (selector.length > MAX_SELECTOR) return null;
  const rect = element.getBoundingClientRect();
  const areaScroll = areaScrollOf(element);
  return {
    tag: element.localName.slice(0, 64),
    text: nameOf(element),
    selector,
    offset: { x: share(x - rect.left, rect.width), y: share(y - rect.top, rect.height) },
    scroll: { x: scrollX, y: scrollY },
    ...(areaScroll && { areaScroll }),
  };
}

/** The same words must still be there: another tab can put a different element at the same path. */
function find({ selector, text }) {
  try {
    return [...document.querySelectorAll(selector)].find(
      (element) =>
        element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false &&
        nameOf(element) === text,
    );
  } catch {
    return undefined;
  }
}

/** Where the note's point is now; null once it is scrolled away, clipped or covered. */
function placeOf(element, { offset }) {
  if (!element?.isConnected) return null;
  const rect = element.getBoundingClientRect();
  // The far edges belong to whatever comes next.
  const x = Math.min(rect.left + rect.width * offset.x, rect.right - 0.5);
  const y = Math.min(rect.top + rect.height * offset.y, rect.bottom - 0.5);
  const hit = document.elementFromPoint(x, y);
  return hit && element.contains(hit) ? { x, y } : null;
}

const host = window.parent;
if (host !== window) {
  const post = (method, params) => host.postMessage({ jsonrpc: "2.0", method, params }, "*");
  let targets = [];
  let elements = [];
  let stale = false;
  let frame = 0;
  let reported = "";
  let stop = null;

  const measure = () => {
    frame = 0;
    if (stale) elements = targets.map(find);
    stale = false;
    const places = targets.map((target, index) => placeOf(elements[index], target));
    const key = JSON.stringify(places);
    if (key === reported) return;
    reported = key;
    post(DEMO_PLACES_METHOD, { places });
  };
  const schedule = () => {
    frame ||= requestAnimationFrame(measure);
  };
  const recheck = () => {
    stale = true;
    schedule();
  };

  // Only pages with notes are watched.
  const watch = () => {
    const listening = new AbortController();
    const { signal } = listening;
    window.addEventListener("scroll", schedule, { capture: true, passive: true, signal });
    const resized = () => {
      // The panel reads places against the page's size, so the same point is news.
      reported = "";
      recheck();
    };
    window.addEventListener("resize", resized, { signal });
    // Tabs made with CSS alone change nothing in the document.
    for (const type of ["change", "click", "transitionend", "animationend", "load"]) {
      window.addEventListener(type, recheck, { capture: true, signal });
    }
    const changes = new MutationObserver(recheck);
    changes.observe(document, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    return () => {
      listening.abort();
      changes.disconnect();
      cancelAnimationFrame(frame);
      frame = 0;
    };
  };

  window.addEventListener("message", ({ source, data }) => {
    if (source !== host || data?.jsonrpc !== "2.0") return;
    if (data.method === DEMO_LOCATE_METHOD) {
      const { id, x, y } = data.params ?? {};
      let target = null;
      try {
        target = locate(x, y);
      } catch {}
      post(DEMO_LOCATED_METHOD, { id, target });
    } else if (data.method === DEMO_TRACK_METHOD && Array.isArray(data.params?.targets)) {
      targets = data.params.targets;
      if (targets.length === 0) {
        stop?.();
        stop = null;
      } else {
        stop ??= watch();
      }
      stale = true;
      reported = "";
      // Answer at once: a page that is not painted yet has no frames.
      measure();
    }
  });
  post(DEMO_READY_METHOD, {});
}
