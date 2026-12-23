// VibeBoss: the memory proposal a thread's right panel previews, and the newest card each click
// answered with. The card, the panel and the menu-bar HUD share them, so a click in one shows in
// the others before the timeline catches up.
import type { EnvironmentId, MemoryProposal, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";

export interface MemoryProposalTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly proposalId: string;
  readonly itemId: string;
}

interface MemoryProposalStore {
  readonly jump: Omit<MemoryProposalTarget, "itemId"> | null;
  readonly reveal: (target: Omit<MemoryProposalTarget, "itemId">) => void;
  /** Keyed by the thread whose panel shows it. */
  readonly previews: Readonly<Record<string, MemoryProposalTarget>>;
  /** Keyed by environment, thread and proposal. */
  readonly answered: Readonly<Record<string, MemoryProposal>>;
  readonly setPreview: (panelKey: string, target: MemoryProposalTarget) => void;
  readonly recordAnswer: (environmentId: EnvironmentId, proposal: MemoryProposal) => void;
}

export const memoryProposalKey = (
  environmentId: string,
  threadId: string,
  proposalId: string,
): string => `${environmentId}\u0000${threadId}\u0000${proposalId}`;

export const useMemoryProposalStore = create<MemoryProposalStore>((set) => ({
  jump: null,
  reveal: (jump) => set({ jump }),
  previews: {},
  answered: {},
  setPreview: (panelKey, target) =>
    set((state) => ({ previews: { ...state.previews, [panelKey]: target } })),
  recordAnswer: (environmentId, proposal) =>
    set((state) => {
      const key = memoryProposalKey(environmentId, proposal.threadId, proposal.proposalId);
      const known = state.answered[key];
      if (known !== undefined && known.revision >= proposal.revision) return state;
      return { answered: { ...state.answered, [key]: proposal } };
    }),
}));

/** Whichever copy of the card is newer; the server bumps the revision on every change. */
export function newestProposal(
  a: MemoryProposal | null | undefined,
  b: MemoryProposal | null | undefined,
): MemoryProposal | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return b.revision > a.revision ? b : a;
}
