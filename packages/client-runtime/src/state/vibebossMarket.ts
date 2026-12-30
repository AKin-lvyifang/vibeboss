import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export function createMarketAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    list: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:market.list",
      tag: WS_METHODS.vibebossMarketList,
    }),
    read: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:market.read",
      tag: WS_METHODS.vibebossMarketRead,
    }),
    install: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:market.install",
      tag: WS_METHODS.vibebossMarketInstall,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:market.remove",
      tag: WS_METHODS.vibebossMarketRemove,
    }),
    undoRemove: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:market.undoRemove",
      tag: WS_METHODS.vibebossMarketUndoRemove,
    }),
  };
}
