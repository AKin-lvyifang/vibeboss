import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SyncCatalog, SyncIssue, SyncState } from "@t3tools/contracts/vibebossSync";

export type SyncDevice = SyncState["devices"][number];
export type SyncPair = SyncState["pairs"][number];
export type SyncProject = SyncCatalog["projects"][number];
export type SyncSkill = SyncCatalog["skills"][number];
export type SyncSelection = SyncState["selection"];
export type SyncReason = SyncIssue["reason"];

/** What stops syncing, the one to solve first at the front. */
const BLOCKERS: ReadonlyArray<SyncReason> = [
  "device_limit",
  "login_required",
  "subscription_required",
  "subscription_expired",
  "device_mismatch",
  "switch_to_custom",
  "custom_tunnel_failed",
  "policy_disabled",
  "permission_denied",
  "update_required",
  "relink_required",
  "identity_mismatch",
  "line_offline",
  "waiting_online",
  "backup_failed",
  "write_failed",
  "read_failed",
  "folder_missing",
];
/** These hold up part of the work, and do not keep sync from being turned on. */
const HOLDUPS: ReadonlyArray<SyncReason> = ["rules_pending", "agent_missing"];

/** The same problem is reported on the group, its computer and its link; each is kept once. */
export function syncIssues(state: SyncState): ReadonlyArray<SyncIssue> {
  const seen = new Map<string, SyncIssue>();
  for (const issue of [
    ...state.issues,
    ...state.devices.flatMap((device) => device.issues),
    ...state.links.flatMap((link) => link.issues),
  ]) {
    const key = JSON.stringify(Object.entries(issue).toSorted(([a], [b]) => (a < b ? -1 : 1)));
    if (!seen.has(key)) seen.set(key, issue);
  }
  return [...seen.values()];
}

export const includedDevices = (state: SyncState) =>
  state.devices.filter((device) => device.included);

/** Why sync waits, or why it cannot be turned on. Null while the whole group is working. */
export function syncBlocker(state: SyncState): SyncIssue | null {
  const reasons = !state.enabled
    ? BLOCKERS
    : state.phase === "paused"
      ? [...BLOCKERS, ...HOLDUPS]
      : (["device_limit"] satisfies ReadonlyArray<SyncReason>);
  const [first] = syncIssues(state)
    .filter((issue) => reasons.includes(issue.reason))
    .toSorted((a, b) => reasons.indexOf(a.reason) - reasons.indexOf(b.reason));
  if (first !== undefined) return first;
  if (state.enabled && state.phase !== "paused") return null;
  const offline = includedDevices(state).find((device) => !device.online);
  return offline === undefined
    ? null
    : { reason: "waiting_online", environmentId: offline.environmentId };
}

const MERGING: ReadonlyArray<SyncState["phase"]> = ["backing_up", "initial_merge", "rejoining"];

export const isMerging = (phase: SyncState["phase"]) => MERGING.includes(phase);
/** Long steps the group should finish before its members change. */
export const isBusy = (state: SyncState) =>
  state.enabled && (isMerging(state.phase) || state.phase === "catching_up");

export type SyncControlState =
  | "out"
  | "paused"
  | "merging"
  | "catching_up"
  | "checking"
  | "syncing"
  | "synced";

function deviceState(state: SyncState, device: SyncDevice): SyncControlState {
  if (!state.enabled || !device.included || device.phase === "disconnected") return "out";
  const own = state.links.find(
    (link) =>
      (link.from === state.environmentId && link.to === device.environmentId) ||
      (link.to === state.environmentId && link.from === device.environmentId),
  );
  if (!device.online || device.phase === "paused" || own?.phase === "paused") return "paused";
  if (isMerging(device.phase)) return "merging";
  switch (device.phase) {
    case "catching_up":
    case "checking":
    case "syncing":
      return device.phase;
    default:
      return state.phase === "paused" && includedDevices(state).length < 3 ? "paused" : "synced";
  }
}

const CONTROL_RANK: ReadonlyArray<SyncControlState> = [
  "out",
  "paused",
  "merging",
  "catching_up",
  "checking",
  "syncing",
  "synced",
];

/** One control stands for the computers it names; the worst of them decides what it says. */
export function controlState(
  state: SyncState,
  devices: ReadonlyArray<SyncDevice>,
): SyncControlState {
  return devices
    .map((device) => deviceState(state, device))
    .reduce(
      (worst, next) => (CONTROL_RANK.indexOf(next) < CONTROL_RANK.indexOf(worst) ? next : worst),
      "synced",
    );
}

/** The VibeBoss connection carries a fixed number of computers; own tunnels and direct links do not. */
export const isFull = (state: SyncState) => state.limit !== null && state.count >= state.limit;

export const deviceLabel = (state: SyncState, environmentId: EnvironmentId) =>
  state.devices.find((device) => device.environmentId === environmentId)?.label ?? environmentId;

export const projectIn = (catalog: SyncCatalog | null, ref: SyncPair["projects"][number]) =>
  catalog?.projects.find(
    (project) => project.environmentId === ref.environmentId && project.projectId === ref.projectId,
  );

/** Registered projects on these computers that no pair uses. */
export function unpairedProjects(state: SyncState, catalog: SyncCatalog) {
  const paired = new Set(
    state.pairs.flatMap((pair) =>
      pair.projects.map((ref) => `${ref.environmentId}\n${ref.projectId}`),
    ),
  );
  const known = new Set(state.devices.map((device) => device.environmentId));
  return catalog.projects.filter(
    (project) =>
      known.has(project.environmentId) &&
      !paired.has(`${project.environmentId}\n${project.projectId}`),
  );
}

/** The different names one paired project has on its computers. */
export function pairTitles(pair: SyncPair, catalog: SyncCatalog | null): ReadonlyArray<string> {
  const titles = pair.projects.flatMap((ref) => projectIn(catalog, ref)?.title ?? []);
  return [...new Set([...titles, ...(titles.includes(pair.title) ? [] : [pair.title])])];
}

/** Skills that sync now: under the size limit and not left out. */
export const chosenSkills = (selection: SyncSelection, skills: ReadonlyArray<SyncSkill>) =>
  selection.skills
    ? skills.filter(
        (skill) => !skill.overLimit && !selection.excludedSkillIds.includes(skill.skillId),
      )
    : [];

/** Leaves out the skills not picked; what was left out and is not listed now stays left out. */
export function selectSkills(
  selection: SyncSelection,
  skills: ReadonlyArray<SyncSkill>,
  picked: ReadonlySet<string>,
): SyncSelection {
  const choosable = new Set(
    skills.filter((skill) => !skill.overLimit).map((skill) => skill.skillId),
  );
  return {
    ...selection,
    skills: picked.size > 0,
    excludedSkillIds: [
      ...selection.excludedSkillIds.filter((id) => !choosable.has(id)),
      ...[...choosable].filter((id) => !picked.has(id)),
    ],
  };
}
