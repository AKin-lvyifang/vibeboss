import type { VibeBossConfig, VibeBossSaveConfigInput } from "@t3tools/contracts/vibeboss";

/**
 * Unsaved Rules page edits, one draft per field; each agent's rules are their own field. A draft
 * keeps the server value it started from (`base`), so only fields that really differ from it are
 * sent, and a revision count, so a save clears only drafts nobody touched after it went out.
 */
const SCALAR = [
  "leadRules",
  "lead",
  "members",
  "sharedRules",
  "commonRules",
  "reviewModel",
  "memoryApi",
  "memoryAutoTidy",
  "personalMemoryWriteMode",
  "leadRulesWriteMode",
] as const;
type Scalar = (typeof SCALAR)[number];
const AGENT = "perAgent:";

export type ConfigEdits = Partial<Pick<VibeBossConfig, Scalar>> & {
  readonly perAgent?: Readonly<Record<string, string>>;
};
export interface FieldDraft {
  readonly value: unknown;
  readonly base: unknown;
  readonly rev: number;
}
export type ConfigDrafts = Readonly<Record<string, FieldDraft>>;
type Patch = VibeBossSaveConfigInput["patch"];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const changed = (draft: FieldDraft) => !same(draft.value, draft.base);

function fieldsOf(edits: ConfigEdits): Array<readonly [string, unknown]> {
  const fields: Array<readonly [string, unknown]> = [];
  for (const key of SCALAR) if (key in edits) fields.push([key, edits[key]]);
  for (const [agent, text] of Object.entries(edits.perAgent ?? {})) {
    fields.push([`${AGENT}${agent}`, text]);
  }
  return fields;
}

function fieldOf(config: VibeBossConfig, key: string): unknown {
  if (key === "commonRules") return config.commonRules ?? "";
  return key.startsWith(AGENT) ? config.perAgent[key.slice(AGENT.length)] : config[key as Scalar];
}

/**
 * Records each edited field. A field without a draft starts one from the value `shown` has now.
 * Revisions come from one counter that never repeats, so an old save's answer can only clear the
 * exact edit it carried. A draft is kept even when typed back to its base: a save of it may be in
 * flight.
 */
export function recordEdits(
  drafts: ConfigDrafts,
  shown: VibeBossConfig,
  edits: ConfigEdits,
  nextRev: number,
): { readonly drafts: ConfigDrafts; readonly nextRev: number } {
  const next: Record<string, FieldDraft> = { ...drafts };
  let rev = nextRev;
  for (const [key, value] of fieldsOf(edits)) {
    const draft = next[key];
    next[key] = {
      value,
      base: draft === undefined ? fieldOf(shown, key) : draft.base,
      rev: rev++,
    };
  }
  return { drafts: next, nextRev: rev };
}

/**
 * Moves drafts whose field was changed elsewhere since they were started onto the value the server
 * has now; null when there are none. The text stays, so saving again replaces that value knowingly.
 */
export function rebaseStale(
  drafts: ConfigDrafts,
  sent: ConfigDrafts,
  server: VibeBossConfig,
): ConfigDrafts | null {
  const stale = Object.entries(sent).filter(([key, draft]) => {
    const now = fieldOf(server, key);
    return changed(draft) && !same(now, draft.base) && !same(now, draft.value);
  });
  if (stale.length === 0) return null;
  return {
    ...drafts,
    ...Object.fromEntries(
      stale.map(([key, draft]) => [key, { ...draft, base: fieldOf(server, key) }]),
    ),
  };
}

export const hasChanges = (drafts: ConfigDrafts) => Object.values(drafts).some(changed);

/** Drafted fields show their draft; every other field shows the server's latest value. */
export function withDrafts(config: VibeBossConfig, drafts: ConfigDrafts): VibeBossConfig {
  const fields: Record<string, unknown> = {};
  const perAgent: Record<string, string> = { ...config.perAgent };
  for (const [key, draft] of Object.entries(drafts)) {
    if (key.startsWith(AGENT)) perAgent[key.slice(AGENT.length)] = draft.value as string;
    else fields[key] = draft.value;
  }
  return { ...config, ...fields, perAgent };
}

/** The drafts a save sends: only those that differ from where they started. */
export function draftsToSend(drafts: ConfigDrafts, keys: ReadonlyArray<string> | "all") {
  return Object.fromEntries(
    Object.entries(drafts).filter(
      ([key, draft]) => (keys === "all" || keys.includes(key)) && changed(draft),
    ),
  ) as ConfigDrafts;
}

/** Only the fields sent; agents' rules only for the agents sent, which the server merges by key. */
export function toPatch(sent: ConfigDrafts): Patch {
  const patch: Record<string, unknown> = {};
  const perAgent: Record<string, string> = {};
  for (const [key, { value }] of Object.entries(sent)) {
    if (key.startsWith(AGENT)) perAgent[key.slice(AGENT.length)] = value as string;
    else patch[key] = value === undefined ? null : value;
  }
  if (Object.keys(perAgent).length > 0) patch.perAgent = perAgent;
  return patch as Patch;
}

/**
 * After a save went through: a draft untouched since is done; one edited since stays, now
 * measured against what the server kept of it.
 */
export function settleSaved(
  drafts: ConfigDrafts,
  sent: ConfigDrafts,
  saved: VibeBossConfig,
): ConfigDrafts {
  const next: Record<string, FieldDraft> = {};
  for (const [key, draft] of Object.entries(drafts)) {
    const out = sent[key];
    if (out === undefined) next[key] = draft;
    else if (out.rev !== draft.rev) next[key] = { ...draft, base: fieldOf(saved, key) };
  }
  return next;
}

/**
 * After the page reads the server again: drafts with nothing left to save give way to it, except
 * those a save in flight still has to answer for.
 */
export function pruneUnchanged(
  drafts: ConfigDrafts,
  inFlight: Readonly<Record<string, number>> = {},
): ConfigDrafts {
  return Object.fromEntries(
    Object.entries(drafts).filter(([key, draft]) => changed(draft) || key in inFlight),
  );
}

/** Fields of `next` that differ from `config`: used to bring back discarded edits. */
export function editsBetween(config: VibeBossConfig, next: VibeBossConfig): ConfigEdits {
  const edits: Record<string, unknown> = {};
  for (const key of SCALAR) if (!same(config[key], next[key])) edits[key] = next[key];
  const agents = Object.entries(next.perAgent).filter(
    ([agent, text]) => config.perAgent[agent] !== text,
  );
  if (agents.length > 0) edits.perAgent = Object.fromEntries(agents);
  return edits as ConfigEdits;
}

export const draftKeysOf = (edits: ConfigEdits) => fieldsOf(edits).map(([key]) => key);

export const isConfigConflict = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { readonly _tag?: unknown })._tag === "VibeBossError" &&
  (error as { readonly code?: unknown }).code === "config_conflict";
