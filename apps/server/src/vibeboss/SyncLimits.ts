import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SyncIssue } from "@t3tools/contracts/vibebossSync";
import { compareVersions, itemKey, type Entry } from "./SyncModel.ts";

// Compare the union, with replacements and tombstones already resolved, before writing.
export function capacity(local: EnvironmentId, ours: readonly Entry[], theirs: readonly Entry[]) {
  const latest = new Map(ours.map((e) => [itemKey(e), e]));
  for (const entry of theirs) {
    const key = itemKey(entry),
      previous = latest.get(key);
    if (!previous || compareVersions(previous.version, entry.version).remote)
      latest.set(key, entry);
  }
  const blocked = new Map<string, SyncIssue>();
  let total = 0;
  for (const entry of latest.values()) {
    if (entry.digest === null) continue;
    if (entry.item.kind === "pitfall") total++;
  }
  if (total > 200)
    blocked.set("pitfallMemory", {
      reason: "pitfall_limit",
      environmentId: local,
      limit: 200,
      overflow: total - 200,
    });
  return blocked;
}
