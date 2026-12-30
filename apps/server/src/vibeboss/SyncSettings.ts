import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { VibeBossConfig, VibeBossMember } from "@t3tools/contracts/vibeboss";
import {
  isSyncMemberUnconfigured,
  syncPeer,
  type SyncIssue,
} from "@t3tools/contracts/vibebossSync";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as Memory from "./PersonalMemoryHistory.ts";
import * as Rules from "./VibeBoss.ts";
import * as Versions from "./RulesVersions.ts";
import * as Taste from "./TasteEntries.ts";
import * as Changes from "./TasteChanges.ts";
import { rosterCheck } from "./SyncMembers.ts";
import { hashOf } from "./ProjectMemory.ts";
import { failure, verifyTarget } from "./SyncFiles.ts";
import { id, json, now, type Store } from "./SyncStore.ts";
import { itemKey, scope, type Group, type Entry, type Transfer } from "./SyncModel.ts";

type Item = Entry["item"];
type Content = Extract<Transfer, { action: "write" }>["content"];
export type Snapshot = { item: Item; text: string | null; at: string };
const body = syncPeer.content.request.members[1].fields.content;
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(body));
const fields = [
  { kind: "personalMemory", field: "sharedRules" },
  { kind: "leadRules", field: "leadRules" },
  { kind: "commonRules", field: "commonRules" },
] as const;
const memberBody = (m: VibeBossMember) => json({ kind: "member", name: m.name, note: m.note });
const sections = [
  "personalMemory",
  "leadRules",
  "globalRules",
  "members",
  "pitfallMemory",
] as const;
export const sectionOf = (item: Item) => {
  switch (item.kind) {
    case "personalMemory":
    case "leadRules":
      return item.kind;
    case "globalRules":
    case "commonRules":
      return "globalRules";
    case "member":
      return "members";
    case "pitfall":
      return "pitfallMemory";
    case "projectMemory":
      return item.pairId;
    case "skill":
      return "skills";
  }
};
export const settingsScopes = (base: Group, next: Group, fresh: boolean) =>
  sections
    .filter((s) => next.selection[s])
    .map((scopeId) => (!fresh && scope(base, scopeId)) || { scopeId, joinId: id() });
export const decodeText = (
  item: Item,
  text: string | null,
): Effect.Effect<Content, Schema.SchemaError> => {
  if (text === null) return Effect.succeed({ kind: "deleted" });
  if (item.kind === "skill") return Effect.succeed({ kind: "binary", base64: text });
  if (item.kind === "member" || item.kind === "pitfall") return decode(text);
  return Effect.succeed({ kind: "text", text });
};
export const encodeText = (item: Item, value: Content) => {
  if (value.kind === "deleted") return null;
  if (item.kind === "skill") return value.kind === "binary" ? value.base64 : undefined;
  if (item.kind === "member" || item.kind === "pitfall")
    return value.kind === item.kind ? json(value) : undefined;
  return value.kind === "text" ? value.text : undefined;
};
export const makeSettings = Effect.fn("Sync.settings")(function* (
  local: EnvironmentId,
  providers: Effect.Effect<readonly ServerProvider[]>,
  store: Store,
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    config = yield* ServerConfig.ServerConfig,
    db = yield* SqlClient.SqlClient;
  const env = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  const paths = yield* Rules.resolvePaths;
  const changed = yield* SubscriptionRef.make(0);
  const notify = SubscriptionRef.update(changed, (v) => v + 1);
  const check = (name: string) =>
    Rules.readConfig().pipe(
      Effect.provide(env),
      Effect.map((c) => c.members.some((m) => m.name === name && isSyncMemberUnconfigured(m))),
      Effect.orElseSucceed(() => true),
    );
  const changes = Stream.merge(
    SubscriptionRef.changes(changed).pipe(
      Stream.drop(1),
      Stream.map(() => undefined),
    ),
    Stream.unwrap(
      fs.makeDirectory(paths.dir, { recursive: true }).pipe(
        Effect.as(
          fs.watch(paths.dir).pipe(
            Stream.filter((e) => path.basename(e.path) === "config.json"),
            Stream.map(() => undefined),
          ),
        ),
      ),
    ).pipe(Stream.catch(() => Stream.empty)),
  );
  const ids = new Map(
    (yield* db<{
      key: string;
      value: string;
    }>`SELECT key,value FROM vibeboss_sync_group WHERE key LIKE 'member:%'`).map((r) => [
      r.key.slice(7),
      r.value,
    ]),
  );
  const associate = Effect.fn("Sync.identifyMember")(function* (hostId: string, memberId: string) {
    yield* db`INSERT OR REPLACE INTO vibeboss_sync_group(key,value) VALUES(${"member:" + hostId},${memberId})`;
    ids.set(hostId, memberId);
  });
  const find = (cfg: VibeBossConfig, key: string) => cfg.members.find((m) => ids.get(m.id) === key);
  const hidden = new Set(
    (yield* db<{
      value: string;
    }>`SELECT value FROM vibeboss_sync_group WHERE key LIKE 'member-hidden:%'`).map((r) => r.value),
  );
  const setHidden = Effect.fn("Sync.hideMember")(function* (key: string, hide: boolean) {
    if (hidden.has(key) === hide) return;
    const name = "member-hidden:" + key;
    if (hide) {
      yield* db`INSERT OR REPLACE INTO vibeboss_sync_group(key,value) VALUES(${name},${key})`;
      hidden.add(key);
    } else {
      yield* db`DELETE FROM vibeboss_sync_group WHERE key=${name}`;
      hidden.delete(key);
    }
  });
  const prepare = Effect.fn("Sync.prepareMembers")(
    function* (before: readonly VibeBossMember[], next: readonly VibeBossMember[]) {
      const gone = before.filter((m) => {
        const key = ids.get(m.id);
        return key && isSyncMemberUnconfigured(m) && !next.some((p) => ids.get(p.id) === key);
      });
      for (const m of gone) yield* setHidden(ids.get(m.id)!, true);
      const newId = (m: VibeBossMember) => !ids.has(m.id) && !before.some((p) => p.id === m.id);
      if (!next.some(newId)) return next;
      const removed = new Map<string, Pick<VibeBossMember, "id" | "note">>();
      for (const [id, memberId] of ids) {
        if (!hidden.has(memberId) || [...next, ...gone].some((m) => m.id === id)) continue;
        const item = { kind: "member" as const, memberId };
        const entry = store.items.get(itemKey({ item }))?.entry;
        if (!entry?.digest) continue;
        const saved = yield* store.read(entry).pipe(
          Effect.flatMap((text) => decodeText(item, text)),
          Effect.option,
        );
        if (saved._tag === "Some" && saved.value.kind === "member")
          removed.set(saved.value.name, { id, note: saved.value.note });
      }
      for (const m of gone) removed.set(m.name, m);
      return next.map((m) => {
        const old = newId(m) && removed.get(m.name);
        if (!old) return m;
        removed.delete(m.name);
        return { ...m, id: old.id, note: m.note || old.note };
      });
    },
    Effect.mapError(() => Versions.error("无法读写规则版本")),
  );
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      Changes.notifyChanges.set(db, notify);
      rosterCheck.set(config.stateDir, check);
      Rules.prepareMembers.set(paths.dir, prepare);
    }),
    () =>
      Effect.sync(() => {
        if (Rules.prepareMembers.get(paths.dir) === prepare) Rules.prepareMembers.delete(paths.dir);
        if (Changes.notifyChanges.get(db) === notify) Changes.notifyChanges.delete(db);
        if (rosterCheck.get(config.stateDir) === check) rosterCheck.delete(config.stateDir);
      }),
  );
  const issues = new Map<string, SyncIssue>();
  const updateMembers = (cfg: VibeBossConfig) => {
    for (const [k, v] of issues) if (v.reason === "member_unconfigured") issues.delete(k);
    for (const m of cfg.members)
      if (m.name.trim() && isSyncMemberUnconfigured(m))
        issues.set("member:" + m.id, {
          reason: "member_unconfigured",
          environmentId: local,
          memberId: m.id,
          name: m.name,
        });
  };
  let hasConfig =
    (yield* db`SELECT 1 FROM vibeboss_sync_group WHERE key='sync-config' `).length > 0;
  const checkConfig = Effect.gen(function* () {
    if (hasConfig && !(yield* fs.exists(paths.configPath))) return yield* failure("folder_missing");
  });
  const pending = "sync-rules-pending";
  let retry = (yield* db`SELECT 1 FROM vibeboss_sync_group WHERE key=${pending}`).length > 0;
  const regenerate = Effect.gen(function* () {
    const result = yield* Rules.syncRuleFiles(yield* providers, true).pipe(
      Effect.provide(env),
      Effect.option,
    );
    retry = result._tag === "None" || result.value.pendingFiles.length > 0;
    if (retry) issues.set(pending, { reason: "rules_pending", environmentId: local });
    else {
      issues.delete(pending);
      yield* db`DELETE FROM vibeboss_sync_group WHERE key=${pending}`;
    }
  });
  const fieldValue = (cfg: VibeBossConfig, item: Item) => {
    if (item.kind === "member") {
      const m = find(cfg, item.memberId);
      return m ? memberBody(m) : null;
    }
    if (item.kind === "globalRules")
      return Object.hasOwn(cfg.perAgent, item.agent) ? cfg.perAgent[item.agent] || null : null;
    const field = fields.find((f) => f.kind === item.kind);
    return field ? cfg[field.field] || null : null;
  };
  const list = Effect.fn("Sync.listSettings")(function* (g: Group) {
    const out: Snapshot[] = [];
    if (g.selection.pitfallMemory)
      for (const e of yield* Taste.entries(db))
        if (!e.supersededBy) {
          out.push({
            item: { kind: "pitfall", entryId: e.id },
            text: json(Changes.syncFields(e)),
            at: e.updatedAt,
          });
        }
    yield* checkConfig;
    if (retry) yield* regenerate;
    const { config: cfg, commonRulesUpdatedAt } = yield* Rules.readConfigForSync.pipe(
      Effect.provide(env),
    );
    if (!hasConfig) {
      yield* db`INSERT OR IGNORE INTO vibeboss_sync_group(key,value) VALUES('sync-config','1')`;
      hasConfig = true;
    }
    updateMembers(cfg);
    const stat = yield* fs.stat(paths.configPath);
    const stamp = stat.mtime._tag === "Some" ? stat.mtime.value.toISOString() : yield* now;
    const history = (yield* Versions.history(paths.dir, cfg).pipe(Effect.provide(env))).versions;
    const previous = yield* Effect.forEach(history, (h) =>
      Versions.readSnapshot(paths.dir, h.id).pipe(Effect.provide(env)),
    );
    for (const { kind, field } of fields) {
      const text = cfg[field];
      if (!text || !g.selection[sectionOf({ kind }) as (typeof sections)[number]]) continue;
      const at =
        kind === "personalMemory"
          ? (yield* Memory.list(paths.dir, 1).pipe(Effect.provide(env)))[0]?.at
          : kind === "commonRules"
            ? commonRulesUpdatedAt
            : previous.find((v) => v.leadRules !== text)?.at;
      out.push({ item: { kind }, text, at: at ?? stamp });
    }
    if (g.selection.globalRules)
      for (const [agent, text] of Object.entries(cfg.perAgent))
        if (text && agent.trim())
          out.push({ item: { kind: "globalRules", agent }, text, at: stamp });
    if (g.selection.members) {
      for (const memberId of new Set(ids.values())) {
        if (hidden.has(memberId) || find(cfg, memberId)) continue;
        const entry = store.items.get(itemKey({ item: { kind: "member", memberId } }))?.entry;
        if (!entry?.digest) continue;
        const before = previous.flatMap((v) => v.members).find((m) => ids.get(m.id) === memberId);
        if (!before || isSyncMemberUnconfigured(before)) yield* setHidden(memberId, true);
      }
      for (const m of cfg.members) {
        if (!m.name.trim()) continue;
        if (!ids.has(m.id)) {
          const unique = cfg.members.filter((r) => r.name === m.name).length === 1;
          const shared = hashOf("member:" + m.name);
          const key =
            unique && !hidden.has(shared) && !find(cfg, shared)
              ? shared
              : hashOf(json([local, m.id]));
          yield* associate(m.id, key);
        }
        yield* setHidden(ids.get(m.id)!, false);
        const at =
          previous.find((v) => {
            const before = v.members.find((p) => p.id === m.id);
            return !before || memberBody(before) !== memberBody(m);
          })?.at ?? stamp;
        out.push({ item: { kind: "member", memberId: ids.get(m.id)! }, text: memberBody(m), at });
      }
    }
    return out;
  }, Versions.serialized);
  const superseded = Effect.fn("Sync.superseded")(function* (
    id: string,
    text: string,
    entry: Entry,
    previous?: Entry,
  ) {
    let old = yield* Taste.get(db, id);
    if (!old?.supersededBy) return false;
    if (previous?.digest === null && entry.version.modifiedAt > previous.version.modifiedAt)
      return false;
    if (
      previous?.digest !== entry.digest &&
      json(Changes.syncFields(old)) !== text &&
      !(yield* db`SELECT 1 FROM vibeboss_sync_log WHERE digest=${entry.digest} AND json_extract(entry,'$.item.entryId')=${id} LIMIT 1`)
        .length
    )
      return false;
    while (old?.supersededBy) old = yield* Taste.get(db, old.supersededBy);
    return !!old;
  });
  const read = Effect.fn("Sync.readSetting")(function* (item: Item) {
    if (item.kind === "pitfall") {
      const e = yield* Taste.get(db, item.entryId);
      return e && !e.supersededBy ? json(Changes.syncFields(e)) : null;
    }
    yield* checkConfig;
    return fieldValue(yield* Rules.readConfig().pipe(Effect.provide(env)), item);
  });
  const write = Effect.fn("Sync.writeSetting")(function* (
    item: Item,
    text: string | null,
    expected: string | null,
    source: string,
  ) {
    const body = yield* decodeText(item, text);
    if (item.kind === "pitfall") {
      if (body.kind !== "deleted" && body.kind !== "pitfall")
        return yield* failure("invalid_request");
      yield* Changes.syncEntry(db, item.entryId, expected, body.kind === "deleted" ? null : body);
      return;
    }
    yield* checkConfig;
    // The rules lock serializes app edits. An external editor can still
    // change any field in the shared file while we prepare the replacement.
    const original = yield* fs.readFileString(paths.configPath);
    const cfg = yield* Rules.readConfig().pipe(Effect.provide(env));
    if (item.kind === "member" && hidden.has(item.memberId) && !find(cfg, item.memberId)) return;
    if (fieldValue(cfg, item) !== expected) return yield* failure("version_conflict");
    let next: VibeBossConfig;
    if (item.kind === "member") {
      const found = find(cfg, item.memberId);
      let members = cfg.members.filter((m) => m !== found);
      if (body.kind === "member") {
        const m = {
          ...(found ?? { id: id(), providerInstanceId: "", model: "", effort: "" }),
          name: body.name,
          note: body.note,
        };
        if (!found) yield* associate(m.id, item.memberId);
        members = found ? cfg.members.map((p) => (p === found ? m : p)) : [...members, m];
      } else if (body.kind !== "deleted") return yield* failure("invalid_request");
      next = { ...cfg, members };
    } else if (item.kind === "globalRules") {
      const declarations = new Map(Object.entries(cfg.perAgent));
      if (text === null) declarations.delete(item.agent);
      else declarations.set(item.agent, text);
      next = { ...cfg, perAgent: Object.fromEntries(declarations) };
    } else {
      const field = fields.find((f) => f.kind === item.kind);
      if (!field) return yield* failure("invalid_scope");
      next = { ...cfg, [field.field]: text ?? "" };
    }
    yield* db`INSERT OR REPLACE INTO vibeboss_sync_group(key,value) VALUES(${pending},'1')`;
    retry = true;
    yield* Rules.persistConfig(next, {
      ruleSource: { kind: "manual" },
      memoryChange: { author: "user", source: "同步 · " + source },
      preserveOnboardingPending: true,
      beforeRename: () => verifyTarget(fs.readFileString(paths.configPath), original),
    }).pipe(Effect.provide(env));
    if (item.kind === "member") yield* setHidden(item.memberId, false);
    updateMembers(next);
    yield* regenerate;
  }, Versions.serialized);
  return { changes, list, read, write, issues, hidden, setHidden, superseded };
});
