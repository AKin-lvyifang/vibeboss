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

/**
 * Unsaved edits laid over the saved config. `perAgent` holds only the agents edited here: the
 * server merges it by key, so another agent's rules saved meanwhile are never sent back.
 */
export type ConfigEdits = Partial<Pick<VibeBossConfig, Editable>>;
type Patch = VibeBossSaveConfigInput["patch"];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function applyEdits(saved: VibeBossConfig, edits: ConfigEdits | null): VibeBossConfig {
  if (edits === null) return saved;
  return {
    ...saved,
    ...edits,
    perAgent: { ...saved.perAgent, ...edits.perAgent },
  };
}

/** Later edits win; agents' rules combine by agent. */
export function mergeEdits(earlier: ConfigEdits | null, later: ConfigEdits | null): ConfigEdits {
  const perAgent =
    earlier?.perAgent || later?.perAgent ? { ...earlier?.perAgent, ...later?.perAgent } : null;
  return { ...earlier, ...later, ...(perAgent === null ? {} : { perAgent }) };
}

/** Fields of `next` that differ from `saved`; for agents' rules, only the agents that differ. */
export function editsBetween(saved: VibeBossConfig, next: VibeBossConfig): ConfigEdits {
  const edits: Record<string, unknown> = {};
  for (const key of EDITABLE) {
    if (key === "perAgent") {
      const changed = Object.entries(next.perAgent).filter(
        ([agent, text]) => saved.perAgent[agent] !== text,
      );
      if (changed.length > 0) edits.perAgent = Object.fromEntries(changed);
    } else if (!same(saved[key], next[key])) {
      edits[key] = next[key];
    }
  }
  return edits as ConfigEdits;
}

/** Leaves out edits that already match the saved config; null when nothing is left. */
export function pendingEdits(saved: VibeBossConfig, edits: ConfigEdits | null): ConfigEdits | null {
  if (edits === null) return null;
  const left = editsBetween(saved, applyEdits(saved, edits));
  return Object.keys(left).length === 0 ? null : left;
}

/** What is left of `current` once `sent` is saved: edits made after the save went out stay. */
export function withoutSent(current: ConfigEdits | null, sent: ConfigEdits): ConfigEdits | null {
  if (current === null) return null;
  const left: Record<string, unknown> = {};
  for (const key of EDITABLE) {
    if (!(key in current)) continue;
    if (key === "perAgent") {
      const agents = Object.entries(current.perAgent ?? {}).filter(
        ([agent, text]) => sent.perAgent?.[agent] !== text,
      );
      if (agents.length > 0) left.perAgent = Object.fromEntries(agents);
    } else if (!(key in sent) || !same(current[key], sent[key])) {
      left[key] = current[key];
    }
  }
  return Object.keys(left).length === 0 ? null : (left as ConfigEdits);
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
