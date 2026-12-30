import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createPluginAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    list: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.list",
      tag: WS_METHODS.vibebossPluginsList,
    }),
    subscribe: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "vibeboss:plugins.subscribe",
      tag: WS_METHODS.vibebossPluginsSubscribe,
      idleTtlMs: 0,
    }),
    prepare: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.prepare",
      tag: WS_METHODS.vibebossPluginsPrepare,
    }),
    install: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.install",
      tag: WS_METHODS.vibebossPluginsInstall,
    }),
    setEnabled: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.setEnabled",
      tag: WS_METHODS.vibebossPluginsSetEnabled,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.remove",
      tag: WS_METHODS.vibebossPluginsRemove,
    }),
    undoRemove: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.undoRemove",
      tag: WS_METHODS.vibebossPluginsUndoRemove,
    }),
    open: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.open",
      tag: WS_METHODS.vibebossPluginsOpen,
    }),
    invoke: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.invoke",
      tag: WS_METHODS.vibebossPluginsInvoke,
    }),
    close: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.close",
      tag: WS_METHODS.vibebossPluginsClose,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:plugins.stop",
      tag: WS_METHODS.vibebossPluginsStop,
    }),
  };
}
