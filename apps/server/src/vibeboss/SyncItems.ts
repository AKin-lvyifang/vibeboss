import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { SyncIssue, SyncHistory, SyncDiff, SyncError } from "@t3tools/contracts/vibebossSync";
import * as Effect from "effect/Effect";
import * as Memory from "./ProjectMemory.ts";
import { failure, problem, type makeFiles } from "./SyncFiles.ts";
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
import { now, type Store } from "./SyncStore.ts";

type Files = Effect.Success<ReturnType<typeof makeFiles>>;
export type ScopeStatus = Inventory["scopes"][number];

export function makeItems(
  local: EnvironmentId,
  store: Store,
  files: Files,
  ctx: {
    log: (
      record: Omit<SyncHistory["entries"][number], "recordId" | "at" | "restorable">,
      previous?: Entry,
    ) => Effect.Effect<void, SyncError>;
    seen: (project: ProjectId) => boolean;
    markSeen: (project: ProjectId) => Effect.Effect<void, SyncError>;
    source: (id: EnvironmentId) => string;
    group: () => Group | null;
    active: () => boolean;
    corrected: (time: string) => string;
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
        version: tick(local, ctx.corrected(file.modifiedAt), prev?.entry.version),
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
        if ((yield* files.read(folder, entry.item.path)) !== null)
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

  const scan = Effect.fn("Sync.scan")(function* (group: Group, force = false) {
    issues.clear();
    statuses.clear();
    watches.clear();
    if (!group.enabled || !member(group, local)) return;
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
  });
  const allowed = (peer: EnvironmentId, entry: Entry) => {
    const group = ctx.group();
    if (!group?.enabled || !member(group, peer) || !member(group, local) || !ctx.active())
      return false;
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
  const transfer = Effect.fn("Sync.transfer")(function* (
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
    if (!allowed(peer, entry) || entry.item.kind !== "projectMemory")
      return yield* failure("invalid_scope");
    const key = itemKey(entry);
    const saved = store.items.get(key)?.entry;
    const current = saved?.scopeJoinId === entry.scopeJoinId ? saved : undefined;
    const pair = group.pairs.find((p) => p.pairId === entry.scopeId)!;
    const project = projectFor(pair, local)!;
    const location = yield* files.locate(project, ctx.seen(project));
    const disk = yield* files.read(location.folder, entry.item.path);
    if ((disk === null ? null : Memory.hashOf(disk)) !== (current?.digest ?? null))
      return yield* failure("version_conflict");
    if (request.action === "read") {
      if (
        !current ||
        current.digest !== entry.digest ||
        !sameVersion(current.version, entry.version)
      )
        return yield* failure("version_conflict");
      const content =
        disk === null ? { kind: "deleted" as const } : { kind: "text" as const, text: disk };
      return { action: "read" as const, content, entry: current };
    }
    const content = request.content;
    if (content.kind !== "deleted" && content.kind !== "text")
      return yield* failure("invalid_request");
    const text = content.kind === "text" ? content.text : null;
    if (
      (text === null ? null : Memory.hashOf(text)) !== entry.digest ||
      Buffer.byteLength(text ?? "") !== entry.sizeBytes
    )
      return yield* failure("digest_mismatch");
    const comparison = current
      ? compareVersions(current.version, entry.version)
      : { remote: true, concurrent: false, version: entry.version };
    if (!comparison.remote && !comparison.concurrent)
      return { action: "write" as const, applied: false, entry: current! };
    const next = { ...(comparison.remote ? entry : current!), version: comparison.version };
    if (text !== null)
      yield* store.backup(text).pipe(Effect.mapError(() => failure("backup_failed")));
    if ((current?.digest ?? null) !== entry.digest) {
      if (comparison.remote && disk !== null)
        yield* store.backup(disk).pipe(Effect.mapError(() => failure("backup_failed")));
      const opposite = comparison.remote ? current : entry;
      const action = comparison.concurrent
        ? "conflict"
        : !entry.digest
          ? "deleted"
          : current?.digest
            ? "updated"
            : "created";
      yield* ctx.log(
        { action, item: entry.item, source: next.version.author, title: pair.title },
        opposite,
      );
      if (comparison.remote) {
        const exists = yield* files.write({
          id: project,
          seen: ctx.seen(project),
          entry,
          expected: current?.digest ?? null,
          text,
          source: ctx.source(entry.version.author),
        });
        if (exists) yield* ctx.markSeen(project);
      }
    }
    yield* store.put(next, null);
    ctx.changed();
    return { action: "write" as const, entry: next, applied: true };
  }, Memory.serialized);

  const preview = Effect.fn("Sync.preview")(function* (recordId: string) {
    const { entry } = yield* store.get(recordId);
    if (entry.item.kind !== "projectMemory") return yield* failure("not_restorable");
    const pair = ctx.group()?.pairs.find((p) => p.pairId === entry.scopeId);
    const project = pair && projectFor(pair, local);
    if (!project || !pair) return yield* failure("not_restorable");
    const location = yield* files.locate(project, ctx.seen(project));
    const current = yield* files.read(location.folder, entry.item.path);
    const saved = yield* store.read(entry);
    const cached = store.items.get(itemKey(entry))?.entry;
    const digest = current === null ? null : Memory.hashOf(current);
    const actual = cached?.digest === digest ? cached?.version : undefined;
    const show = (value: string | null): SyncDiff["current"]["content"] =>
      value === null ? { kind: "deleted" } : { kind: "text", text: value };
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
    return { diff, project, pair, current, saved, cached, entry, digest };
  });
  const restore = Effect.fn("Sync.restore")(function* (recordId: string, expected: string) {
    const { diff, project, pair, current, saved, cached, entry, digest } = yield* preview(recordId);
    if (expected !== diff.currentVersion) return yield* failure("version_conflict");
    const previous: Entry = {
      ...entry,
      digest,
      sizeBytes: Buffer.byteLength(current ?? ""),
      version: cached?.version ?? entry.version,
    };
    if (current !== null) yield* store.backup(current);
    const group = ctx.group()!;
    const generation = check(group, pair);
    const next = {
      ...entry,
      scopeJoinId: generation || entry.scopeJoinId,
      version: tick(
        local,
        ctx.corrected(yield* now),
        compareVersions(previous.version, entry.version).version,
      ),
    };
    yield* ctx.log(
      { action: "restored", item: entry.item, source: local, title: pair.title },
      previous,
    );
    const exists = yield* files.write({
      id: project,
      seen: ctx.seen(project),
      entry: next,
      expected: digest,
      text: saved,
      source: ctx.source(local),
    });
    if (exists) yield* ctx.markSeen(project);
    if (group.enabled && member(group, local) && generation) yield* store.put(next, null);
    ctx.changed();
  }, Memory.serialized);
  return { scan, forPeer, transfer, preview, restore, issues, watches, statuses };
}
