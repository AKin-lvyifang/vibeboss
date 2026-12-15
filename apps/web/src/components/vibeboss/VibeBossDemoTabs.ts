import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { previewStateAtom } from "~/previewStateStore";
import { rightPanelHostRef } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";

/**
 * What a preview tab shows: one stored version, so a slot and the library share its tab, or on
 * servers without versions a slot's current page, replaced when the slot's demo changes.
 */
export type DemoTabTarget =
  | { readonly kind: "version"; readonly versionId: string }
  | { readonly kind: "slot"; readonly slot: number };

interface DemoTab {
  readonly tabId: string;
  readonly version: string;
}

const tabsByHost = new Map<string, Map<string, DemoTab>>();
const hostKeyOf = (threadRef: ScopedThreadRef) => scopedThreadKey(rightPanelHostRef(threadRef));
const tabKeyOf = (threadRef: ScopedThreadRef, workspaceRoot: string, target: DemoTabTarget) =>
  JSON.stringify([
    scopedThreadKey(threadRef),
    workspaceRoot,
    target.kind,
    target.kind === "version" ? target.versionId : target.slot,
  ]);

export function demoTabFor(
  threadRef: ScopedThreadRef,
  workspaceRoot: string,
  target: DemoTabTarget,
) {
  return tabsByHost.get(hostKeyOf(threadRef))?.get(tabKeyOf(threadRef, workspaceRoot, target));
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
  workspaceRoot: string,
  target: DemoTabTarget,
  tab: DemoTab,
) {
  const hostKey = scopedThreadKey(hostRef);
  const preview = previewStateAtom(hostKey);
  const state = appAtomRegistry.get(preview);
  if (!Object.hasOwn(state.sessions, tab.tabId)) return;
  let tracked = tabsByHost.get(hostKey);
  if (tracked === undefined) {
    const tabs = new Map<string, DemoTab>();
    const unsubscribe = appAtomRegistry.subscribe(preview, (next) => {
      for (const [key, opened] of tabs) {
        if (!Object.hasOwn(next.sessions, opened.tabId)) tabs.delete(key);
      }
      if (tabs.size === 0) {
        tabsByHost.delete(hostKey);
        unsubscribe();
      }
    });
    tracked = tabs;
    tabsByHost.set(hostKey, tracked);
  }
  tracked.set(tabKeyOf(threadRef, workspaceRoot, target), tab);
}
