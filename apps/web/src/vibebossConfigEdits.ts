import type { VibeBossConfig, VibeBossSaveConfigInput } from "@t3tools/contracts";

/**
 * Unsaved Rules page edits, one draft per field: each agent's rules are their own field. Every
 * change takes a new sequence number, so a save clears only the drafts nobody touched after it
 * went out, whatever their values are.
 */
const SCALAR = [
  "leadRules",
  "lead",
  "members",
  "sharedRules",
  "reviewModel",
  "memoryApi",
  "memoryAutoTidy",
] as const;
type Scalar = (typeof SCALAR)[number];
const AGENT = "perAgent:";

export type ConfigEdits = Partial<Pick<VibeBossConfig, Scalar>> & {
  readonly perAgent?: Readonly<Record<string, string>>;
};
export interface FieldDraft {
  readonly value: unknown;
  readonly seq: number;
}
export type ConfigDrafts = Readonly<Record<string, FieldDraft>>;
type Patch = VibeBossSaveConfigInput["patch"];

function fieldsOf(edits: ConfigEdits): Array<readonly [string, unknown]> {
  const fields: Array<readonly [string, unknown]> = [];
  for (const key of SCALAR) if (key in edits) fields.push([key, edits[key]]);
  for (const [agent, text] of Object.entries(edits.perAgent ?? {})) {
    fields.push([`${AGENT}${agent}`, text]);
  }
  return fields;
}

/** Records each edited field as the latest draft of it, changed back to its old value or not. */
export function recordEdits(
  drafts: ConfigDrafts,
  seq: number,
  edits: ConfigEdits,
): { readonly drafts: ConfigDrafts; readonly seq: number } {
  const next: Record<string, FieldDraft> = { ...drafts };
  let last = seq;
  for (const [key, value] of fieldsOf(edits)) next[key] = { value, seq: ++last };
  return { drafts: next, seq: last };
}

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

/** The drafts a save sends, with the sequence each had when it went out. */
export function draftsToSend(drafts: ConfigDrafts, keys: ReadonlyArray<string> | "all") {
  return Object.fromEntries(
    Object.entries(drafts).filter(([key]) => keys === "all" || keys.includes(key)),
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

/** After a save went through: drops the drafts it carried unless they changed since. */
export function settleSaved(drafts: ConfigDrafts, sent: ConfigDrafts): ConfigDrafts {
  return Object.fromEntries(
    Object.entries(drafts).filter(([key, draft]) => sent[key]?.seq !== draft.seq),
  );
}

/** Fields of `next` that differ from `config`: what an applied suggestion changed. */
export function editsBetween(config: VibeBossConfig, next: VibeBossConfig): ConfigEdits {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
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
