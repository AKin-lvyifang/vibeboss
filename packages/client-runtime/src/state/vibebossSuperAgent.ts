import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createSuperAgentAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    /** Every machine reports its own view. `chooseSuperAgentHost` settles who is host. */
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "vibeboss:superAgent.subscribe",
      tag: WS_METHODS.vibebossSuperAgentSubscribe,
    }),
    open: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:superAgent.open",
      tag: WS_METHODS.vibebossSuperAgentOpen,
    }),
    setup: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:superAgent.setup",
      tag: WS_METHODS.vibebossSuperAgentSetup,
    }),
    configure: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:superAgent.configure",
      tag: WS_METHODS.vibebossSuperAgentConfigure,
    }),
    claimHost: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:superAgent.claimHost",
      tag: WS_METHODS.vibebossSuperAgentClaimHost,
    }),
    releaseHost: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:superAgent.releaseHost",
      tag: WS_METHODS.vibebossSuperAgentReleaseHost,
    }),
    profile: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:superAgent.profile",
      tag: WS_METHODS.vibebossSuperAgentProfile,
      staleTimeMs: 0,
    }),
    /** Threads from before the Super Agent. They only change when one is renamed or deleted. */
    earlierThreads: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:superAgent.earlierThreads",
      tag: WS_METHODS.vibebossSuperAgentEarlierThreads,
      staleTimeMs: 5 * 60_000,
    }),
    taskSettings: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:taskCards.settings",
      tag: WS_METHODS.vibebossTaskCardsSettings,
      staleTimeMs: 0,
    }),
    saveTaskSettings: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.saveSettings",
      tag: WS_METHODS.vibebossTaskCardsSaveSettings,
    }),
  };
}
