// VibeBoss: one read of a memory proposal item's preview, shared by the chat card, the right panel
// and the menu-bar HUD. It goes through the guarded command so the session's scopes are checked
// on the card's own environment; a plain query is refused before it is sent.
import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, MemoryProposalPreview, ThreadId } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { useContext, useEffect } from "react";
import { create } from "zustand";

import { vibeBossEnvironment } from "./state/vibeboss";

export interface PreviewRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly proposalId: string;
  readonly itemId: string;
  /** The item revision the preview is read for; a new revision reads it again. */
  readonly revision: number;
}

export type PreviewState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: typeof MemoryProposalPreview.Type }
  | { readonly status: "failed"; readonly error: string };

export const previewKey = (ref: PreviewRef) =>
  [ref.environmentId, ref.threadId, ref.proposalId, ref.itemId, ref.revision].join("\u0000");

export const useMemoryProposalPreviews = create<{
  readonly entries: Readonly<Record<string, PreviewState>>;
}>(() => ({ entries: {} }));

const setEntry = (key: string, state: PreviewState) =>
  useMemoryProposalPreviews.setState((current) => ({
    entries: { ...current.entries, [key]: state },
  }));

/** Reads the preview unless it is loaded or loading; `force` reads a failed one again. */
export async function loadMemoryProposalPreview(
  registry: AtomRegistry.AtomRegistry,
  ref: PreviewRef,
  force = false,
): Promise<PreviewState> {
  const key = previewKey(ref);
  const known = useMemoryProposalPreviews.getState().entries[key];
  if (known !== undefined && (known.status !== "failed" || !force)) return known;
  setEntry(key, { status: "loading" });
  const result = await runAtomCommand(
    registry,
    vibeBossEnvironment.memoryProposalPreview,
    {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, proposalId: ref.proposalId, itemId: ref.itemId },
    },
    { reportFailure: false },
  );
  const next: PreviewState =
    result._tag === "Success"
      ? { status: "ready", data: result.value }
      : {
          status: "failed",
          error: (() => {
            const failure = squashAtomCommandFailure(result);
            return failure instanceof Error ? failure.message : "";
          })(),
        };
  setEntry(key, next);
  return next;
}

/** The preview of one item at one revision; null reads nothing. */
export function useMemoryProposalPreview(ref: PreviewRef | null) {
  const registry = useContext(RegistryContext);
  const key = ref === null ? null : previewKey(ref);
  const state = useMemoryProposalPreviews((current) =>
    key === null ? undefined : current.entries[key],
  );
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  const proposalId = ref?.proposalId;
  const itemId = ref?.itemId;
  const revision = ref?.revision;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the item's preview from its environment the first time it is shown
  useEffect(() => {
    if (
      environmentId === undefined ||
      threadId === undefined ||
      proposalId === undefined ||
      itemId === undefined ||
      revision === undefined
    )
      return;
    void loadMemoryProposalPreview(registry, {
      environmentId,
      threadId,
      proposalId,
      itemId,
      revision,
    });
  }, [registry, environmentId, threadId, proposalId, itemId, revision]);
  return {
    state: state ?? (ref === null ? null : ({ status: "loading" } as const)),
    retry: () => {
      if (ref !== null) void loadMemoryProposalPreview(registry, ref, true);
    },
  };
}
