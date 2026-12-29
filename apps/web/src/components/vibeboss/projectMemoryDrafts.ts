// VibeBoss: switching tabs, projects or conversations unmounts the memory page, so its unsaved
// edits live outside it until the user saves or cancels them.
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { VibeBossMemoryFile } from "@t3tools/contracts/vibebossMemory";
import { create } from "zustand";

interface MemoryDraft {
  readonly text: string;
  /** Kept so a file archived elsewhere while it is edited can still be shown and saved. */
  readonly file: VibeBossMemoryFile | null;
  /** What the text started from, so a save cannot replace a newer one unnoticed. */
  readonly version?: string | undefined;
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

/** Files with a save or a delete on its way. The page can be left and opened again meanwhile. */
export const useMemoryRequests = create<Readonly<Record<string, true>>>()(() => ({}));

/** Runs one request on a file. Does nothing while another is on its way. */
export async function requestOnMemoryFile(key: string, request: () => Promise<void>) {
  if (useMemoryRequests.getState()[key]) return;
  useMemoryRequests.setState({ [key]: true });
  try {
    await request();
  } finally {
    useMemoryRequests.setState(({ [key]: _, ...rest }) => rest, true);
  }
}
