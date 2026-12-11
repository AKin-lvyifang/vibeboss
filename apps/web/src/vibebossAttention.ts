import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { readLocalStorageValue } from "./hooks/useLocalStorage";
import { ADVANCE_AFTER_HANDLED_KEY, AdvanceAfterHandled } from "./vibebossSplitView";

/** VibeBoss: threads waiting on the user across every project, longest wait first. The split view's sidebar publishes it. */
export interface AttentionThread {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
}

interface AttentionState {
  /** Only the split view offers the jump. */
  readonly enabled: boolean;
  readonly queue: ReadonlyArray<AttentionThread>;
  /** The thread an automatic jump left, shown while the user is on the thread it opened. */
  readonly handled: { readonly from: AttentionThread; readonly toKey: string } | null;
}

let state: AttentionState = { enabled: false, queue: [], handled: null };
const listeners = new Set<() => void>();
let navigator: {
  readonly open: (ref: ScopedThreadRef) => void;
  readonly titleOf: (key: string) => string | null;
} | null = null;

function setState(next: AttentionState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAttentionState(): AttentionState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}

const queueSignature = (queue: ReadonlyArray<AttentionThread>) =>
  queue.map((thread) => `${thread.key}\u0000${thread.title}`).join("\n");

export function publishAttentionQueue(enabled: boolean, queue: ReadonlyArray<AttentionThread>) {
  if (enabled === state.enabled && queueSignature(queue) === queueSignature(state.queue)) return;
  // The split column remounts on navigation, so a brief disable keeps the notice of a jump.
  setState({ ...state, enabled, queue });
}

export function registerAttentionNavigator(next: NonNullable<typeof navigator>): () => void {
  navigator = next;
  return () => {
    if (navigator === next) navigator = null;
  };
}

export function nextAttentionThread(
  queue: ReadonlyArray<AttentionThread>,
  currentKey: string | null,
): AttentionThread | null {
  return queue.find((thread) => thread.key !== currentKey) ?? null;
}

export function openNextAttention(currentKey: string | null) {
  const next = nextAttentionThread(state.queue, currentKey);
  if (!next || !navigator) return;
  setState({ ...state, handled: null });
  navigator.open(next.ref);
}

/** After a send, an approval or a denial: with the switch on, open the next waiting thread. */
export function advanceAfterThreadHandled(ref: ScopedThreadRef) {
  if (!state.enabled || !navigator) return;
  if (!readLocalStorageValue(ADVANCE_AFTER_HANDLED_KEY, false, AdvanceAfterHandled)) return;
  const key = scopedThreadKey(ref);
  const next = nextAttentionThread(state.queue, key);
  if (!next) return;
  const title =
    state.queue.find((thread) => thread.key === key)?.title ?? navigator.titleOf(key) ?? "";
  setState({ ...state, handled: { from: { key, ref, title }, toKey: next.key } });
  navigator.open(next.ref);
}

export function returnToHandledThread() {
  const handled = state.handled;
  if (!handled || !navigator) return;
  setState({ ...state, handled: null });
  navigator.open(handled.from.ref);
}

export function dismissHandledNotice() {
  if (state.handled !== null) setState({ ...state, handled: null });
}
