// VibeBoss: an organizer run takes up to minutes, so its progress lives outside the Knowledge page
// and is still there when the user comes back to it.
import { create } from "zustand";

interface KnowledgePageState {
  readonly organizing: boolean;
  /** Why the last run left files unorganized; null when it left none. */
  readonly notice: string | null;
  /** The unorganized files the automatic run last tried, so a failed run is not repeated. */
  readonly attempted: string;
  /** Bumped when knowledge update batches change, so open lists and chat notices read again. */
  readonly updatesVersion: number;
  /** Bumped after a fresh library read, which can commit a topic catch-up batch of its own. */
  readonly recordsVersion: number;
}

export const useKnowledgePageStore = create<KnowledgePageState>()(() => ({
  organizing: false,
  notice: null,
  attempted: "",
  updatesVersion: 0,
  recordsVersion: 0,
}));

export const setKnowledgePage = (next: Partial<KnowledgePageState>) =>
  useKnowledgePageStore.setState(next);

export const bumpKnowledgeUpdates = () =>
  useKnowledgePageStore.setState((state) => ({ updatesVersion: state.updatesVersion + 1 }));

export const bumpKnowledgeRecords = () =>
  useKnowledgePageStore.setState((state) => ({ recordsVersion: state.recordsVersion + 1 }));
