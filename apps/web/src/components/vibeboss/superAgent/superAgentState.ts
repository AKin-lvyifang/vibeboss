import { useAtomValue } from "@effect/atom-react";
import {
  chooseSuperAgentHost,
  findSuperAgentHost,
  superAgentErrorText,
  type SuperAgentMachine,
  superAgentMachineStatus,
  superAgentTakeover,
} from "@t3tools/client-runtime/vibeboss-super-agent";
import { mergeTaskCards, taskCardNeedsUser } from "@t3tools/client-runtime/vibeboss-task-cards";
import { isUnknownRequestTag } from "@t3tools/client-runtime/state/server";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import {
  SuperAgentError,
  type SuperAgentState,
  superAgentThreadId,
} from "@t3tools/contracts/vibebossSuperAgent";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { vibeBossEnvironment } from "~/rpc/vibeboss";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import {
  type EnvironmentPresentation,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { environmentPresentations } from "~/state/presentation";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

const atoms = vibeBossEnvironment.superAgent;
const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);
const isSuperAgentError = Schema.is(SuperAgentError);

/** Task cards that wait for the user, over every connected computer. */
export const superAgentWaitingCountAtom = Atom.make((get) => {
  const machines = [...get(environmentCatalog.catalogValueAtom).entries]
    .filter(([, entry]) => entry.enabled)
    .map(([environmentId]) => ({
      environmentId,
      online: true,
      feed: AsyncResult.getOrElse(
        get(vibeBossEnvironment.taskCards.feed({ environmentId, input: null })),
        () => null,
      ),
    }));
  return mergeTaskCards(machines).filter(({ card }) => taskCardNeedsUser(card)).length;
}).pipe(Atom.withLabel("web-super-agent-waiting-count"));

export const useSuperAgentWaitingCount = () => useAtomValue(superAgentWaitingCountAtom);

const statesAtom = environmentAtomList("web-super-agent-states", (environmentId) =>
  atoms.state({ environmentId, input: {} }),
);

/** The Super Agent answered and the user has not opened its conversation since. */
export const superAgentUnreadAtom = Atom.make((get) => {
  const ids = [...get(environmentCatalog.catalogValueAtom).entries]
    .filter(([, entry]) => entry.enabled)
    .map(([environmentId]) => environmentId);
  const unread = ids.filter((environmentId) => {
    const ref = { environmentId, threadId: superAgentThreadId };
    const thread = get(environmentThreadShells.quietThreadShellAtom(ref));
    return thread !== null && hasUnseenCompletion(thread);
  });
  if (unread.length === 0) return false;
  // A computer that used to run it keeps its old conversation, which no longer counts.
  const host = chooseSuperAgentHost(
    get(statesAtom(environmentIdsKey(ids))).map((result) => ({
      state: AsyncResult.getOrElse(result, () => null),
    })),
  );
  return host !== null && unread.includes(host.environmentId);
}).pipe(Atom.withLabel("web-super-agent-unread"));

export interface SuperAgentComputer extends SuperAgentMachine {
  readonly kind: EnvironmentMachineKind;
  /** Its VibeBoss is from before the Super Agent. */
  readonly outdated: boolean;
}

const computerOf = (
  environment: EnvironmentPresentation,
  result: AsyncResult.AsyncResult<SuperAgentState, unknown> | undefined,
): SuperAgentComputer => ({
  environmentId: environment.environmentId,
  label: environment.label,
  kind: resolveEnvironmentMachineKind(environment.serverConfig),
  status: superAgentMachineStatus(environment.connection.phase),
  state: result === undefined ? null : AsyncResult.getOrElse(result, () => null),
  outdated: result?._tag === "Failure" && isUnknownRequestTag(result.cause),
});

/** Every computer this client knows, who is host, and which one holds the settings. */
export function useSuperAgentComputers() {
  const { environments } = useEnvironments();
  const here = usePrimaryEnvironmentId();
  const known = environments.filter(({ entry }) => entry.enabled);
  const results = useAtomValue(
    statesAtom(environmentIdsKey(known.map(({ environmentId }) => environmentId))),
  );
  const computers = known.map((environment, index) => computerOf(environment, results[index]));
  const host = chooseSuperAgentHost(computers);
  const online = computers.filter((computer) => computer.status === "online");
  const hostComputer = computers.find((computer) => computer.environmentId === host?.environmentId);
  return {
    computers,
    here,
    host,
    hostComputer,
    // Before the first use any computer may hold them; afterwards only the host does.
    settingsComputer:
      host !== null
        ? hostComputer
        : (online.find((computer) => computer.environmentId === here) ?? online[0]),
    takeover: superAgentTakeover(computers, here),
  };
}

/** A failed command in the user's words. Undefined when it was only cut short. */
export function useSuperAgentFailure() {
  const gt = useGT();
  const m = useMessages();
  return (result: AtomCommandResult<unknown, unknown>): string | undefined => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return undefined;
    if (isUnknownRequestTag(result.cause)) return superAgentErrorText("unavailable", m);
    const failure = squashAtomCommandFailure(result);
    if (isAuthorizationError(failure)) {
      return gt`This connection may not change settings on that computer.`;
    }
    return superAgentErrorText(isSuperAgentError(failure) ? failure.code : "failed", m);
  };
}

/** Makes a computer the host. `takeover` is for a host that did not answer. */
export function useClaimSuperAgentHost() {
  const gt = useGT();
  const failureText = useSuperAgentFailure();
  const claim = useAtomCommand(atoms.claimHost, { reportFailure: false });
  const [claiming, setClaiming] = useState<EnvironmentId | null>(null);
  const run = async (
    to: Pick<SuperAgentMachine, "environmentId" | "label">,
    input: { readonly expectedEpoch: number; readonly takeover: boolean },
  ) => {
    setClaiming(to.environmentId);
    const result = await claim({ environmentId: to.environmentId, input });
    setClaiming(null);
    if (result._tag === "Success") {
      // A takeover is told by a line in the conversation instead.
      if (!input.takeover) {
        toastManager.add({
          type: "success",
          title: gt`The Super Agent now runs on ${{ computer: to.label }}`,
          timeout: 5000,
        });
      }
      return true;
    }
    const description = failureText(result);
    if (description !== undefined) {
      toastManager.add({
        type: "error",
        title: gt`The Super Agent did not move`,
        description,
      });
    }
    return false;
  };
  return { claiming, claim: run };
}

const connected = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected";

/** Tries an offline host twice, for at most 25 seconds. */
export function useFindSuperAgentHost() {
  const retry = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  return (environmentId: EnvironmentId, signal: AbortSignal) =>
    findSuperAgentHost({
      signal,
      retry: () => void retry(environmentId),
      isOnline: () => connected(environmentId),
      subscribe: (listener) =>
        appAtomRegistry.subscribe(
          environmentPresentations.connectionPhaseAtom(environmentId),
          listener,
        ),
    });
}
