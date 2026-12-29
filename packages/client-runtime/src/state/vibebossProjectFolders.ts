import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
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
