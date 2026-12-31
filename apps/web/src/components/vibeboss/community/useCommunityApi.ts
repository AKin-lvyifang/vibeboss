import { useAtomValue } from "@effect/atom-react";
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
import { isElectron } from "../../../env";
import { useRemoteOpenResolution } from "../../../remoteOpen";
import { shellEnvironment } from "../../../state/shell";
import { readProject } from "../../../state/entities";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";
import { useMarketAgents } from "./useMarketAgents";
import { useOpenDraft } from "./useOpenDraft";

export function unwrap<A, E>(result: AtomCommandResult<A, E>): A {
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

export function useCommunityApi(environmentId: EnvironmentId) {
  const { openDraft, localProject } = useOpenDraft(environmentId);
  const targets = useMarketAgents(environmentId);
  const { config } = targets;
  const remote = useRemoteOpenResolution(environmentId);
  const openFolder = useAtomCommand(shellEnvironment.openInEditor);
  const canOpenFolder = useAtomValue(shellEnvironment.openInEditor.permissionAtom(environmentId));
  const market = vibeBossEnvironment.market;
  const list = useAtomCommand(market.list, { reportFailure: false });
  const read = useAtomCommand(market.read, { reportFailure: false });
  const install = useAtomCommand(market.install, { reportFailure: false });
  const remove = useAtomCommand(market.remove, { reportFailure: false });
  const undo = useAtomCommand(market.undoRemove, { reportFailure: false });
  const canWrite = useAtomValue(market.install.permissionAtom(environmentId));
  const canRead = useAtomValue(market.list.permissionAtom(environmentId));
  return {
    ...targets,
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
      unwrap(await list({ environmentId, input: { ...input, targetVersion: 2 } }, { signal })),
    read: async (input: MarketReadInput, signal: AbortSignal) =>
      unwrap(await read({ environmentId, input }, { signal })),
    install: async (input: MarketInstallInput) => unwrap(await install({ environmentId, input })),
    remove: async (input: MarketInstallInput) => unwrap(await remove({ environmentId, input })),
    undo: async (input: MarketUndoRemoveInput) => unwrap(await undo({ environmentId, input })),
    refresh(results: readonly MarketAgentResult[]) {
      const cwd = localProject && readProject(localProject)?.workspaceRoot;
      targets.refreshAgents(
        results.filter((r) => r.changed).map((r) => r.kind),
        cwd ?? undefined,
      );
    },
    openDraft,
  };
}
