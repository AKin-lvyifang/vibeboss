import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useHandleNewThread } from "../../../hooks/useHandleNewThread";
import { useScratchProject } from "../../../hooks/useScratchProject";
import { toastManager } from "../../ui/toast";

export function useOpenDraft(environmentId: EnvironmentId) {
  const gt = useGT();
  const router = useRouter();
  const { handleNewThread, defaultProjectRef } = useHandleNewThread();
  const { openScratchProject } = useScratchProject();
  const localProject =
    defaultProjectRef?.environmentId === environmentId ? defaultProjectRef : null;
  const openDraft = async (prompt: string, pluginPanel?: string) => {
    const href = router.state.location.href;
    const project = localProject ?? (await openScratchProject(environmentId));
    if (!project || href !== router.state.location.href) return;
    const ref = "projectId" in project ? project : scopeProjectRef(environmentId, project.id);
    const draft = await handleNewThread(ref, { prompt, environmentSelection: "manual" }).catch(
      () => {
        toastManager.add({ type: "error", title: gt`VibeBoss could not open a new thread.` });
      },
    );
    if (pluginPanel && draft && router.state.location.pathname === "/draft/" + draft.draftId) {
      await router.navigate({
        to: "/draft/$draftId",
        params: { draftId: draft.draftId },
        search: (prev) => ({ ...prev, pluginPanel }),
        replace: true,
      });
    }
  };
  return { openDraft, localProject };
}
