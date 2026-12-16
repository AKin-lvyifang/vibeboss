import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  resolveProjectProviderInstanceEnabled,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { resolveAppModelSelectionForInstance } from "../../modelSelection";
import { readProjects, readThreadShells } from "../../state/entities";
import { sortScopedProjectsForSidebar } from "../Sidebar.logic";
import { toastManager } from "../ui/toast";

/**
 * Opens a new draft on this agent: in the computer's most recent project that allows it, else in
 * a scratch workspace. The draft gets the agent's default model as an explicit pick, so neither the last
 * project's default nor the sticky model replaces it.
 */
export function useVibeBossStartChat(environmentId: EnvironmentId) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const handleNewThread = useNewThreadHandler();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();

  return async (provider: ServerProvider, providers: ReadonlyArray<ServerProvider>) => {
    const projects = readProjects().filter(
      (project) =>
        project.environmentId === environmentId &&
        project.archivedAt == null &&
        resolveProjectProviderInstanceEnabled(settings, project.id, provider.instanceId),
    );
    const recent = sortScopedProjectsForSidebar(projects, readThreadShells(), "updated_at")[0];
    const project =
      recent ??
      (scratchWorkspaceRootFor(environmentId) === null
        ? null
        : await openScratchProject(environmentId));
    if (!project) {
      if (scratchWorkspaceRootFor(environmentId) === null) {
        toastManager.add({
          type: "error",
          title: gt`Add a project to start your first thread.`,
        });
      }
      return false;
    }
    const opened = await handleNewThread(scopeProjectRef(project.environmentId, project.id), {
      replace: true,
    }).catch(() => null);
    if (opened === null) {
      toastManager.add({ type: "error", title: gt`VibeBoss could not open a new thread.` });
      return false;
    }
    const model = resolveAppModelSelectionForInstance(
      provider.instanceId,
      settings,
      providers,
      null,
    );
    if (model !== null) {
      useComposerDraftStore
        .getState()
        .setModelSelection(opened.draftId, createModelSelection(provider.instanceId, model), {
          explicit: true,
          replaceOptions: true,
        });
    }
    return true;
  };
}
