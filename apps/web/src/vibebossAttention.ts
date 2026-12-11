import type { ScopedThreadRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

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
}

let state: AttentionState = { enabled: false, queue: [] };
const listeners = new Set<() => void>();
let openThread: ((ref: ScopedThreadRef) => void) | null = null;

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
  state = { enabled, queue };
  for (const listener of listeners) listener();
}

export function registerAttentionNavigator(open: (ref: ScopedThreadRef) => void): () => void {
  openThread = open;
  return () => {
    if (openThread === open) openThread = null;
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
  if (next) openThread?.(next.ref);
}
