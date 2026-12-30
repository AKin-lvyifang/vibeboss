import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { SyncIssue, SyncHistory, SyncDiff, SyncError } from "@t3tools/contracts/vibebossSync";
import * as Effect from "effect/Effect";
import * as Memory from "./ProjectMemory.ts";
import { failure, problem, verifyTarget, type makeFiles } from "./SyncFiles.ts";
import {
  compareVersions,
  itemKey,
  member,
  projectFor,
  sameVersion,
  scope,
  tick,
  type Entry,
  type Group,
  type Inventory,
  type Pair,
  type Session,
  type Transfer,
} from "./SyncModel.ts";
import {
  decodeText,
  encodeText,
  sectionOf,
  type makeSettings,
  type Snapshot,
} from "./SyncSettings.ts";
import { now, type Store } from "./SyncStore.ts";

import { generationFor, skillScope, type makeSkills } from "./SyncSkills.ts";
const sizeOf = (item: Entry["item"], value: string | null) =>
  Buffer.byteLength(value ?? "", item.kind === "skill" ? "base64" : "utf8");
type Files = Effect.Success<ReturnType<typeof makeFiles>>;
export type ScopeStatus = Inventory["scopes"][number];

export function makeItems(
  local: EnvironmentId,
  store: Store,
  files: Files,
  skills: Effect.Success<ReturnType<typeof makeSkills>>,
  settings: Effect.Success<ReturnType<typeof makeSettings>>,
  ctx: {
    log: (
      record: Omit<SyncHistory["entries"][number], "recordId" | "at" | "restorable">,
      previous?: Entry,
      apply?: (recordId: string) => Effect.Effect<string | null, SyncError>,
    ) => Effect.Effect<string | null, SyncError>;
    seen: (project: ProjectId) => boolean;
    markSeen: (project: ProjectId) => Effect.Effect<void, SyncError>;
    source: (id: EnvironmentId) => string;
    group: () => Group | null;
    active: () => boolean;
    corrected: (time: string) => string;
    localTime: (time: string) => number;
    changed: () => void;
  },
) {
  const statuses = new Map<string, ScopeStatus>();
  const watches = new Map<string, boolean>();
  const issues = new Map<string, SyncIssue>();
  const entries = (pairId: string, generation: string) =>
    [...store.items.values()]
      .map((v) => v.entry)
      .filter((e) => e.scopeId === pairId && e.scopeJoinId === generation);
  const check = (group: Group, pair: Pair) =>
    pair.enabled && projectFor(pair, local) && scope(group, pair.pairId)?.joinId;

  // A new scope resets causal counters, but receiving unchanged content
  // (including fields in a shared config file) was never a local edit.
  const scannedVersion = (
    old: Entry | undefined,
    generation: string,
    digest: string,
    at: string,
  ) => {
    if (old?.scopeJoinId === generation) return tick(local, ctx.corrected(at), old.version);
    if (old?.digest !== digest) return tick(local, ctx.corrected(at));
    // Older peers can also leave a partially updated skill. The newest
    // file still belongs to its original author when the scope is reset.
    if (old.item.kind === "skill") return { ...old.version, counters: { [local]: 1 } };
    return tick(local, old.version.modifiedAt);
  };
  const scanPair = Effect.fn("Sync.scanPair")(function* (
    pair: Pair,
    project: ProjectId,
    generation: string,
    force: boolean,
  ) {
    const { dir, folder, exists } = yield* files.locate(project, ctx.seen(project));
    watches.set(dir, exists);
    if (exists) yield* ctx.markSeen(project);
    const listed = exists ? yield* files.listFiles(folder) : [];
    const missing = new Map(
      entries(pair.pairId, generation)
        .filter((e) => e.digest !== null)
        .map((e) => [itemKey(e), e]),
    );
    // Complete the directory read before publishing a single deletion.
    for (const file of listed) {
      const item = { kind: "projectMemory" as const, pairId: pair.pairId, path: file.path };
      const key = itemKey({ item });
      missing.delete(key);
      const cache = store.items.get(key);
      const prev = cache?.entry.scopeJoinId === generation ? cache : undefined;
      if (
        !force &&
        prev?.modified === file.modifiedAt &&
        prev.entry.sizeBytes === file.size &&
        prev.entry.digest !== null
      )
        continue;
      const text = yield* files.read(folder, file.path);
      if (text === null || Buffer.byteLength(text) !== file.size)
        return yield* failure("read_failed");
      const digest = yield* store
        .backup(text)
        .pipe(Effect.mapError(() => failure("backup_failed")));
      if (prev?.entry.digest === digest) {
        if (prev.modified !== file.modifiedAt) yield* store.put(prev.entry, file.modifiedAt);
        continue;
      }
      const entry: Entry = {
        item,
        scopeId: pair.pairId,
        scopeJoinId: generation,
        digest,
        sizeBytes: file.size,
        version: scannedVersion(cache?.entry, generation, digest, file.modifiedAt),
      };
      const action = prev?.entry.digest ? "updated" : "created";
      yield* ctx.log({ item, action, source: local, title: pair.title }, prev?.entry);
      yield* store.put(entry, file.modifiedAt);
      ctx.changed();
    }
    if (missing.size) {
      yield* files.locate(project, true);
      for (const entry of missing.values()) {
        if (entry.item.kind !== "projectMemory") continue;
        if ((yield* files.read(folder, entry.item.path, true)) !== null)
          return yield* failure("read_failed");
        yield* store.read(entry).pipe(Effect.mapError(() => failure("backup_failed")));
        yield* ctx.log(
          { action: "deleted", source: local, item: entry.item, title: pair.title },
          entry,
        );
        yield* store.put(
          {
            ...entry,
            digest: null,
            sizeBytes: 0,
            version: tick(local, ctx.corrected(yield* now), entry.version),
          },
          null,
        );
        ctx.changed();
      }
    }
  }, Memory.serialized);

  const record = Effect.fn("Sync.record")(function* (
    group: Group,
    scopeId: string,
    values: readonly Snapshot[],
  ) {
    const generation = generationFor(group, scopeId);
    if (!generation) return;
    const missing = new Map(
      entries(scopeId, generation)
        .filter((e) => e.digest !== null)
        .map((e) => [itemKey(e), e]),
    );
    for (const { item, text, at } of values) {
      const key = itemKey({ item });
      missing.delete(key);
      if (text === null) continue;
      const old = store.items.get(key)?.entry;
      const prev = old?.scopeJoinId === generation ? old : undefined;
      const digest = Memory.hashOf(text);
      if (prev?.digest === digest) {
        if (item.kind === "skill" && store.items.get(key)?.modified !== at)
          yield* store.put(prev, at);
        continue;
      }
      yield* store.backup(text).pipe(Effect.mapError(() => failure("backup_failed")));
      const entry: Entry = {
        item,
        scopeId,
        scopeJoinId: generation,
        digest,
        sizeBytes: sizeOf(item, text),
        version: scannedVersion(old, generation, digest, at),
      };
      yield* ctx.log({ item, action: prev?.digest ? "updated" : "created", source: local }, prev);
      yield* store.put(entry, at);
      ctx.changed();
    }
    for (const entry of missing.values()) {
      if (entry.item.kind === "skill" && !skills.allowed(entry.item)) continue;
      if (entry.item.kind === "member" && settings.hidden.has(entry.item.memberId)) continue;
      yield* store.read(entry).pipe(Effect.mapError(() => failure("backup_failed")));
      yield* ctx.log({ item: entry.item, action: "deleted", source: local }, entry);
      yield* store.put(
        {
          ...entry,
          digest: null,
          sizeBytes: 0,
          version: tick(local, ctx.corrected(yield* now), entry.version),
        },
        null,
      );
      ctx.changed();
    }
  });
  const read = Effect.fn("Sync.read")(function* (entry: Entry) {
    if (entry.item.kind === "member" && settings.hidden.has(entry.item.memberId)) {
      const active = yield* settings.read(entry.item);
      if (active !== null) return active;
      const saved = store.items.get(itemKey(entry))?.entry;
      return saved?.scopeJoinId === entry.scopeJoinId
        ? yield* store.read(saved).pipe(Effect.mapError(() => failure("backup_failed")))
        : null;
    }
    if (entry.item.kind === "skill") return yield* skills.read(entry.item, entry.digest === null);
    if (entry.item.kind !== "projectMemory") return yield* settings.read(entry.item);
    const pair = ctx.group()?.pairs.find((p) => p.pairId === entry.scopeId);
    const project = pair && projectFor(pair, local);
    if (!project) return yield* failure("not_restorable");
    const location = yield* files.locate(project, ctx.seen(project));
    return yield* files.read(location.folder, entry.item.path, entry.digest === null);
  });
  const applyWrite = Effect.fn("Sync.write")(
    function* (entry: Entry, text: string | null, current: string | null, source: string) {
      if (entry.item.kind !== "projectMemory" && entry.item.kind !== "skill") {
        yield* settings.write(entry.item, text, current, source);
        return null;
      }
      const time = files.fileTime(ctx.localTime(entry.version.modifiedAt));
      const beforeRename = (tmp: string) =>
        time.beforeRename(tmp).pipe(Effect.andThen(verifyTarget(read(entry), current)));
      if (entry.item.kind === "skill") {
        yield* skills.write(entry.item, text, current, beforeRename);
        return time.modified;
      }
      const pair = ctx.group()?.pairs.find((p) => p.pairId === entry.scopeId);
      const project = pair && projectFor(pair, local);
      if (!project) return yield* failure("not_restorable");
      const exists = yield* files.write({
        id: project,
        seen: ctx.seen(project),
        entry,
        expected: current === null ? null : Memory.hashOf(current),
        text,
        source,
        beforeRename,
      });
      if (exists) yield* ctx.markSeen(project);
      return time.modified;
    },
    (effect) => effect.pipe(Effect.mapError((e) => problem(e, "write_failed"))),
  );
  // Keep the prewritten recovery record if the replacement reached disk or
  // a second read cannot tell. Remove only an attempt known not to have landed.
  const write =
    (entry: Entry, text: string | null, current: string | null, source: string) =>
    (recordId: string) =>
      applyWrite(entry, text, current, source).pipe(
        Effect.tapError(() =>
          Effect.gen(function* () {
            const actual = yield* read(entry).pipe(Effect.result);
            if (actual._tag === "Success" && actual.success !== text)
              yield* store
                .discardLog(recordId)
                .pipe(Effect.mapError(() => failure("backup_failed")));
          }),
        ),
      );
  const scan = Effect.fn("Sync.scan")(function* (group: Group, force = false) {
    issues.clear();
    statuses.clear();
    watches.clear();
    const selected = group.enabled && member(group, local);
    yield* skills.scan(selected ? group : null, (key, values) => record(group, key, values));
    if (!selected) return;
    for (const pair of group.pairs) {
      const project = projectFor(pair, local);
      const generation = check(group, pair);
      if (!project || !generation) continue;
      const outcome = yield* Effect.result(scanPair(pair, project, generation, force));
      if (outcome._tag === "Failure") {
        const why = problem(outcome.failure).reason;
        const reason = why === "backup_failed" || why === "folder_missing" ? why : "read_failed";
        issues.set(pair.pairId, { environmentId: local, pairId: pair.pairId, reason });
        statuses.set(pair.pairId, {
          scopeId: pair.pairId,
          status: reason === "folder_missing" ? "folder_missing" : "read_failed",
        });
      } else
        statuses.set(pair.pairId, {
          scopeId: pair.pairId,
          status: ctx.seen(project) ? "ready" : "not_created",
        });
    }
    const groups = group.scopes.filter(
      (s) =>
        s.scopeId !== "skills" &&
        !s.scopeId.startsWith("skill:") &&
        !group.pairs.some((p) => p.pairId === s.scopeId),
    );
    if (groups.length) {
      const result = yield* Effect.result(settings.list(group));
      for (const { scopeId } of groups) {
        const outcome =
          result._tag === "Failure"
            ? result
            : yield* Effect.result(
                record(
                  group,
                  scopeId,
                  result.success.filter((s) => sectionOf(s.item) === scopeId),
                ),
              );
        if (outcome._tag === "Failure") {
          issues.set(scopeId, {
            environmentId: local,
            reason:
              problem(outcome.failure).reason === "backup_failed" ? "backup_failed" : "read_failed",
          });
          statuses.set(scopeId, { scopeId, status: "read_failed" });
        } else statuses.set(scopeId, { scopeId, status: "ready" });
      }
    }
  });
  const allowed = (peer: EnvironmentId, entry: Entry) => {
    const group = ctx.group();
    if (!group?.enabled || !member(group, peer) || !member(group, local) || !ctx.active())
      return false;
    if (entry.item.kind === "skill") {
      return (
        group.selection.skills &&
        !group.selection.excludedSkillIds.includes(entry.item.skillId) &&
        entry.scopeId === skillScope(entry.item.skillId) &&
        generationFor(group, entry.scopeId) === entry.scopeJoinId &&
        skills.allowed(entry.item)
      );
    }
    if (entry.item.kind !== "projectMemory") {
      const section = sectionOf(entry.item);
      return (
        section === entry.scopeId &&
        group.selection[section as keyof Group["selection"]] === true &&
        scope(group, section)?.joinId === entry.scopeJoinId &&
        !issues.has(section)
      );
    }
    const pair = group.pairs.find((p) => p.pairId === entry.scopeId);
    if (
      !pair ||
      !projectFor(pair, peer) ||
      check(group, pair) !== entry.scopeJoinId ||
      issues.has(pair.pairId)
    )
      return false;
    if (entry.item.kind !== "projectMemory" || entry.item.pairId !== pair.pairId) return false;
    const known = Memory.classifyPath(entry.item.path);
    return typeof known !== "string" && known.path === entry.item.path;
  };
  const forPeer = (peer: EnvironmentId) =>
    [...store.items.values()].map((v) => v.entry).filter((e) => allowed(peer, e));
  const withProjectLock = <A, E>(entry: Entry, task: Effect.Effect<A, E>) =>
    entry.item.kind === "projectMemory" ? Memory.serialized(task) : task;
  const transfer = (session: Session, request: Transfer, incoming: boolean) =>
    withProjectLock(request.entry, transferEntry(session, request, incoming));
  const transferEntry = Effect.fn("Sync.transfer")(function* (
    session: Session,
    request: Transfer,
    incoming: boolean,
  ) {
    const group = ctx.group();
    const peer = (incoming ? session.sender : session.receiver).environmentId;
    const { entry } = request;
    if (
      !group ||
      session.groupId !== group.groupId ||
      member(group, session.sender.environmentId)?.joinId !== session.sender.joinId ||
      member(group, session.receiver.environmentId)?.joinId !== session.receiver.joinId ||
      (incoming ? session.receiver : session.sender).environmentId !== local ||
      peer === local
    )
      return yield* failure("stale_join");
    if (!allowed(peer, entry)) return yield* failure("invalid_scope");
    const key = itemKey(entry);
    const cached = store.items.get(key);
    const current = cached?.entry.scopeJoinId === entry.scopeJoinId ? cached.entry : undefined;
    const pair = group.pairs.find((p) => p.pairId === entry.scopeId);
    const disk = yield* read(entry);
    const alreadyRemoved =
      (entry.item.kind === "skill" || entry.item.kind === "projectMemory") &&
      request.action === "write" &&
      entry.digest === null &&
      disk === null;
    if (
      !alreadyRemoved &&
      (disk === null ? null : Memory.hashOf(disk)) !== (current?.digest ?? null)
    )
      return yield* failure("version_conflict");
    if (request.action === "read") {
      if (
        !current ||
        current.digest !== entry.digest ||
        !sameVersion(current.version, entry.version)
      )
        return yield* failure("version_conflict");
      const content = yield* decodeText(entry.item, disk);
      return { action: "read" as const, content, entry: current };
    }
    const content = request.content;
    const text = encodeText(entry.item, content);
    if (text === undefined) return yield* failure("invalid_request");
    if (
      (text === null ? null : Memory.hashOf(text)) !== entry.digest ||
      sizeOf(entry.item, text) !== entry.sizeBytes
    )
      return yield* failure("digest_mismatch");
    const comparison = current
      ? compareVersions(current.version, entry.version)
      : { remote: true, concurrent: false, version: entry.version };
    if (!comparison.remote && !comparison.concurrent)
      return { action: "write" as const, applied: false, entry: current! };
    const next = { ...(comparison.remote ? entry : current!), version: comparison.version };
    if (
      !current &&
      entry.item.kind === "pitfall" &&
      text !== null &&
      (yield* settings.superseded(entry.item.entryId, text, entry, cached?.entry))
    ) {
      const deleted = {
        ...entry,
        digest: null,
        sizeBytes: 0,
        version: tick(local, entry.version.modifiedAt, entry.version),
      };
      yield* store.put(deleted, null);
      ctx.changed();
      return { action: "write" as const, entry: deleted, applied: true };
    }
    if (text !== null)
      yield* store.backup(text).pipe(Effect.mapError(() => failure("backup_failed")));
    let modified = current ? cached!.modified : null;
    let apply: Effect.Effect<string | null, SyncError> | undefined;
    if (alreadyRemoved && comparison.remote) modified = null;
    else if ((current?.digest ?? null) !== entry.digest) {
      if (comparison.remote && disk !== null)
        yield* store.backup(disk).pipe(Effect.mapError(() => failure("backup_failed")));
      const opposite = comparison.remote ? current : entry;
      const wholeSkillConflict =
        entry.item.kind === "skill" && entry.version.wholeSkill && current?.digest;
      const action =
        comparison.concurrent || wholeSkillConflict
          ? "conflict"
          : !entry.digest
            ? "deleted"
            : current?.digest
              ? "updated"
              : "created";
      apply = ctx.log(
        {
          action,
          item: entry.item,
          source: next.version.author,
          ...(pair ? { title: pair.title } : {}),
        },
        opposite,
        comparison.remote ? write(next, text, disk, ctx.source(next.version.author)) : undefined,
      );
    }
    return yield* Effect.gen(function* () {
      if (apply) {
        const written = yield* apply;
        if (comparison.remote) modified = written;
      }
      yield* store.put(next, modified);
      if (next.item.kind === "member" && next.digest === null)
        yield* settings.setHidden(next.item.memberId, false);
      ctx.changed();
      return { action: "write" as const, entry: next, applied: true };
    }).pipe(Effect.uninterruptible);
  });

  const preview = Effect.fn("Sync.preview")(function* (recordId: string, known?: Entry) {
    const entry = known ?? (yield* store.get(recordId)).entry;
    const pair = ctx.group()?.pairs.find((p) => p.pairId === entry.scopeId);
    const current =
      entry.item.kind === "member" ? yield* settings.read(entry.item) : yield* read(entry);
    const saved = yield* store.read(entry);
    const cached = store.items.get(itemKey(entry))?.entry;
    const digest = current === null ? null : Memory.hashOf(current);
    const actual = cached?.digest === digest ? cached?.version : undefined;
    const show = (value: string | null): SyncDiff["current"]["content"] =>
      value === null
        ? { kind: "deleted" }
        : entry.item.kind === "skill"
          ? { kind: "binary", sizeBytes: sizeOf(entry.item, value) }
          : { kind: "text", text: value };
    const diff: SyncDiff = {
      recordId,
      currentVersion: digest ?? "missing",
      current: {
        content: show(current),
        source: actual?.author ?? local,
        modifiedAt: actual?.modifiedAt ?? (yield* now),
      },
      saved: {
        content: show(saved),
        source: entry.version.author,
        modifiedAt: entry.version.modifiedAt,
      },
    };
    return { diff, pair, current, saved, cached, entry, digest };
  });
  const restore = Effect.fn("Sync.restore")(function* (recordId: string, expected: string) {
    const { entry } = yield* store.get(recordId);
    return yield* withProjectLock(entry, restoreEntry(recordId, expected, entry));
  });
  const restoreEntry = Effect.fnUntraced(function* (
    recordId: string,
    expected: string,
    entry: Entry,
  ) {
    const { diff, pair, current, saved, cached, digest } = yield* preview(recordId, entry);
    if (expected !== diff.currentVersion) return yield* failure("version_conflict");
    if (entry.item.kind === "member") yield* settings.setHidden(entry.item.memberId, false);
    const previous: Entry = {
      ...entry,
      digest,
      sizeBytes: sizeOf(entry.item, current),
      version: cached?.version ?? entry.version,
    };
    if (current !== null) yield* store.backup(current);
    const group = ctx.group()!;
    const generation = pair ? check(group, pair) : generationFor(group, entry.scopeId);
    const next = {
      ...entry,
      scopeJoinId: generation || entry.scopeJoinId,
      version: tick(
        local,
        ctx.corrected(yield* now),
        compareVersions(previous.version, entry.version).version,
      ),
    };
    const modified = yield* ctx.log(
      {
        action: "restored",
        item: entry.item,
        source: local,
        ...(pair ? { title: pair.title } : {}),
      },
      previous,
      write(next, saved, current, ctx.source(local)),
    );
    if (group.enabled && member(group, local) && generation) yield* store.put(next, modified);
    ctx.changed();
  });
  return { scan, forPeer, allowed, transfer, preview, restore, issues, watches, statuses };
}
