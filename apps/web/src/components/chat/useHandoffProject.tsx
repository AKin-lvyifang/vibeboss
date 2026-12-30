import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadHandoffProjectChoice } from "@t3tools/contracts/rpc";
import { projectsWithRepository } from "@t3tools/shared/repositoryProjects";
import { useGT } from "gt-react";
import { useState } from "react";

import { useAddProjectTargets } from "~/hooks/useAddProjectTargets";
import { useLogicalProjectEnvironments } from "~/hooks/useLogicalProjectEnvironments";
import { useProject, useProjects, useThreadWorkspace } from "~/state/entities";
import { openAddProjectToMachine } from "../AddProjectToMachineDialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function useHandoffProject(
  threadRef: ScopedThreadRef,
  targetId: EnvironmentId | undefined,
  needsProject: boolean,
  disabled: boolean,
  projectChoices?: ReadonlyArray<ThreadHandoffProjectChoice>,
  contents?: {
    /** The repository that moves. Only `projectChoices` hold it, so nothing else is offered. */
    readonly repositoryPath: string | undefined;
    readonly suggestedProjectId?: ProjectId | undefined;
  },
) {
  const gt = useGT();
  const workspace = useThreadWorkspace(threadRef);
  const source = useProject(
    workspace ? { environmentId: threadRef.environmentId, projectId: workspace.projectId } : null,
  );
  const projects = useProjects();
  const cloneTargets = useAddProjectTargets(source, useLogicalProjectEnvironments(source, false));
  const [picked, setPicked] = useState<{
    environmentId: EnvironmentId;
    repositoryPath: string | undefined;
    projectId: ProjectId;
  }>();
  const repositoryPath = contents?.repositoryPath;
  if (
    contents &&
    picked &&
    (picked.environmentId !== targetId || picked.repositoryPath !== repositoryPath)
  ) {
    setPicked(undefined);
  }
  const exact = repositoryPath !== undefined;
  const synced =
    needsProject && !exact ? projects.filter((project) => project.environmentId === targetId) : [];
  const candidates =
    needsProject && projectChoices
      ? [
          ...projectChoices,
          ...synced.filter((project) => !projectChoices.some(({ id }) => id === project.id)),
        ]
      : synced;
  const identity = source?.repositoryIdentity;
  const matches = identity && !projectChoices ? projectsWithRepository(synced, identity) : [];
  const sameName =
    contents && !exact ? candidates.filter((candidate) => candidate.title === source?.title) : [];
  const project =
    candidates.find(
      (candidate) =>
        picked?.environmentId === targetId &&
        picked?.repositoryPath === repositoryPath &&
        picked?.projectId === candidate.id,
    ) ??
    candidates.find((candidate) => candidate.id === contents?.suggestedProjectId) ??
    (matches.length === 1 ? matches[0] : undefined) ??
    (exact && candidates.length === 1 ? candidates[0] : undefined) ??
    (sameName.length === 1 ? sameName[0] : undefined);

  const clone =
    needsProject &&
    !exact &&
    project === undefined &&
    source !== null &&
    cloneTargets.some((target) => target.environmentId === targetId) &&
    targetId !== undefined
      ? (onReady: (projectId: ProjectId) => void) =>
          openAddProjectToMachine({
            projectRef: { projectId: source.id, environmentId: source.environmentId },
            targetEnvironmentId: targetId,
            onReady: (target) => onReady(target.projectId),
          })
      : undefined;

  return {
    projectId: project?.id,
    clone,
    picker:
      needsProject && candidates.length > 0 ? (
        <Select
          value={project?.id ?? null}
          disabled={disabled}
          onValueChange={(projectId) => {
            if (projectId && targetId)
              setPicked({ environmentId: targetId, repositoryPath, projectId });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Choose a project`}>
            <SelectValue>{project?.title ?? gt`Choose a project`}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {candidates.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.title} · {candidate.workspaceRoot}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null,
  };
}
