// VibeBoss: switching tabs, projects or conversations unmounts the memory page, so its unsaved
// edits live outside it until the user saves or cancels them.
import type { EnvironmentId, ProjectId, VibeBossMemoryFile } from "@t3tools/contracts";
import { create } from "zustand";

interface MemoryDraft {
  readonly text: string;
  /** Kept so a file archived elsewhere while it is edited can still be shown and saved. */
  readonly file: VibeBossMemoryFile | null;
}

export const useMemoryDrafts = create<Readonly<Record<string, MemoryDraft>>>()(() => ({}));

export const memoryDraftKey = (
  target: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  path: string,
) => JSON.stringify([target.environmentId, target.projectId, path]);

export function setMemoryDraft(key: string, draft: MemoryDraft | null) {
  useMemoryDrafts.setState(
    ({ [key]: _, ...rest }) => (draft ? { ...rest, [key]: draft } : rest),
    true,
  );
}
