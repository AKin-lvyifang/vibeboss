import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  SYNC_DEVICE_LIMIT,
  SYNC_METHODS,
  isSyncItemIssue,
  SyncDeviceLimitError,
  SyncError,
  type SyncState,
  type SyncCatalog,
  type SyncIssue,
  type syncRpcs,
} from "@t3tools/contracts/vibebossSync";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { hashOf } from "./ProjectMemory.ts";
import { makeFiles, problem, failure, type ProjectSource } from "./SyncFiles.ts";
import type { ServerProvider } from "@t3tools/contracts/server";
import { makeSkills, skillScopes, skillCatalog, skillScope } from "./SyncSkills.ts";
import { lineView, lineProblem } from "./SyncLine.ts";
import { makeIdentity } from "./SyncIdentity.ts";
import type { VibeBossLineStatus } from "@t3tools/contracts/vibebossMobileAccess";
import { mergeSkills } from "./SyncSkillMerge.ts";
import { capacity, transferable } from "./SyncLimits.ts";
import { makeSettings, settingsScopes } from "./SyncSettings.ts";
import { makeItems } from "./SyncItems.ts";
import {
  compareVersions,
  matchingProjects,
  member,
  scope,
  projectFor,
  mergeKey,
  tick,
  itemKey,
  sameVersion,
  type Entry,
  type Device,
  type Group,
  type Inventory,
  type Link,
  type Session,
  type Transfer,
  type Project,
} from "./SyncModel.ts";
import { id, json, makeStore, now, type Persisted } from "./SyncStore.ts";

type Input<N extends number> = (typeof syncRpcs)[N]["payloadSchema"]["Type"];
const defaultSelection: SyncState["selection"] = {
  personalMemory: true,
  pitfallMemory: true,
  leadRules: true,
  globalRules: true,
  members: true,
  skills: true,
  excludedSkillIds: [],
};
const hash = (value: unknown) => hashOf(json(value));
const isLimit = Schema.is(SyncDeviceLimitError);
const wireError = (e: unknown) => (isLimit(e) ? e : problem(e));
type Local = { environmentId: EnvironmentId; label: string };
type Connection = { route: Link["route"]; online: boolean; issues?: readonly SyncIssue[] };
const validGroup = (group: Group) => {
  const unique = (values: readonly string[]) => values.length === new Set(values).size;
  return (
    unique(group.members.map((m) => m.environmentId)) &&
    unique(group.pairs.map((p) => p.pairId)) &&
    unique(group.scopes.map((s) => s.scopeId)) &&
    unique(
      group.pairs.flatMap((p) => p.projects.map((r) => json([r.environmentId, r.projectId]))),
    ) &&
    group.pairs.every(
      (p) => p.projects.length >= 2 && unique(p.projects.map((r) => r.environmentId)),
    )
  );
};
export const makeEngine = Effect.fn("Sync.engine")(function* (
  self: Local,
  projects: ProjectSource,
  providers: Effect.Effect<readonly ServerProvider[]> = Effect.succeed([]),
  desktop?: {
    status: Effect.Effect<VibeBossLineStatus | undefined>;
    publicOrigin: () => string | null;
  },
) {
  const local = self.environmentId;
  const store = yield* makeStore;
  const identity = yield* makeIdentity(local);
  let currentLine: Device["line"];
  const remoteLines = new Map<EnvironmentId, Device["line"]>();
  let origin: string | null = null;
  const publicOrigin = () =>
    currentLine?.phase === "online" && currentLine.enabled
      ? (desktop?.publicOrigin() ?? null)
      : null;
  const files = yield* makeFiles(local, projects);
  const lock = (yield* Semaphore.make(1)).withPermits(1);
  let data = store.initial;
  let historyVersion = id();
  const names = new Map(data.known.map((p) => [p.environmentId, p.label]));
  names.set(local, self.label);
  const catalogs = new Map<EnvironmentId, readonly Project[]>();
  const incoming = new Map<EnvironmentId, Connection>(),
    outgoing = new Map<EnvironmentId, Connection>();
  const observed = new Map<EnvironmentId, readonly Link[]>();
  const signals = yield* SubscriptionRef.make(id());
  const viewers = yield* SubscriptionRef.make(0);
  const watches = yield* SubscriptionRef.make<readonly [string, boolean][]>([]);
  let changed = true;
  const dirty = () => {
    changed = true;
  };
  const save = Effect.fn("Sync.persist")(function* (update: Partial<Persisted>) {
    const next = { ...data, ...update };
    yield* store.save(next).pipe(Effect.mapError(() => failure("write_failed")));
    data = next;
    dirty();
  });
  const mergeId = () =>
    data.merge && data.merge.mergeId !== data.lastMerge?.mergeId ? data.merge.mergeId : undefined;
  const sharing = (peer: EnvironmentId) =>
    !!data.group?.enabled && !!member(data.group, local) && !!member(data.group, peer);
  const active = () =>
    !!data.group?.enabled &&
    !!member(data.group, local) &&
    data.group.members.every((m) => data.merge?.ready?.includes(m.environmentId));
  // Translate local timestamps only when minting a version. A forwarded version is immutable.
  const corrected = (time: string) =>
    data.clockOffset
      ? DateTime.formatIso(DateTime.makeUnsafe(Date.parse(time) + data.clockOffset))
      : time;
  const settings = yield* makeSettings(local, providers);
  const skills = yield* makeSkills(local, providers, store.items);
  const limits = new Map<EnvironmentId, Map<string, SyncIssue>>();
  const items = makeItems(local, store, files, skills, settings, {
    group: () => data.group,
    active,
    corrected,
    localTime: (time) => Date.parse(time) - (data.clockOffset ?? 0),
    changed: dirty,
    source: (env) => names.get(env) ?? env,
    log: Effect.fnUntraced(function* (record, previous, apply) {
      // Preserve the recovery record before replacing anything. A rejected
      // write did not replace the target and must not appear in history.
      const r = yield* store
        .log({ ...record, ...(mergeId() ? { mergeId: mergeId()! } : {}) }, previous)
        .pipe(Effect.mapError(() => failure("backup_failed")));
      const modified = apply
        ? yield* apply.pipe(
            Effect.tapError((e) =>
              e.reason === "version_conflict"
                ? store.discardLog(r.recordId).pipe(Effect.mapError(() => failure("backup_failed")))
                : Effect.void,
            ),
          )
        : null;
      historyVersion = r.recordId;
      dirty();
      return modified;
    }),
    seen: (project) => data.seen.includes(project),
    markSeen: (project) =>
      data.seen.includes(project) ? Effect.void : save({ seen: [...data.seen, project] }),
  });
  const connection = (peer: EnvironmentId) =>
    outgoing.get(peer)?.online ? outgoing.get(peer) : (incoming.get(peer) ?? outgoing.get(peer));
  const catalog = (): SyncCatalog => {
    const projects = [...catalogs.values()].flat();
    const list = skillCatalog(
      skills.catalogs,
      [...limits.values()].flatMap((m) => [...m.values()]),
    );
    return { projects, skills: list, version: hash([projects, list]) };
  };
  const membership = () =>
    data.group?.members.map((m) => m.environmentId) ??
    [...names.keys()].filter((e) => {
      const conn = connection(e);
      return (
        e === local || conn?.online || conn?.issues?.some((i) => i.reason === "waiting_online")
      );
    });
  const pairs = (group = data.group) =>
    matchingProjects(
      catalog().projects.filter((p) => !group || member(group, p.environmentId)),
      group?.pairs ?? [],
      local,
      hashOf,
    );
  // A device may be reachable through another group member without a reverse link.
  const onlineViaGroup = (id: EnvironmentId) =>
    [...observed].some(
      ([peer, links]) =>
        data.group &&
        member(data.group, peer) &&
        connection(peer)?.online &&
        links.some(
          (l) =>
            l.from === peer &&
            l.to === id &&
            l.route !== null &&
            l.phase !== "disconnected" &&
            !l.issues.some((i) => i.reason === "waiting_online"),
        ),
    );
  const blocksSync = (issue: SyncIssue) =>
    !isSyncItemIssue(issue) &&
    issue.reason !== "member_unconfigured" &&
    issue.reason !== "skill_too_large" &&
    issue.reason !== "pitfall_limit";
  const backupBlocked = () =>
    [...items.issues.values(), ...skills.issues.values()].some(blocksSync);
  // A transfer can fail on just one link even though both scans succeeded.
  const transferIssues = new Map<EnvironmentId, SyncIssue[]>();
  const state = (forPeer?: EnvironmentId): SyncState => {
    const group = data.group;
    const ids = membership();
    const enabled = group?.enabled ?? false;
    const phase: SyncState["phase"] = !enabled
      ? "off"
      : !ids.includes(local)
        ? "disconnected"
        : ids.length < 2
          ? "paused"
          : mergeId()
            ? data.lastMerge
              ? "rejoining"
              : "initial_merge"
            : "synced";
    const devices: Device[] = [];
    const links: Link[] = [];
    const issues: SyncIssue[] = [];
    const reachable = ids.some((e) => e !== local && (connection(e)?.online || onlineViaGroup(e)));
    const problemHere = reachable ? undefined : lineProblem(currentLine);
    const identifiers = new Set([...names.keys(), ...ids]);
    for (const env of identifiers) {
      const conn = connection(env);
      const included = ids.includes(env);
      const online = env === local || !!conn?.online || (!conn && included && onlineViaGroup(env));
      const reasons: SyncIssue[] =
        env === local
          ? [
              ...(problemHere ? [{ reason: problemHere, environmentId: local }] : []),
              ...items.issues.values(),
              ...skills.issues.values(),
              ...(forPeer
                ? (transferIssues.get(forPeer) ?? [])
                : [...transferIssues.values()].flat()),
              ...settings.issues.values(),
              ...[...limits.values()].flatMap((m) => [...m.values()]),
            ]
          : conn?.issues?.length
            ? [...conn.issues]
            : !online && included
              ? [{ reason: "waiting_online", environmentId: env }]
              : [];
      // These notices only concern an individual item. Other content is still in sync.
      const blocked = reasons.some(blocksSync);
      const status = !included ? "disconnected" : blocked ? "paused" : phase;
      const line = env === local ? currentLine : remoteLines.get(env);
      devices.push({
        ...(line ? { line } : {}),
        environmentId: env,
        label: names.get(env) ?? env,
        included,
        online,
        phase: status,
        issues: reasons,
      });
      issues.push(...reasons);
      if (env !== local && conn) {
        const ingress =
          conn === outgoing.get(env)
            ? observed.get(env)?.find((l) => l.from === env && l.to === local)?.route
            : null;
        links.push({
          from: local,
          to: env,
          phase: status,
          issues: reasons,
          route: ingress === "vibeboss" || ingress === "custom" ? ingress : conn.route,
        });
      }
    }
    const managed =
      links.some((l) => l.route === "vibeboss" && ids.includes(l.to) && ids.includes(l.from)) ||
      [...observed.values()].some((list) =>
        list.some((l) => l.route === "vibeboss" && ids.includes(l.from) && ids.includes(l.to)),
      );
    const overLimit = managed && ids.length > SYNC_DEVICE_LIMIT;
    if (overLimit) {
      const issue: SyncIssue = {
        reason: "device_limit" as const,
        count: ids.length,
        limit: SYNC_DEVICE_LIMIT,
      };
      if (!issues.some((i) => i.reason === "device_limit")) issues.push(issue);
      links.forEach((l, i) => {
        if (l.route === "vibeboss") links[i] = { ...l, phase: "paused", issues: [issue] };
      });
    }
    const currentPairs = pairs();
    return {
      version: hash([group?.version ?? null, ids, currentPairs]),
      environmentId: local,
      historyVersion,
      catalogVersion: catalog().version,
      phase:
        phase === "synced" && (overLimit || devices.some((d) => d.phase === "paused"))
          ? "paused"
          : phase,
      enabled,
      devices,
      links,
      count: ids.length,
      limit: managed ? SYNC_DEVICE_LIMIT : null,
      issues,
      selection: group?.selection ?? defaultSelection,
      pairs: currentPairs,
      progress: mergeId() ? { completed: data.merge?.ready?.length ?? 0, total: ids.length } : null,
      lastMerge: data.lastMerge,
    };
  };
  const snapshots = yield* SubscriptionRef.make(state());
  const publish = Effect.gen(function* () {
    if (changed) {
      changed = false;
      yield* SubscriptionRef.set(signals, id());
    }
    const current = state();
    if (json(current) !== json(yield* SubscriptionRef.get(snapshots)))
      yield* SubscriptionRef.set(snapshots, current);
    const paths = [...items.watches.entries()];
    if (json(paths) !== json(yield* SubscriptionRef.get(watches)))
      yield* SubscriptionRef.set(watches, paths);
  });
  const serial = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.ensuring(publish), lock, Effect.mapError(wireError));
  const refreshLine = Effect.gen(function* () {
    if (!desktop) return;
    const updated = lineView(yield* desktop.status);
    yield* serial(
      Effect.sync(() => {
        if (json(updated ?? null) === json(currentLine ?? null) && origin === publicOrigin())
          return;
        currentLine = updated;
        origin = publicOrigin();
        for (const [peer, info] of incoming)
          if (info.route !== "direct" && currentLine && lineProblem(currentLine))
            incoming.delete(peer);
        dirty();
      }),
    );
  });
  const observe = (env: EnvironmentId, info: Connection, isIncoming: boolean) => {
    const map = isIncoming ? incoming : outgoing;
    map.set(env, info);
  };
  const refresh = Effect.gen(function* () {
    const projects = yield* files.list;
    if (json(projects) !== json(catalogs.get(local) ?? [])) dirty();
    catalogs.set(local, projects);
  });
  let lastScan = -Infinity;
  const scan = Effect.fn("Sync.refresh")(function* (force = false) {
    lastScan = yield* Clock.currentTimeMillis;
    const group = data.group;
    if (!group) {
      yield* skills.scan(null, () => Effect.void);
      return;
    }
    const previous = json([...items.statuses, ...skills.statuses]);
    yield* items.scan(group, force);
    if (previous !== json([...items.statuses, ...skills.statuses])) dirty();
    if (!group.enabled || !member(group, local)) return;
    if (!backupBlocked() && data.merge && !data.merge.backedUp) {
      yield* save({
        merge: {
          ...data.merge,
          backedUp: true,
          manifestReady: true,
          ready: [...new Set([...(data.merge.ready ?? []), local])],
        },
      });
    }
  });
  const refreshOnConnect = Effect.gen(function* () {
    if ((yield* Clock.currentTimeMillis) - lastScan < 1000) return;
    yield* refresh;
    yield* scan();
  });
  const addHistory = Effect.fn("Sync.addHistory")(function* (
    action: "enabled" | "disabled" | "merged" | "joined" | "disconnected",
    source: EnvironmentId,
  ) {
    const record = yield* store.log({
      action,
      source,
      ...(mergeId() ? { mergeId: mergeId()! } : {}),
    });
    historyVersion = record.recordId;
  });
  const install = Effect.fn("Sync.install")(function* (group: Group) {
    const previous = data.group;
    limits.clear();
    transferIssues.clear();
    const participating = group.enabled && member(group, local);
    // Only admission needs the group-wide backup barrier. A selection change
    // already gets a fresh scope joinId and a serialized backup in scan(true)
    // before either side can exchange that generation, even after reconnecting.
    const newMerge =
      participating &&
      (!previous?.enabled || !member(previous, local) || mergeKey(previous) !== mergeKey(group));
    const removing =
      newMerge && previous?.enabled && !mergeId() && group.members.length < previous.members.length;
    const merge = newMerge
      ? {
          mergeId: hash([group.groupId, mergeKey(group)]),
          backedUp: false,
          manifestReady: false,
          // A continuing member already passed the backup barrier for this join.
          // Each host still rescans its own files before exchanging the new scopes.
          ready: previous?.enabled
            ? (data.merge?.ready?.filter((env) => {
                const next = member(group, env);
                return env !== local && next && next.joinId === member(previous, env)?.joinId;
              }) ?? [])
            : [],
        }
      : participating
        ? data.merge
        : null;
    yield* save({
      group,
      merge,
      participants: participating
        ? [...new Set([...(data.participants ?? []), ...group.members.map((m) => m.environmentId)])]
        : (data.participants ?? []),
      known: [...names].map(([environmentId, label]) => ({ environmentId, label })),
    });
    for (const env of data.participants ?? []) {
      if (env === local || sharing(env)) continue;
      catalogs.delete(env);
      skills.catalogs.delete(env);
    }
    if (previous?.enabled !== group.enabled)
      yield* addHistory(group.enabled ? "enabled" : "disabled", group.version.author);
    if (previous) {
      for (const m of previous.members)
        if (!member(group, m.environmentId)) yield* addHistory("disconnected", m.environmentId);
      for (const m of group.members)
        if (!member(previous, m.environmentId)) yield* addHistory("joined", m.environmentId);
    }
    if (participating) {
      for (const p of group.pairs) {
        const project = projectFor(p, local);
        if (project && p.enabled) yield* files.rename(project, p.title);
      }
      yield* refresh;
    }
    yield* scan(true);
    // Removing a member from a settled group creates no work for an offline
    // survivor. Leaving a finished backup at "rejoining" blocks the next join.
    if (removing) yield* finish;
  });
  const finish = Effect.gen(function* () {
    const key = mergeId();
    if (!key || !active() || backupBlocked()) return;
    const counts = yield* store.summary(key);
    yield* addHistory("merged", local);
    yield* save({ lastMerge: { mergeId: key, finishedAt: yield* now, ...counts } });
  });
  const checkVersion = (version: string) =>
    version === state().version ? Effect.void : Effect.fail(failure("version_conflict"));
  const newScopes = (base: Group, proposed: Group, fresh: boolean) => [
    ...settingsScopes(base, proposed, fresh),
    ...skillScopes(base, proposed, fresh),
    ...proposed.pairs
      .filter((p) => p.enabled)
      .map((p) => {
        const old = base.pairs.find((prev) => prev.pairId === p.pairId);
        const existing =
          !fresh && old?.enabled && json(old.projects) === json(p.projects)
            ? scope(base, p.pairId)
            : undefined;
        return existing ?? { scopeId: p.pairId, joinId: id() };
      }),
  ];
  const autoPair = Effect.gen(function* () {
    const group = data.group;
    if (
      !group?.enabled ||
      !member(group, local) ||
      !group.members.every((m) => catalogs.has(m.environmentId))
    )
      return;
    const matched = pairs();
    if (json(matched) === json(group.pairs)) return;
    const update = { ...group, pairs: matched };
    yield* install({
      ...update,
      scopes: newScopes(group, update, false),
      version: tick(local, corrected(yield* now), group.version),
    });
  });
  const mutate = (
    input: { expectedVersion: string },
    change: (group: Group) => Effect.Effect<Group, SyncError | SyncDeviceLimitError>,
  ) =>
    serial(
      Effect.gen(function* () {
        yield* checkVersion(input.expectedVersion);
        const base = data.group ?? {
          groupId: id(),
          members: membership().map((environmentId) => ({ environmentId, joinId: id() })),
          version: tick(local, corrected(yield* now)),
          scopes: [],
          enabled: false,
          pairs: [],
          selection: defaultSelection,
        };
        const update = yield* change({ ...base, pairs: pairs() });
        const proposed =
          update.members.length > base.members.length
            ? { ...update, pairs: pairs(update) }
            : update;
        const fresh =
          proposed.enabled &&
          (!base.enabled || proposed.members.some((m) => !member(base, m.environmentId)));
        const scopes = newScopes(base, proposed, fresh);
        const group: Group = {
          ...proposed,
          members:
            fresh && !base.enabled
              ? proposed.members.map((m) => ({ ...m, joinId: id() }))
              : proposed.members,
          scopes,
          version: tick(local, corrected(yield* now), data.group?.version),
        };
        if (!validGroup(group)) return yield* failure("invalid_request");
        if (fresh) {
          if (group.members.length < 2) return yield* failure("invalid_request");
          const online = ({ environmentId }: Group["members"][number]) =>
            environmentId === local ||
            connection(environmentId)?.online ||
            onlineViaGroup(environmentId);
          const waiting =
            group.members.find(
              (m) => (!base.enabled || !member(base, m.environmentId)) && !online(m),
            ) ?? (base.enabled && !base.members.some(online) ? base.members[0] : undefined);
          if (waiting)
            return yield* new SyncError({
              reason: "waiting_online",
              environmentId: waiting.environmentId,
            });
        }
        const current = state();
        const managed =
          current.limit !== null ||
          current.links.some(
            (l) => l.route === "vibeboss" && member(group, l.to) && member(group, l.from),
          );
        if (
          managed &&
          group.members.length > SYNC_DEVICE_LIMIT &&
          (fresh || group.members.length > base.members.length)
        )
          return yield* new SyncDeviceLimitError({
            limit: SYNC_DEVICE_LIMIT,
            count: current.count,
            requestedCount: group.members.length,
          });
        yield* install(group);
        return state();
      }),
    );
  const handlers = {
    [SYNC_METHODS.vibebossSyncGetState]: () => serial(refresh.pipe(Effect.map(() => state()))),
    [SYNC_METHODS.vibebossSyncSubscribe]: () =>
      Stream.unwrap(
        Effect.acquireRelease(
          SubscriptionRef.update(viewers, (count) => count + 1),
          () => SubscriptionRef.update(viewers, (count) => count - 1),
        ).pipe(Effect.as(SubscriptionRef.changes(snapshots))),
      ),
    [SYNC_METHODS.vibebossSyncCatalog]: (input: Input<2>) =>
      serial(
        Effect.gen(function* () {
          const result = catalog();
          if (result.version !== input.version) return yield* failure("version_conflict");
          return result;
        }),
      ),
    [SYNC_METHODS.vibebossSyncHistory]: (input: Input<3>) =>
      serial(
        Effect.gen(function* () {
          if (input.version !== historyVersion) return yield* failure("version_conflict");
          return yield* store.history(input);
        }),
      ),
    [SYNC_METHODS.vibebossSyncDiff]: (input: Input<4>) =>
      serial(items.preview(input.recordId).pipe(Effect.map((v) => v.diff))),
    [SYNC_METHODS.vibebossSyncSetEnabled]: (input: Input<5>) =>
      mutate(input, (g) =>
        Effect.succeed({
          ...g,
          enabled: input.enabled,
          pairs: g.pairs.map((p) => ({
            ...p,
            title: input.titles?.find((t) => t.pairId === p.pairId)?.title ?? p.title,
          })),
        }),
      ),
    [SYNC_METHODS.vibebossSyncSetContent]: (input: Input<6>) =>
      mutate(input, (g) => Effect.succeed({ ...g, selection: input.selection })),
    [SYNC_METHODS.vibebossSyncSetMember]: (input: Input<7>) =>
      mutate(input, (g) =>
        Effect.gen(function* () {
          if (!names.has(input.environmentId)) return yield* failure("not_found");
          if (!!member(g, input.environmentId) === input.included) return g;
          const members = g.members.filter((m) => m.environmentId !== input.environmentId);
          if (input.included) members.push({ environmentId: input.environmentId, joinId: id() });
          return { ...g, members };
        }),
      ),
    [SYNC_METHODS.vibebossSyncSaveProject]: (input: Input<8>) =>
      mutate(input, (g) =>
        Effect.gen(function* () {
          const previous = g.pairs.find((p) => p.pairId === input.pairId);
          if (input.pairId && !previous) return yield* failure("not_found");
          // A restart while a member is offline leaves its catalog empty. An
          // existing pairing can still be toggled, but no new ID can be added.
          if (
            input.projects.some((r) => {
              const known = catalogs.get(r.environmentId);
              return known
                ? !known.some((p) => p.projectId === r.projectId)
                : !previous || projectFor(previous, r.environmentId) !== r.projectId;
            })
          )
            return yield* failure("not_found");
          const pair = {
            pairId: input.pairId ?? id(),
            title: input.title,
            projects: input.projects,
            enabled: input.enabled,
          };
          return { ...g, pairs: [...g.pairs.filter((p) => p.pairId !== pair.pairId), pair] };
        }),
      ),
    [SYNC_METHODS.vibebossSyncRestore]: (input: Input<9>) =>
      serial(
        Effect.gen(function* () {
          yield* checkVersion(input.expectedVersion);
          yield* items.restore(input.recordId, input.expectedItemVersion);
          return state();
        }),
      ),
  };

  const session = (env: EnvironmentId): Session => {
    const g = sharing(env) ? data.group : null;
    const ref = (environmentId: EnvironmentId) =>
      (g && member(g, environmentId)) || { environmentId, joinId: "idle" };
    return { groupId: g?.groupId ?? "idle", sender: ref(local), receiver: ref(env) };
  };
  const manifest = Effect.fn("Sync.manifest")(function* (peer: EnvironmentId, responding = false) {
    const group = data.group;
    const both = sharing(peer);
    const former = data.participants?.includes(peer);
    // A caller with full access may inspect this machine for pairing. The caller
    // does not grant the reverse permission by sending an exchange request.
    const disclose = both || (responding && !former);
    const projects = disclose ? (catalogs.get(local) ?? []) : [];
    const list = disclose ? (skills.catalogs.get(local) ?? []) : [];
    const current = state(peer);
    const inventory: Inventory = {
      environmentId: local,
      time: corrected(yield* now),
      protocol: 1,
      wholeSkillMerge: true,
      publicOrigin: publicOrigin(),
      publicKey: identity.publicKey,
      devices: current.devices
        .filter((d) => (both ? d.included : d.environmentId === local))
        .map(({ line, issues, ...device }) => ({
          ...device,
          issues: both && device.environmentId === local ? issues : [],
          ...(both && device.environmentId === local && line?.account === "trial" ? { line } : {}),
        })),
      links:
        both && group
          ? current.links.filter((l) => member(group, l.to))
          : current.links.filter((l) => l.to === peer).map((l) => ({ ...l, issues: [] })),
      // Former members need the stop/removal revision, never the paired
      // projects or the skill identifiers in the current selection.
      group: both
        ? group
        : former && group
          ? { ...group, pairs: [], scopes: [], selection: defaultSelection }
          : null,
      merge: both ? data.merge : null,
      catalog: { version: hash([projects, list]), projects, skills: list },
      entries: both ? items.forPeer(peer) : [],
      scopes: both ? [...items.statuses.values(), ...skills.statuses.values()] : [],
    };
    return inventory;
  });
  const accept = Effect.fn("Sync.accept")(function* (
    remote: Inventory,
    route: Link["route"],
    isIncoming: boolean,
    managed: boolean,
  ) {
    const peer = remote.environmentId;
    if (peer === local || remote.protocol !== 1) return yield* failure("update_required");
    const remoteGroup = remote.group;
    if (remoteGroup && !validGroup(remoteGroup)) return yield* failure("invalid_request");
    const own = remote.devices.find((d) => d.environmentId === peer);
    if (!own) return yield* failure("identity_mismatch");
    names.set(peer, own.label);
    remoteLines.set(peer, own.line);
    observe(peer, { online: true, route, issues: own.issues }, isIncoming);
    observed.set(
      peer,
      remote.links.filter((l) => l.to === peer || l.from === peer),
    );
    const current = data.group;
    if (
      remoteGroup &&
      (current?.groupId === remoteGroup.groupId ||
        (!current &&
          isIncoming &&
          remoteGroup.enabled &&
          member(remoteGroup, local) &&
          member(remoteGroup, peer)))
    ) {
      const choice = current ? compareVersions(current.version, remoteGroup.version) : null;
      if (!choice || choice.remote) {
        // A stale peer cannot undo a removal by returning its old membership.
        // A new invitation from a full-access caller must follow that removal.
        if (
          current &&
          !member(current, peer) &&
          (!isIncoming || !member(remoteGroup, peer) || choice?.concurrent)
        )
          return;
        const count = current?.members.length ?? 0;
        const requestedCount = remoteGroup.members.length;
        if (
          (managed || (current && member(current, local) && state().limit !== null)) &&
          requestedCount > SYNC_DEVICE_LIMIT &&
          requestedCount > count
        ) {
          return yield* new SyncDeviceLimitError({
            limit: SYNC_DEVICE_LIMIT,
            count,
            requestedCount,
          });
        }
        for (const m of remoteGroup.members) {
          if (!names.has(m.environmentId))
            names.set(
              m.environmentId,
              remote.devices.find((d) => d.environmentId === m.environmentId)?.label ??
                m.environmentId,
            );
        }
        if (!current && member(remoteGroup, local)) {
          const delta = Date.parse(remote.time) - (yield* Clock.currentTimeMillis);
          if (Math.abs(delta) > 1000) yield* save({ clockOffset: delta });
        }
        const keepSelection =
          current &&
          member(remoteGroup, local) &&
          (!remoteGroup.enabled || !member(remoteGroup, peer));
        yield* install({
          ...remoteGroup,
          ...(keepSelection
            ? { pairs: current.pairs, scopes: current.scopes, selection: current.selection }
            : {}),
          version: choice?.version ?? remoteGroup.version,
        });
      } else if (choice.concurrent)
        yield* save({ group: { ...current!, version: choice.version } });
    }
    const group = data.group;
    if (sharing(peer) || (!isIncoming && !data.participants?.includes(peer))) {
      skills.catalogs.set(
        peer,
        remote.catalog.skills.filter((s) => s.environmentIds.includes(peer)),
      );
      catalogs.set(
        peer,
        remote.catalog.projects.filter((p) => p.environmentId === peer),
      );
    }
    if (
      !group?.enabled ||
      !member(group, peer) ||
      !member(group, local) ||
      remoteGroup?.groupId !== group.groupId
    )
      return;
    if (managed && group.members.length > SYNC_DEVICE_LIMIT)
      return yield* new SyncDeviceLimitError({
        limit: SYNC_DEVICE_LIMIT,
        count: group.members.length,
        requestedCount: group.members.length,
      });
    if (sameVersion(remoteGroup.version, group.version)) yield* autoPair;
    if (remote.merge && data.merge && remote.merge.mergeId === data.merge.mergeId) {
      const ready = new Set(data.merge.ready);
      for (const participant of remote.merge.ready ?? []) {
        if (
          participant !== local &&
          member(group, participant) &&
          (participant !== peer || (remote.merge.backedUp && remote.merge.manifestReady))
        )
          ready.add(participant);
      }
      if (ready.size !== (data.merge.ready?.length ?? 0))
        yield* save({ merge: { ...data.merge, ready: [...ready] } });
      if (
        active() &&
        data.group &&
        sameVersion(data.group.version, remoteGroup.version) &&
        group.members.every((m) => remote.merge?.ready?.includes(m.environmentId)) &&
        !backupBlocked()
      ) {
        const canSync = transferable([
          ...items.statuses.values(),
          ...skills.statuses.values(),
          ...remote.scopes,
        ]);
        const all = items.forPeer(peer).filter(canSync);
        const received = remote.entries.filter((e) => canSync(e) && items.allowed(peer, e));
        const { changes, waiting } = remote.wholeSkillMerge
          ? mergeSkills(local, peer, all, received)
          : { changes: new Map<string, Entry>(), waiting: new Set<string>() };
        const eligible = all.filter((e) => !waiting.has(e.scopeId) && !changes.has(itemKey(e)));
        eligible.push(...changes.values());
        const barriers = capacity(
          local,
          eligible,
          received.filter((e) => !waiting.has(e.scopeId)),
        );
        const old = limits.get(peer);
        limits.set(peer, barriers);
        for (const [key] of barriers) {
          if (old?.has(key)) continue;
          const skipped = remote.entries.find((e) => e.scopeId === key);
          const rec = yield* store.log({
            action: "skipped",
            source: peer,
            ...(skipped ? { item: skipped.item } : {}),
            ...(mergeId() ? { mergeId: mergeId()! } : {}),
          });
          historyVersion = rec.recordId;
          dirty();
        }
        const otherEntries = received.filter(
          (e) => !waiting.has(e.scopeId) && !barriers.has(e.scopeId),
        );
        const ours = new Map(
          eligible.filter((e) => !barriers.has(e.scopeId)).map((e) => [itemKey(e), e]),
        );
        const updated: Entry[] = [...changes.values()].filter((e) => !barriers.has(e.scopeId));
        for (const entry of otherEntries) {
          const key = itemKey(entry);
          const current = ours.get(key);
          if (
            !current ||
            current.scopeJoinId !== entry.scopeJoinId ||
            current.digest !== entry.digest
          )
            continue;
          const { version } = compareVersions(current.version, entry.version);
          if (version === current.version) continue;
          const next = { ...current, version };
          updated.push(next);
          ours.set(key, next);
        }
        if (updated.length) {
          yield* store.putVersions(updated);
          dirty();
        }
        // Exclude only the affected skills from the completion check. Future
        // exchanges still try them, so fixing the path needs no manual reset.
        const skipped = new Set<string>();
        for (const issue of [...(transferIssues.get(peer) ?? []), ...own.issues])
          if (issue.reason === "read_failed" && issue.skillId)
            skipped.add(skillScope(issue.skillId));
        const include = (entry: Entry) => !skipped.has(entry.scopeId);
        const comparable = skipped.size ? otherEntries.filter(include) : otherEntries;
        const count = skipped.size ? [...ours.values()].filter(include).length : ours.size;
        if (
          [...waiting].every((scopeId) => skipped.has(scopeId)) &&
          count === comparable.length &&
          comparable.every((entry) => {
            const oursEntry = ours.get(itemKey(entry));
            return (
              !!oursEntry &&
              oursEntry.digest === entry.digest &&
              oursEntry.scopeJoinId === entry.scopeJoinId &&
              sameVersion(oursEntry.version, entry.version)
            );
          })
        )
          yield* finish;
        return waiting;
      }
    }
  });
  const handleCheck = (
    remote: Inventory,
    route: Link["route"],
    managed: boolean,
    sessionId?: string,
  ) =>
    Effect.flatMap(Clock.currentTimeMillis, (started) =>
      serial(
        Effect.gen(function* () {
          if (sessionId) {
            yield* Effect.annotateCurrentSpan(
              "sync.lockWaitMs",
              (yield* Clock.currentTimeMillis) - started,
            );
            yield* store.register(sessionId, remote.environmentId, true);
            if (!incoming.has(remote.environmentId)) yield* refreshOnConnect;
          }
          const waiting = yield* accept(remote, route, !!sessionId, managed);
          return { inventory: yield* manifest(remote.environmentId, !!sessionId), waiting };
        }),
      ),
    );
  const transfer = (request: Transfer, sessionId?: string) =>
    serial(
      Effect.gen(function* () {
        if (sessionId) yield* store.register(sessionId, request.sender.environmentId, false);
        const peer = sessionId ? request.sender.environmentId : request.receiver.environmentId;
        if (limits.get(peer)?.has(request.entry.scopeId)) return yield* failure("too_large");
        return yield* items.transfer(request, request, !!sessionId).pipe(
          Effect.tapError((e) => {
            const reason = problem(e).reason;
            return reason === "version_conflict" ||
              reason === "folder_missing" ||
              reason === "read_failed"
              ? scan(true)
              : Effect.void;
          }),
        );
      }),
    );
  const events = (request: Session, sessionId: string) =>
    serial(
      Effect.gen(function* () {
        const peer = request.sender.environmentId;
        yield* store.register(sessionId, peer, false);
        if (request.receiver.environmentId !== local) return yield* failure("identity_mismatch");
        const expected = session(peer);
        if (
          request.groupId !== expected.groupId ||
          request.sender.joinId !== expected.receiver.joinId ||
          request.receiver.joinId !== expected.sender.joinId
        )
          return yield* failure("stale_join");
        return SubscriptionRef.changes(signals).pipe(
          Stream.map((revision) => ({ ...request, revision, change: "items" as const })),
          Stream.ensuring(
            serial(
              Effect.sync(() => {
                incoming.delete(peer);
              }),
            ).pipe(Effect.ignore),
          ),
        );
      }),
    );
  const disconnect = (peer: EnvironmentId, issue: SyncIssue) =>
    serial(
      Effect.sync(() => {
        outgoing.set(peer, {
          route: issue.reason === "device_limit" ? "vibeboss" : (outgoing.get(peer)?.route ?? null),
          online: false,
          issues: [issue],
        });
      }),
    );
  const discover = (peers: ReadonlyArray<Local>) =>
    serial(
      Effect.sync(() => {
        for (const peer of peers) names.set(peer.environmentId, peer.label);
        for (const env of outgoing.keys())
          if (!peers.some((p) => p.environmentId === env)) outgoing.delete(env);
      }),
    );
  const rescan = (force = false) => serial(scan(force));
  const refreshAll = serial(
    Effect.gen(function* () {
      yield* refresh;
      yield* autoPair;
      yield* scan();
      yield* store.prune;
    }),
  );
  const watch = SubscriptionRef.changes(watches).pipe(
    Stream.switchMap((paths) =>
      Stream.mergeAll(
        paths.map(([dir, exists]) =>
          files.watch(dir, exists).pipe(Stream.catch(() => Stream.empty)),
        ),
        { concurrency: "unbounded" },
      ),
    ),
    Stream.merge(settings.changes),
    Stream.merge(skills.changes),
    Stream.debounce("1 second"),
    Stream.runForEach(() => rescan(true).pipe(Effect.ignore)),
  );
  yield* refreshAll;
  yield* refreshLine;
  return {
    state,
    identity,
    refreshLine,
    publicOrigin,
    ingressProblem: () => lineProblem(currentLine),
    handlers,
    syncsProject: (id: ProjectId) =>
      !!(
        data.group?.enabled &&
        member(data.group, local) &&
        data.group.pairs.some((p) => p.enabled && projectFor(p, local) === id)
      ),
    handleCheck,
    events,
    transfer,
    connectionSignals: Stream.merge(
      SubscriptionRef.changes(signals),
      SubscriptionRef.changes(viewers),
    ),
    wantsConnection: (peer: EnvironmentId) =>
      sharing(peer) || SubscriptionRef.getUnsafe(viewers) > 0,
    sharing,
    session,
    disconnect,
    discover,
    rescan,
    reportTransfers: (peer: EnvironmentId, failed: ReadonlySet<string>) =>
      !failed.size && !transferIssues.has(peer)
        ? Effect.void
        : serial(
            Effect.sync(() => {
              if (!sharing(peer)) return;
              const issues: SyncIssue[] = [...failed].map((skillId) => ({
                reason: "read_failed",
                skillId,
                environmentId: local,
              }));
              if (json(transferIssues.get(peer) ?? []) === json(issues)) return;
              if (issues.length) transferIssues.set(peer, issues);
              else transferIssues.delete(peer);
              dirty();
            }),
          ),
    blocked: (peer: EnvironmentId, scopeId: string) => !!limits.get(peer)?.has(scopeId),
    reconnect: serial(refreshOnConnect),
    refreshAll,
    watch,
    offer: (peer: EnvironmentId) => serial(manifest(peer)),
  };
});
export type Engine = Effect.Success<ReturnType<typeof makeEngine>>;
