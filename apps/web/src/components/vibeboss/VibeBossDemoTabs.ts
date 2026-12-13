import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { DemoSlot, ScopedThreadRef } from "@t3tools/contracts";

import { previewStateAtom } from "~/previewStateStore";
import { rightPanelHostRef } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";

interface DemoTab {
  readonly tabId: string;
  readonly version: string;
  readonly workspaceRoot: string;
}

const tabsByHost = new Map<string, Map<string, DemoTab>>();
const hostKeyOf = (threadRef: ScopedThreadRef) => scopedThreadKey(rightPanelHostRef(threadRef));
const slotKeyOf = (threadRef: ScopedThreadRef, slot: DemoSlot) =>
  `${scopedThreadKey(threadRef)}:${slot}`;

export function demoTabForSlot(threadRef: ScopedThreadRef, slot: DemoSlot) {
  return tabsByHost.get(hostKeyOf(threadRef))?.get(slotKeyOf(threadRef, slot));
}

export function isOpenedDemoTab(threadRef: ScopedThreadRef, tabId: string) {
  for (const tab of tabsByHost.get(hostKeyOf(threadRef))?.values() ?? []) {
    if (tab.tabId === tabId) return true;
  }
  return false;
}

export function rememberDemoTab(
  threadRef: ScopedThreadRef,
  hostRef: ScopedThreadRef,
  slot: DemoSlot,
  tab: DemoTab,
) {
  const hostKey = scopedThreadKey(hostRef);
  const preview = previewStateAtom(hostKey);
  const state = appAtomRegistry.get(preview);
  if (!Object.hasOwn(state.sessions, tab.tabId)) return;
  let tracked = tabsByHost.get(hostKey);
  if (tracked === undefined) {
    const slots = new Map<string, DemoTab>();
    const unsubscribe = appAtomRegistry.subscribe(preview, (next) => {
      for (const [key, opened] of slots) {
        if (!Object.hasOwn(next.sessions, opened.tabId)) slots.delete(key);
      }
      if (slots.size === 0) {
        tabsByHost.delete(hostKey);
        unsubscribe();
      }
    });
    tracked = slots;
    tabsByHost.set(hostKey, tracked);
  }
  tracked.set(slotKeyOf(threadRef, slot), tab);
}
