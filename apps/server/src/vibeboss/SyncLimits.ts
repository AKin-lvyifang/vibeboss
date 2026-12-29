import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SYNC_SKILL_MAX_BYTES, type SyncIssue } from "@t3tools/contracts/vibebossSync";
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
  const sizes = new Map<string, number>();
  for (const entry of latest.values()) {
    if (entry.digest === null) continue;
    if (entry.item.kind === "pitfall") total++;
    if (entry.item.kind === "skill") {
      const sizeBytes = (sizes.get(entry.scopeId) ?? 0) + entry.sizeBytes;
      sizes.set(entry.scopeId, sizeBytes);
      if (sizeBytes > SYNC_SKILL_MAX_BYTES)
        blocked.set(entry.scopeId, {
          reason: "skill_too_large",
          skillId: entry.item.skillId,
          environmentId: local,
          sizeBytes,
          limitBytes: SYNC_SKILL_MAX_BYTES,
        });
    }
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

export const transferable = (
  statuses: Iterable<import("./SyncModel.ts").Inventory["scopes"][number]>,
) => {
  const blocked = new Set(
    [...statuses].filter((s) => !["ready", "not_created"].includes(s.status)).map((s) => s.scopeId),
  );
  return (entry: Entry) =>
    !blocked.has(entry.scopeId) &&
    (entry.item.kind !== "skill" || !blocked.has("agent:" + entry.item.skillId.split(":")[0]));
};
