import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createSyncAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    state: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:sync.state",
      tag: WS_METHODS.vibebossSyncGetState,
      idleTtlMs: 0,
      staleTimeMs: 0,
    }),
    subscribe: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "vibeboss:sync.subscribe",
      tag: WS_METHODS.vibebossSyncSubscribe,
      idleTtlMs: 0,
    }),
    catalog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:sync.catalog",
      tag: WS_METHODS.vibebossSyncCatalog,
      idleTtlMs: 0,
    }),
    history: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:sync.history",
      tag: WS_METHODS.vibebossSyncHistory,
      idleTtlMs: 0,
    }),
    diff: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:sync.diff",
      tag: WS_METHODS.vibebossSyncDiff,
      idleTtlMs: 0,
      staleTimeMs: 0,
    }),
    setEnabled: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:sync.setEnabled",
      tag: WS_METHODS.vibebossSyncSetEnabled,
    }),
    setContent: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:sync.setContent",
      tag: WS_METHODS.vibebossSyncSetContent,
    }),
    setMember: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:sync.setMember",
      tag: WS_METHODS.vibebossSyncSetMember,
    }),
    saveProject: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:sync.saveProject",
      tag: WS_METHODS.vibebossSyncSaveProject,
    }),
    restore: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:sync.restore",
      tag: WS_METHODS.vibebossSyncRestore,
    }),
  };
}
