import type { VibeBossConfig, VibeBossSaveConfigInput } from "@t3tools/contracts";

/** The fields the Rules page edits; a save sends only the ones that changed. */
const EDITABLE = [
  "leadRules",
  "perAgent",
  "lead",
  "members",
  "sharedRules",
  "reviewModel",
  "memoryApi",
  "memoryAutoTidy",
] as const;
type Editable = (typeof EDITABLE)[number];

export type ConfigEdits = Partial<Pick<VibeBossConfig, Editable>>;
type Patch = VibeBossSaveConfigInput["patch"];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Fields of `next` that differ from `saved`, as unsaved edits laid over the saved config. */
export function editsBetween(saved: VibeBossConfig, next: VibeBossConfig): ConfigEdits {
  const edits: Record<string, unknown> = {};
  for (const key of EDITABLE) if (!same(saved[key], next[key])) edits[key] = next[key];
  return edits as ConfigEdits;
}

/** Leaves out edits that already match the saved config; null when nothing is left. */
export function pendingEdits(saved: VibeBossConfig, edits: ConfigEdits | null): ConfigEdits | null {
  if (edits === null) return null;
  const left = editsBetween(saved, { ...saved, ...edits });
  return Object.keys(left).length === 0 ? null : left;
}

/** A cleared optional field is sent as null, so the server removes it instead of keeping it. */
export function toPatch(edits: ConfigEdits): Patch {
  const patch: Record<string, unknown> = {};
  for (const key of EDITABLE) {
    if (!(key in edits)) continue;
    patch[key] = edits[key] === undefined ? null : edits[key];
  }
  return patch as Patch;
}

export const isConfigConflict = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { readonly _tag?: unknown })._tag === "VibeBossError" &&
  (error as { readonly code?: unknown }).code === "config_conflict";
