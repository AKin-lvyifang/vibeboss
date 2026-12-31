import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  MarketAgentResult,
  MarketInstallInput,
  MarketListInput,
  MarketReadInput,
  MarketUndoRemoveInput,
} from "@t3tools/contracts/vibebossMarket";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { isElectron } from "../../../env";
import { useRemoteOpenResolution } from "../../../remoteOpen";
import { shellEnvironment } from "../../../state/shell";
import { useHandleNewThread } from "../../../hooks/useHandleNewThread";
import { useScratchProject } from "../../../hooks/useScratchProject";
import { readProject } from "../../../state/entities";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";
import { toastManager } from "../../ui/toast";
import { pageAgents } from "../CapabilitiesPage.logic";
import type { Agent } from "./community";

export function unwrap<A, E>(result: AtomCommandResult<A, E>): A {
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

export function useCommunityApi(environmentId: EnvironmentId) {
  const gt = useGT();
  const router = useRouter();
  const { handleNewThread, defaultProjectRef } = useHandleNewThread();
  const { openScratchProject } = useScratchProject();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const agents = config
    ? pageAgents(config.providers, config.settings.providerInstances).filter(
        (entry): entry is Agent => entry.kind !== null,
      )
    : [];
  const remote = useRemoteOpenResolution(environmentId);
  const openFolder = useAtomCommand(shellEnvironment.openInEditor);
  const canOpenFolder = useAtomValue(shellEnvironment.openInEditor.permissionAtom(environmentId));
  const market = vibeBossEnvironment.market;
  const list = useAtomCommand(market.list, { reportFailure: false });
  const read = useAtomCommand(market.read, { reportFailure: false });
  const install = useAtomCommand(market.install, { reportFailure: false });
  const remove = useAtomCommand(market.remove, { reportFailure: false });
  const undo = useAtomCommand(market.undoRemove, { reportFailure: false });
  const refreshCapabilities = useAtomRefresh(
    vibeBossEnvironment.capabilities({ environmentId, input: {} }),
  );
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const canWrite = useAtomValue(market.install.permissionAtom(environmentId));
  const canRead = useAtomValue(market.list.permissionAtom(environmentId));
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const localProject =
    defaultProjectRef?.environmentId === environmentId ? defaultProjectRef : null;
  return {
    agents,
    openBackup:
      isElectron &&
      remote.isResolved &&
      remote.state.mode === "local-exec" &&
      canOpenFolder &&
      config?.availableEditors.includes("file-manager")
        ? (cwd: string) =>
            void openFolder({
              environmentId,
              input: { cwd, editor: "file-manager", reveal: false },
            })
        : undefined,
    plugins: config?.environment.capabilities.vibebossPlugins === 1,
    guides: config?.environment.capabilities.vibebossBuiltinSkills ?? [],
    canWrite,
    canRead,
    supported: config ? config.environment.capabilities.vibebossSkillMarket === true : null,
    list: async (input: MarketListInput, signal?: AbortSignal) =>
      unwrap(await list({ environmentId, input }, { signal })),
    read: async (input: MarketReadInput, signal: AbortSignal) =>
      unwrap(await read({ environmentId, input }, { signal })),
    install: async (input: MarketInstallInput) => unwrap(await install({ environmentId, input })),
    remove: async (input: MarketInstallInput) => unwrap(await remove({ environmentId, input })),
    undo: async (input: MarketUndoRemoveInput) => unwrap(await undo({ environmentId, input })),
    refresh(results: readonly MarketAgentResult[]) {
      if (results.some((result) => result.changed)) refreshCapabilities();
      if (!canRefresh) return;
      const cwd = localProject && readProject(localProject)?.workspaceRoot;
      for (const agent of agents) {
        if (!results.some((r) => r.kind === agent.kind && r.changed)) continue;
        for (const provider of config?.providers ?? []) {
          if (!agent.instanceIds.includes(provider.instanceId)) continue;
          void refresh({
            environmentId,
            input: { instanceId: provider.instanceId, ...(cwd ? { cwd } : {}), fresh: true },
          });
        }
      }
    },
    async openDraft(prompt: string, pluginPanel?: string) {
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
    },
  };
}
