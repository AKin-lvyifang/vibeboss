import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SyncState, SyncCatalog, syncPeer } from "@t3tools/contracts/vibebossSync";
import { isPrivateNetworkHost, isTailnetHost } from "@t3tools/shared/hostClassification";

export type Inventory = Extract<
  typeof syncPeer.check.request.Type,
  { action: "exchange" }
>["inventory"];
export type Group = NonNullable<Inventory["group"]>;
export type Entry = Inventory["entries"][number];
export type Version = Entry["version"];
export type Pair = Group["pairs"][number];
export type Link = SyncState["links"][number];
export type Device = SyncState["devices"][number];
export type Session = typeof syncPeer.events.request.Type;
export type Transfer = typeof syncPeer.content.request.Type;
export type Project = SyncCatalog["projects"][number];

// Keep the fixed handshake budget and allow slow content transfers to make
// progress at an estimated 8 KiB/s. Never trust a peer to set an unbounded wait.
export const contentLimit = 16 * 1024 * 1024;
export const contentTimeout = (encodedBytes: number) =>
  30_000 + Math.ceil((Math.min(encodedBytes, contentLimit) * 1000) / 8192);

export function routeFor(url: string): NonNullable<Link["route"]> {
  const host = new URL(url).hostname;
  if (/^vb-[a-z0-9-]+\.(?:vibeboss\.io|tunnel\.test)\.?$/iu.test(host)) return "vibeboss";
  return isPrivateNetworkHost(host) || isTailnetHost(host) || host === "localhost"
    ? "direct"
    : "custom";
}
export function syncAddressBatches(urls: readonly string[]) {
  const direct: string[] = [],
    managed: string[] = [];
  for (const url of urls) (routeFor(url) === "vibeboss" ? managed : direct).push(url);
  return [direct, managed];
}

export const tick = (author: EnvironmentId, modifiedAt: string, previous?: Version): Version => {
  const authorVersion = (previous?.counters[author] ?? 0) + 1;
  return {
    author,
    modifiedAt,
    authorVersion,
    counters: { ...previous?.counters, [author]: authorVersion },
  };
};

function includes(a: Version, b: Version) {
  return Object.entries(b.counters).every(([id, n]) => (a.counters[id as EnvironmentId] ?? 0) >= n);
}

export function compareVersions(local: Version, remote: Version) {
  const after = includes(local, remote);
  const before = includes(remote, local);
  if (after || before)
    return { remote: !after, concurrent: false, version: after ? local : remote };
  const order =
    Date.parse(remote.modifiedAt) - Date.parse(local.modifiedAt) ||
    (remote.author === local.author
      ? remote.authorVersion - local.authorVersion
      : remote.author > local.author
        ? 1
        : -1);
  const counters = { ...local.counters };
  for (const id of Object.keys(remote.counters) as EnvironmentId[])
    counters[id] = Math.max(counters[id] ?? 0, remote.counters[id]!);
  return {
    remote: order > 0,
    concurrent: true,
    version: { ...(order > 0 ? remote : local), counters },
  };
}

export const sameVersion = (a: Version, b: Version) => includes(a, b) && includes(b, a);
export const member = (group: Group, id: EnvironmentId) =>
  group.members.find((m) => m.environmentId === id);
export const scope = (group: Group, id: string) => group.scopes.find((s) => s.scopeId === id);
export const projectFor = (pair: Pair, id: EnvironmentId) =>
  pair.projects.find((p) => p.environmentId === id)?.projectId;
export const itemKey = (entry: Pick<Entry, "item">) => JSON.stringify(entry.item);
export const mergeKey = (group: Group) =>
  JSON.stringify(group.members.map((m) => m.joinId).toSorted());

export function matchingProjects(
  projects: readonly Project[],
  existing: readonly Pair[],
  local: EnvironmentId,
  makeId: (key: string) => string,
) {
  const buckets = new Map<string, Project[]>();
  for (const p of projects) {
    if (!p.repositoryKey || p.repositoryFolder === undefined) continue;
    const key = JSON.stringify([p.repositoryKey, p.repositoryFolder]);
    const bucket = buckets.get(key) ?? [];
    bucket.push(p);
    buckets.set(key, bucket);
  }
  const pairs = [...existing];
  for (const [key, bucket] of buckets) {
    if (bucket.length < 2 || new Set(bucket.map((p) => p.environmentId)).size !== bucket.length)
      continue;
    const matched = pairs.filter((pair) =>
      bucket.some((p) => projectFor(pair, p.environmentId) === p.projectId),
    );
    if (matched.length > 1) continue;
    const previous = matched[0];
    if (
      previous &&
      !previous.projects.every(
        (ref) =>
          !projects.some((p) => p.environmentId === ref.environmentId) ||
          bucket.some(
            (p) => p.environmentId === ref.environmentId && p.projectId === ref.projectId,
          ),
      )
    )
      continue;
    const refs = bucket.map(({ environmentId, projectId }) => ({ environmentId, projectId }));
    if (previous) {
      if (previous.pairId !== makeId(key)) continue;
      const additions = refs.filter((r) => !projectFor(previous, r.environmentId));
      if (additions.length)
        pairs[pairs.indexOf(previous)] = {
          ...previous,
          projects: [...previous.projects, ...additions],
        };
    } else
      pairs.push({
        pairId: makeId(key),
        enabled: true,
        title: (bucket.find((p) => p.environmentId === local) ?? bucket[0]!).title,
        projects: refs,
      });
  }
  return pairs;
}
