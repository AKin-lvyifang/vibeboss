import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export function createCommunityAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    highlights: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:community.highlights",
      tag: WS_METHODS.vibebossCommunityHighlights,
    }),
    stats: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:community.stats",
      tag: WS_METHODS.vibebossCommunityStats,
    }),
    reviews: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:community.reviews",
      tag: WS_METHODS.vibebossCommunityReviews,
    }),
    policy: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:community.policy",
      tag: WS_METHODS.vibebossCommunityPolicy,
    }),
  };
}
