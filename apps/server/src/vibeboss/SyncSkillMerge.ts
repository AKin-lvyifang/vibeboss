import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { compareVersions, itemKey, tick, type Entry, type Version } from "./SyncModel.ts";

function bySkill(entries: readonly Entry[]) {
  const groups = new Map<string, Map<string, Entry>>();
  for (const entry of entries) {
    if (entry.item.kind !== "skill") continue;
    const files = groups.get(entry.scopeId) ?? new Map<string, Entry>();
    files.set(entry.item.path, entry);
    groups.set(entry.scopeId, files);
  }
  return groups;
}

function newer(a: Version, b: Version) {
  return (
    Date.parse(a.modifiedAt) - Date.parse(b.modifiedAt) ||
    (a.author === b.author ? 0 : a.author > b.author ? 1 : -1)
  );
}

function independent(files: Map<string, Entry>, peer: EnvironmentId) {
  const marker = files.get("SKILL.md");
  if (!marker?.digest) return null;
  let latest = marker.version;
  for (const { version } of files.values()) {
    if (version.counters[peer]) return null;
    if (newer(version, latest) > 0) latest = version;
  }
  return latest;
}

// Only the winner mints successors. Once committed, even a single transferred
// file carries the common history needed to resume with ordinary comparisons.
export function mergeSkills(
  local: EnvironmentId,
  peer: EnvironmentId,
  ours: readonly Entry[],
  theirs: readonly Entry[],
) {
  const changes = new Map<string, Entry>();
  const waiting = new Set<string>();
  const remote = bySkill(theirs);
  for (const [scopeId, files] of bySkill(ours)) {
    const other = remote.get(scopeId);
    if (!other) continue;
    const a = independent(files, peer),
      b = independent(other, local);
    if (!a || !b) continue;
    if (![...files].some(([path, e]) => other.has(path) && other.get(path)!.digest !== e.digest))
      continue;
    const order = newer(a, b);
    if (order < 0 || (order === 0 && local < peer)) {
      waiting.add(scopeId);
      continue;
    }
    for (const path of new Set([...files.keys(), ...other.keys()])) {
      const current = files.get(path),
        previous = other.get(path);
      const base =
        current && previous
          ? compareVersions(current.version, previous.version).version
          : (current ?? previous)!.version;
      const entry = current ?? { ...previous!, digest: null, sizeBytes: 0 };
      changes.set(itemKey(entry), {
        ...entry,
        version: {
          ...tick(local, current?.version.modifiedAt ?? a.modifiedAt, base),
          wholeSkill: true,
        },
      });
    }
  }
  return { changes, waiting };
}

// For two existing skills, shrink before growing so a restart never observes
// a transient size beyond both complete versions. New/removed roots still
// need SKILL.md first, in particular when removing a symlink.
export function transferOrder(
  ours: ReadonlyMap<string, Entry>,
  theirs: ReadonlyMap<string, Entry>,
) {
  const shared = new Set<string>();
  for (const [key, a] of ours)
    if (
      a.item.kind === "skill" &&
      a.item.path === "SKILL.md" &&
      a.digest &&
      theirs.get(key)?.digest
    )
      shared.add(a.scopeId);
  const keys = [...new Set([...ours.keys(), ...theirs.keys()])];
  const delta = new Map<string, number>();
  for (const key of keys) {
    const a = ours.get(key),
      b = theirs.get(key);
    const { item, scopeId } = (a ?? b)!;
    if (item.kind !== "skill") continue;
    if (!shared.has(scopeId)) {
      if (item.path === "SKILL.md") delta.set(key, Number.MIN_SAFE_INTEGER);
      continue;
    }
    const change = (a?.sizeBytes ?? 0) - (b?.sizeBytes ?? 0);
    if (change)
      delta.set(key, !a || (b && compareVersions(a.version, b.version).remote) ? -change : change);
  }
  return keys.sort((a, b) => (delta.get(a) ?? 0) - (delta.get(b) ?? 0));
}
