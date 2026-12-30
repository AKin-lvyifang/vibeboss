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
    const marker = files.get("SKILL.md"),
      removed = other.get("SKILL.md");
    if (marker?.digest && removed?.digest === null && !incoming(marker, removed)) {
      for (const [path, file] of files) {
        const deletion = other.get(path);
        if (!file.digest || deletion?.digest !== null) continue;
        const order = compareVersions(file.version, deletion.version);
        if (order.remote || order.concurrent)
          changes.set(itemKey(file), {
            ...file,
            version: tick(local, file.version.modifiedAt, order.version),
          });
      }
      continue;
    }
    const a = independent(files, peer),
      b = independent(other, local);
    if (!a || !b) continue;
    if (![...files].some(([path, e]) => other.has(path) && other.get(path)!.digest !== e.digest))
      continue;
    const order = newer(a, b);
    // When the newest file is the same forwarded version, prefer its source
    // over a receiver that may have only part of the skill.
    const preferPeer = b.author === peer || (a.author !== local && local < peer);
    if (order < 0 || (order === 0 && preferPeer)) {
      waiting.add(scopeId);
      continue;
    }
    for (const path of new Set([...files.keys(), ...other.keys()])) {
      const current = files.get(path),
        previous = other.get(path);
      // Keep the other copy's ignore rules in the union. Dropping them
      // would publish previously local files on the next scan.
      if (path === ".gitignore" && !current && previous?.digest) continue;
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

function incoming(a: Entry | undefined, b: Entry | undefined) {
  return !a || (!!b && compareVersions(a.version, b.version).remote);
}

// For two existing skills, remove obsolete files before replacing the last
// conflicting file. Otherwise a fresh merge can union them back in. Then
// apply ignore rules before shrinking and growing. Send a marker deletion
// first to unlink a symlink safely, but free old spellings before creating it.
export function transferOrder(
  ours: ReadonlyMap<string, Entry>,
  theirs: ReadonlyMap<string, Entry>,
) {
  const ordered: string[] = [];
  const projects = new Map<string, { removals: string[]; files: string[] }>();
  const skills = new Map<string, string[]>();
  for (const key of new Set([...ours.keys(), ...theirs.keys()])) {
    const a = ours.get(key),
      b = theirs.get(key);
    const item = (a ?? b)!.item;
    if (item.kind === "projectMemory") {
      // A case-only rename must free the old name before creating the new one.
      const group = projects.get(item.pairId) ?? { removals: [], files: [] };
      const next = incoming(a, b) ? b : a;
      if (next?.digest === null) group.removals.push(key);
      else group.files.push(key);
      projects.set(item.pairId, group);
      continue;
    }
    if (item.kind !== "skill") {
      ordered.push(key);
      continue;
    }
    const group = skills.get(item.skillId) ?? [];
    group.push(key);
    skills.set(item.skillId, group);
  }

  for (const group of projects.values()) ordered.push(...group.removals, ...group.files);
  for (const skillId of [...skills.keys()].sort()) {
    const keys = skills.get(skillId)!;
    const marker = itemKey({ item: { kind: "skill", skillId, path: "SKILL.md" } });
    const existing = ours.get(marker)?.digest && theirs.get(marker)?.digest;
    const ignore = itemKey({ item: { kind: "skill", skillId, path: ".gitignore" } });
    const delta = new Map<string, number>();
    const removals = new Set<string>();
    for (const key of keys) {
      const a = ours.get(key),
        b = theirs.get(key);
      const change = (a?.sizeBytes ?? 0) - (b?.sizeBytes ?? 0);
      const fromPeer = incoming(a, b);
      const next = fromPeer ? b : a;
      if (next?.digest === null) removals.add(key);
      delta.set(key, fromPeer ? -change : change);
    }
    const rank = (key: string) => {
      if (removals.has(key)) return key === marker ? 0 : 1;
      return key === (existing ? ignore : marker) ? 2 : 3;
    };
    keys.sort((a, b) => rank(a) - rank(b) || (existing ? delta.get(a)! - delta.get(b)! : 0));
    ordered.push(...keys);
  }
  return ordered;
}
