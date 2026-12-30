import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  isSyncItemIssue,
  type SyncHistory,
  type SyncIssue,
  type SyncState,
} from "@t3tools/contracts/vibebossSync";
import { scopedProjectKey, scopeProjectRef } from "../environment/scoped.ts";
import type { EnvironmentProject } from "./models.ts";
import {
  derivePhysicalProjectKey,
  isPickableProjectMember,
  selectGroupDefaultProject,
} from "./projectGrouping.ts";
import { inferProjectTitleFromPath } from "./projects.ts";

type Member = EnvironmentProject & {
  readonly physicalProjectKey: string;
  readonly environmentLabel: string | null;
};

export interface MergedProjectFolder {
  readonly project: Member;
  readonly key: string;
  readonly name: string;
  readonly machine: string;
  readonly duplicate: boolean;
  readonly remote: boolean;
  readonly memberProjectRefs: readonly ScopedProjectRef[];
}

export interface PairedMemorySync {
  readonly status: "synced" | "syncing" | "paused";
  readonly pairId: string;
  readonly issue: SyncIssue | null;
}

export function mergedMemorySync(
  state: SyncState | null,
  folders: readonly Pick<MergedProjectFolder, "memberProjectRefs">[],
): PairedMemorySync | { readonly status: "off" } | null {
  if (state === null) return null;
  const off = { status: "off" } as const;
  if (!state.enabled || folders.length < 2) return off;
  const pair = state.pairs.find(
    (candidate) =>
      candidate.enabled &&
      folders.every((folder) =>
        folder.memberProjectRefs.some((ref) =>
          candidate.projects.some(
            (project) =>
              project.environmentId === ref.environmentId && project.projectId === ref.projectId,
          ),
        ),
      ),
  );
  if (!pair) return off;
  const ids = new Set(
    folders.flatMap((folder) => folder.memberProjectRefs.map((ref) => ref.environmentId)),
  );
  const devices = state.devices.filter(
    (device) => ids.has(device.environmentId) && device.included,
  );
  if (devices.length !== ids.size) return off;
  const links = state.links.filter((link) => ids.has(link.from) && ids.has(link.to));
  const participants = [...devices, ...links];
  // Older peers can report an entire machine as paused for a single folder.
  const scopedOnly = (issues: readonly SyncIssue[]) =>
    issues.length > 0 && issues.every(isSyncItemIssue);
  const phases = participants.map((item) =>
    item.phase === "paused" && scopedOnly(item.issues) ? "synced" : item.phase,
  );
  if (phases.includes("disconnected") || phases.includes("off")) return off;
  const pairIssue = [...participants.flatMap((item) => item.issues), ...state.issues].find(
    (issue) =>
      "pairId" in issue &&
      issue.pairId === pair.pairId &&
      ids.has(issue.environmentId) &&
      isSyncItemIssue(issue),
  );
  if (pairIssue) return { status: "paused", pairId: pair.pairId, issue: pairIssue };
  // The group can be paused solely because a third computer outside this row is offline.
  const offline = devices.find((device) => !device.online);
  const groupPaused =
    state.phase === "paused" &&
    !scopedOnly(state.issues) &&
    state.devices.every((device) => !device.included || ids.has(device.environmentId));
  const limit = state.issues.find((issue) => issue.reason === "device_limit");
  if (offline || phases.includes("paused") || groupPaused || limit) {
    const applies = (issue: SyncIssue) =>
      "environmentId" in issue &&
      ids.has(issue.environmentId) &&
      issue.reason !== "member_unconfigured" &&
      issue.reason !== "pitfall_limit" &&
      issue.reason !== "rules_pending" &&
      issue.reason !== "agent_missing" &&
      !("skillId" in issue) &&
      (issue.pairId === undefined || issue.pairId === pair.pairId);
    const issue =
      limit ??
      participants.flatMap((item) => item.issues).find(applies) ??
      state.issues.find(applies) ??
      (offline
        ? { reason: "waiting_online" as const, environmentId: offline.environmentId }
        : null);
    return { status: "paused", pairId: pair.pairId, issue };
  }
  const busy =
    phases.some((phase) => phase !== "synced") ||
    (state.phase !== "synced" && state.phase !== "paused");
  return { status: busy ? "syncing" : "synced", pairId: pair.pairId, issue: null };
}

export function lastProjectSyncAt(entries: SyncHistory["entries"], pairId: string) {
  return (
    entries.find(
      (entry) =>
        entry.item?.kind === "projectMemory" &&
        entry.item.pairId === pairId &&
        entry.action !== "skipped" &&
        entry.issue === undefined,
    )?.at ?? null
  );
}

export function mergedProjectFolders(
  members: readonly Member[],
  refs: readonly ScopedProjectRef[],
  projects: readonly EnvironmentProject[],
  primary: EnvironmentId | null,
): readonly MergedProjectFolder[] | undefined {
  if (members.length < 2 || members[0]?.isScratch) return undefined;
  // Older project IDs can still own threads in the same physical checkout.
  const aliases =
    refs.length === members.length
      ? null
      : new Map(
          projects.map((project) => [
            scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
            derivePhysicalProjectKey(project),
          ]),
        );
  const names = members.map((member) => inferProjectTitleFromPath(member.workspaceRoot));
  return members
    .map((project, index) => ({
      project,
      key: project.physicalProjectKey,
      name: names[index]!,
      machine: project.environmentLabel ?? project.environmentId,
      duplicate: names.indexOf(names[index]!) !== names.lastIndexOf(names[index]!),
      remote: primary !== null && project.environmentId !== primary,
      memberProjectRefs: aliases
        ? refs.filter((ref) => aliases.get(scopedProjectKey(ref)) === project.physicalProjectKey)
        : [scopeProjectRef(project.environmentId, project.id)],
    }))
    .sort((left, right) => Number(left.remote) - Number(right.remote));
}

export function mergedFolderSections<T extends ScopedProjectRef>(
  folders: readonly MergedProjectFolder[],
  all: readonly T[],
  preview: readonly T[],
  collapsed: ReadonlySet<string>,
  current: T | undefined,
  keepEmpty: boolean,
) {
  const visible = new Set(preview);
  const sections = folders.map((folder) => ({
    folder,
    collapsed: collapsed.has(folder.key),
    total: 0,
    threads: [] as T[],
  }));
  const byProject = new Map(
    sections.flatMap((section) =>
      section.folder.memberProjectRefs.map((ref) => [scopedProjectKey(ref), section] as const),
    ),
  );
  for (const thread of all) {
    const section = byProject.get(scopedProjectKey(thread));
    if (!section) continue;
    section.total += 1;
    if (visible.has(thread) && (!section.collapsed || current === thread))
      section.threads.push(thread);
  }
  return keepEmpty ? sections : sections.filter((section) => section.total > 0);
}

export function preferredMergedFolder(
  folders: readonly MergedProjectFolder[] | undefined,
  selected: MergedProjectFolder | undefined,
) {
  if (!folders) return undefined;
  const explicit = selected && folders.find((folder) => folder.key === selected.key);
  if (explicit) return explicit;
  const local = folders.filter(
    (folder) => !folder.remote && isPickableProjectMember(folder.project),
  );
  const target = selectGroupDefaultProject(local.map((folder) => folder.project));
  return local.find((folder) => folder.project === target);
}
