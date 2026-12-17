// VibeBoss: after a memory card writes, undoes or redoes an item, the pages showing where it landed
// read again. Their queries keep a cached answer for a while, so "View" would otherwise open the
// rules, personal memory, pitfall memory or project memory as they were before the write.
import type { EnvironmentId, MemoryProposal, MemoryProposalResult } from "@t3tools/contracts";
import type { Atom, AtomRegistry } from "effect/reactivity";

import { vibeBossEnvironment } from "./state/vibeboss";

type Family = (target: { environmentId: EnvironmentId; input: never }) => Atom.Atom<unknown>;
type Families = Record<
  | "state"
  | "rulesHistory"
  | "rulesWorkflow"
  | "personalMemory"
  | "tasteList"
  | "tasteDetail"
  | "memory"
  | "memoryLog"
  | "readMemory",
  Family
>;

/** The reads each page makes, with the inputs it makes them with. */
function readsFor(
  item: MemoryProposal["items"][number],
): ReadonlyArray<readonly [keyof Families, unknown]> {
  const { destination } = item;
  switch (destination.kind) {
    case "lead_rules":
      return [
        ["state", {}],
        ["rulesHistory", {}],
        ["rulesHistory", { includeChanges: true }],
        ["rulesWorkflow", {}],
      ];
    case "personal":
      return [
        ["state", {}],
        ["personalMemory", {}],
      ];
    case "pitfall": {
      const entryId = item.tasteResult?.entryId;
      return [
        ["tasteList", { includeUnclassified: true }],
        ["tasteList", {}],
        ["tasteList", { includeUnclassified: true, filter: "superseded" }],
        ...(entryId === undefined ? [] : ([["tasteDetail", { id: entryId }]] as const)),
      ];
    }
    case "project_memory": {
      const { projectId } = destination;
      if (projectId === undefined) return [];
      const path = item.viewTarget?.id;
      return [
        ["memory", { projectId }],
        ["memoryLog", { projectId }],
        ...(path === undefined ? [] : ([["readMemory", { projectId, path }]] as const)),
      ];
    }
    case "file":
      // Its preview is read per item revision, so a write already reads it fresh.
      return [];
  }
}

/** Reads again where each item a click changed lands, on the card's own environment. */
export function refreshMemoryDestinations(
  registry: Pick<AtomRegistry.AtomRegistry, "refresh">,
  environmentId: EnvironmentId,
  result: typeof MemoryProposalResult.Type,
  families: Families = vibeBossEnvironment as unknown as Families,
): void {
  const changed = new Set(result.results.filter((row) => row.ok).map((row) => row.itemId));
  for (const item of result.proposal.items) {
    if (!changed.has(item.itemId)) continue;
    for (const [family, input] of readsFor(item)) {
      registry.refresh(families[family]({ environmentId, input: input as never }));
    }
  }
}
