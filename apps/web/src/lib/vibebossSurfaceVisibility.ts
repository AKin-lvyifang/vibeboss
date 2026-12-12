import { type RefObject, useEffect, useState } from "react";
import { observeIntersection } from "./observeIntersection";

type Listener = () => void;

// Base UI marks everything outside a portal, even for menus. Only a modal backdrop covers the work area.
const BACKDROPS = [
  '[data-slot="dialog-backdrop"]',
  '[data-slot="alert-dialog-backdrop"]',
  '[data-slot="sheet-backdrop"]',
].join(",");

function watchDocument(doc: Document) {
  const listeners = new Set<Listener>();
  const reduced = doc.defaultView?.matchMedia("(prefers-reduced-motion: reduce)");
  const state = { covered: Boolean(doc.querySelector(BACKDROPS)), reduced, listeners, dispose };
  const update = () => {
    state.covered = Boolean(doc.querySelector(BACKDROPS));
    for (const refresh of listeners) refresh();
  };
  const observer = new MutationObserver(update);
  observer.observe(doc.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: ["inert", "hidden", "data-base-ui-inert"],
  });
  doc.addEventListener("visibilitychange", update);
  reduced?.addEventListener("change", update);
  function dispose() {
    observer.disconnect();
    doc.removeEventListener("visibilitychange", update);
    reduced?.removeEventListener("change", update);
  }
  return state;
}

const windows = new WeakMap<Document, ReturnType<typeof watchDocument>>();

export function observeSurfaceVisibility(
  element: Element,
  notify: (visible: boolean) => void,
  motionOnly = false,
) {
  const doc = element.ownerDocument;
  const state = windows.get(doc) ?? watchDocument(doc);
  windows.set(doc, state);
  let intersecting = false;
  let last: boolean | undefined;
  const update = () => {
    const visible =
      intersecting &&
      doc.visibilityState === "visible" &&
      !(motionOnly && state.reduced?.matches) &&
      !element.closest("[inert], [hidden]") &&
      !(state.covered && element.closest("[data-base-ui-inert]"));
    if (visible === last) return;
    last = visible;
    notify(visible);
  };
  state.listeners.add(update);
  const unobserve = observeIntersection(
    element,
    (entry) => {
      intersecting = entry.isIntersecting;
      update();
    },
    doc === document ? undefined : { root: doc.documentElement },
  );
  return () => {
    unobserve();
    state.listeners.delete(update);
    if (state.listeners.size === 0) {
      state.dispose();
      windows.delete(doc);
    }
  };
}

export function useSurfaceVisible(ref: RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow visibility of the mounted node in its own window, including modal occlusion.
  useEffect(() => {
    const element = ref.current;
    if (element) return observeSurfaceVisibility(element, setVisible);
  }, [ref]);
  return visible;
}
