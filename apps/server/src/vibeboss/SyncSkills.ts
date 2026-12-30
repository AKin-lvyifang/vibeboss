import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  SYNC_SKILL_MAX_BYTES,
  type SyncCatalog,
  type SyncIssue,
} from "@t3tools/contracts/vibebossSync";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import ignore from "ignore";
import * as ServerConfig from "../config.ts";
import type { BeforeRename } from "./RulesVersions.ts";
import { homes } from "./VibeBossCapabilities.ts";
import { failure, prepareSyncParents, problem, syncFilePath } from "./SyncFiles.ts";
import { id, json, now, type Cached } from "./SyncStore.ts";
import { itemKey, scope, type Entry, type Group, type Inventory } from "./SyncModel.ts";
import type { Snapshot } from "./SyncSettings.ts";

type Skill = SyncCatalog["skills"][number];
type SkillFile = Extract<Entry["item"], { kind: "skill" }>;
type Agent = keyof Effect.Success<typeof homes>["skillDirs"];
type File = { path: string; size: number; at: string };
const skip = new Set([
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".git",
  "ms-playwright",
  ".trash",
  "synced",
  ".ds_store",
]);
function forbidden(part: string) {
  return (
    !part ||
    part === "." ||
    part === ".." ||
    /[\\/\0:\r\n]/u.test(part) ||
    skip.has(part.toLowerCase()) ||
    (/^\.env(?:\.|$)/iu.test(part) && part !== ".env.example") ||
    /(?:\.(?:pem|key|p12)$|^id_(?:rsa|ed25519)|^credentials.*\.json$|^\.credentials\.json$|^auth\.json$)/iu.test(
      part,
    )
  );
}
const agents = ["claude", "codex", "agy"] as const;
const drivers = { claude: "claudeAgent", codex: "codex", agy: "antigravity" } as const;
function identity(skillId: string) {
  const agent = agents.find((a) => skillId.startsWith(a + ":"));
  const name = skillId.slice(skillId.indexOf(":") + 1);
  return agent && skillId.length <= 250 && name === name.trim() && !forbidden(name)
    ? { name, agent }
    : null;
}
export const skillScope = (skillId: string) => "skill:" + skillId;
export function skillScopes(base: Group, next: Group, fresh: boolean) {
  if (!next.selection.skills) return [];
  const existing = !fresh && scope(base, "skills");
  if (!existing) return [{ scopeId: "skills", joinId: id() }];
  const excluded = next.selection.excludedSkillIds.map(skillScope);
  return [
    existing,
    ...base.scopes.filter((s) => s.scopeId.startsWith("skill:") && !excluded.includes(s.scopeId)),
    ...base.selection.excludedSkillIds
      .filter((s) => identity(s) && !excluded.includes(skillScope(s)))
      .map((s) => ({ scopeId: skillScope(s), joinId: id() })),
  ];
}
export const generationFor = (group: Group, key: string) =>
  (scope(group, key) ?? (key.startsWith("skill:") ? scope(group, "skills") : undefined))?.joinId;
export function skillCatalog(
  catalogs: ReadonlyMap<EnvironmentId, readonly Skill[]>,
  issues: readonly SyncIssue[],
) {
  const all = new Map<string, Skill>();
  for (const [env, entries] of catalogs)
    for (const entry of entries) {
      const previous = all.get(entry.skillId);
      all.set(entry.skillId, {
        ...entry,
        sizeBytes: Math.max(entry.sizeBytes, previous?.sizeBytes ?? 0),
        overLimit: entry.overLimit || !!previous?.overLimit,
        environmentIds: [...new Set([...(previous?.environmentIds ?? []), env])],
      });
    }
  for (const i of issues) {
    if (i.reason !== "skill_too_large") continue;
    const entry = all.get(i.skillId);
    if (entry)
      all.set(i.skillId, {
        ...entry,
        sizeBytes: Math.max(entry.sizeBytes, i.sizeBytes),
        overLimit: true,
      });
  }
  return [...all.values()];
}
export const makeSkills = Effect.fn("Sync.skills")(function* (
  local: EnvironmentId,
  providers: Effect.Effect<readonly ServerProvider[]>,
  cache: ReadonlyMap<string, Cached>,
) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    config = yield* ServerConfig.ServerConfig;
  const dirs = (yield* homes).skillDirs;
  const roots = (agent: Agent) =>
    config.devUrl
      ? dirs[agent].map((_, i) =>
          path.join(config.stateDir, "vibeboss", "preview", agent, i ? "skills-" + i : "skills"),
        )
      : dirs[agent];
  const catalogs = new Map<EnvironmentId, readonly Skill[]>();
  const issues = new Map<string, SyncIssue>();
  const statuses = new Map<string, Inventory["scopes"][number]>();
  const watching = yield* SubscriptionRef.make<string[]>([]);
  const changes = SubscriptionRef.changes(watching).pipe(
    Stream.switchMap((paths) =>
      Stream.mergeAll(
        paths.map((dir) =>
          fs.watch(dir, { recursive: true }).pipe(
            Stream.filter(
              (e) => !e.path.endsWith(".tmp") && !e.path.split(path.sep).some(forbidden),
            ),
            Stream.catch(() => Stream.empty),
          ),
        ),
        { concurrency: "unbounded" },
      ),
    ),
  );
  const stat = (file: string) =>
    fs.lstat(file).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
  const db = yield* SqlClient.SqlClient;
  // A removed agent directory must never be treated as a deletion of all its skills.
  const seen = new Set(
    (yield* db<{
      value: string;
    }>`SELECT value FROM vibeboss_sync_group WHERE key LIKE 'skill-root:%'`).map(
      (row) => row.value,
    ),
  );
  const rememberRoot = Effect.fn("Sync.rememberSkillRoot")(function* (dir: string) {
    if (seen.has(dir)) return;
    yield* db`INSERT OR IGNORE INTO vibeboss_sync_group(key,value) VALUES(${"skill-root:" + dir},${dir})`;
    seen.add(dir);
  });
  const installed = new Set<Agent>();
  const ignored = new Map<string, ReturnType<typeof ignore>>();
  const allowed = (item: SkillFile) => {
    const info = identity(item.skillId);
    return (
      !!info &&
      installed.has(info.agent) &&
      !issues.has(skillScope(item.skillId)) &&
      statuses.get(skillScope(item.skillId))?.status !== "folder_missing" &&
      !item.path.split("/").some(forbidden) &&
      !ignored.get(item.skillId)?.ignores(item.path)
    );
  };
  const resolveLink = (entry: string) =>
    fs.realPath(entry).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
  const root = Effect.fn("Sync.skillRoot")(function* (skillId: string) {
    const info = identity(skillId);
    if (!info || !installed.has(info.agent)) return yield* failure("invalid_scope");
    const parents = roots(info.agent);
    const dangling: string[] = [];
    for (const dir of parents) {
      const entry = path.join(dir, info.name),
        st = yield* stat(entry);
      if (!st) continue;
      const link = st.type === "SymbolicLink";
      const folder = link ? yield* resolveLink(entry) : entry;
      if (folder === null) {
        // The same skill can live in another agent directory. A link skipped
        // before that directory's first backup never owned its files.
        if (
          !seen.has("skipped:" + entry) &&
          [...cache.values()].some(({ entry }) => entry.scopeId === skillScope(skillId))
        )
          return yield* failure("folder_missing");
        dangling.push(entry);
        continue;
      }
      if ((yield* stat(folder))?.type !== "Directory") return yield* failure("folder_missing");
      return { entry, folder, link, exists: true, dangling };
    }
    if (dangling.length) return null;
    const entry = path.join(parents[0]!, info.name);
    return { entry, folder: entry, link: false, exists: false, dangling };
  });
  const exclusion = Effect.fn("Sync.skillIgnore")(function* (folder: string) {
    const file = path.join(folder, ".gitignore"),
      rules = ignore();
    if ((yield* stat(file))?.type === "File") rules.add(yield* fs.readFileString(file));
    return rules;
  });
  const locate = Effect.fn("Sync.skillFile")(function* (item: SkillFile, deleting = false) {
    if (!allowed(item)) return yield* failure("invalid_scope");
    const target = yield* root(item.skillId);
    if (!target) return yield* failure("invalid_scope");
    // The scan allowed this path, but the current .gitignore no longer does.
    // Retry with a fresh manifest instead of reporting a failed skill.
    if ((yield* exclusion(target.folder)).ignores(item.path))
      return yield* failure("version_conflict");
    const file = yield* syncFilePath(fs, path, target.folder, item.path, deleting);
    return file ? { ...target, file } : null;
  });
  const contents = Effect.fn("Sync.skillContents")(function* (file: string) {
    const st = yield* stat(file);
    if (!st) return null;
    if (st.type !== "File" || Number(st.size) > SYNC_SKILL_MAX_BYTES)
      return yield* failure("invalid_scope");
    return Buffer.from(yield* fs.readFile(file)).toString("base64");
  });
  const read = (item: SkillFile, deleting = false) =>
    locate(item, deleting).pipe(
      Effect.flatMap((t) => (t ? contents(t.file) : Effect.succeed(null))),
    );
  const write = Effect.fn("Sync.writeSkill")(function* (
    item: SkillFile,
    text: string | null,
    expected: string | null,
    beforeRename: BeforeRename,
  ) {
    const target = yield* locate(item, text === null);
    if (!target) return yield* failure("version_conflict");
    const current = yield* contents(target.file);
    if (current !== expected) return yield* failure("version_conflict");
    if (text === current) return;
    if (text === null) {
      // SKILL.md is sent first for whole-skill removals. Never remove the link target.
      if (item.path !== "SKILL.md") return yield* fs.remove(target.file);
      const info = identity(item.skillId)!;
      const aliases: string[] = [];
      const original = yield* fs.realPath(target.folder);
      for (const agent of target.link ? [info.agent] : agents)
        for (const dir of roots(agent)) {
          const entry = path.join(dir, info.name);
          if (entry === target.entry) continue;
          const st = yield* stat(entry);
          if (!st) continue;
          const link = st.type === "SymbolicLink";
          const folder = link ? yield* resolveLink(entry) : entry;
          if (!folder || (agent !== info.agent && (!link || folder !== original))) continue;
          if (agent === info.agent && link && folder === original) aliases.push(entry);
          else if (
            st.type !== "File" &&
            (yield* stat(path.join(folder, "SKILL.md")))?.type === "File"
          )
            return yield* failure("write_failed");
        }
      for (const entry of aliases) yield* fs.remove(entry, { force: true });
      return yield* fs.remove(target.link ? target.entry : target.file, { force: true });
    }
    const bytes = Buffer.from(text, "base64");
    if (bytes.length > SYNC_SKILL_MAX_BYTES) return yield* failure("too_large");
    if (current === null)
      yield* prepareSyncParents(
        fs,
        path,
        target.folder,
        item.path,
        exclusion(target.folder).pipe(Effect.flatMap((matcher) => walk(target.folder, matcher))),
      );
    yield* fs.makeDirectory(path.dirname(target.file), { recursive: true });
    if (!target.exists) {
      const dir = path.dirname(target.entry);
      yield* rememberRoot(dir);
      yield* SubscriptionRef.update(watching, (paths) =>
        paths.includes(dir) ? paths : [...paths, dir],
      );
    }
    const tmp = target.file + "." + id() + ".tmp";
    // Keep local permissions on replacement. For a new file the protocol
    // has no mode, so only a shebang requests execution (subject to umask).
    const mode = current === null ? undefined : (yield* fs.lstat(target.file)).mode & 0o777;
    const script = bytes[0] === 0x23 && bytes[1] === 0x21;
    yield* fs
      .writeFile(tmp, bytes, { flag: "wx", mode: mode ?? (script ? 0o755 : undefined) })
      .pipe(
        Effect.andThen(mode === undefined ? Effect.void : fs.chmod(tmp, mode)),
        Effect.andThen(beforeRename(tmp)),
        Effect.andThen(fs.rename(tmp, target.file)),
        Effect.onError(() => fs.remove(tmp, { force: true }).pipe(Effect.ignore)),
      );
  });
  const walk = Effect.fn("Sync.scanSkill")(function* (
    folder: string,
    matcher: ReturnType<typeof ignore>,
  ) {
    const files: File[] = [],
      todo = [""];
    while (todo.length) {
      const prefix = todo.pop()!;
      for (const name of yield* fs.readDirectory(path.join(folder, prefix))) {
        if (forbidden(name) || name.endsWith(".tmp")) continue;
        const rel = prefix + name;
        const st = yield* fs.lstat(path.join(folder, rel));
        if (matcher.ignores(rel + (st.type === "Directory" ? "/" : ""))) continue;
        if (st.type === "SymbolicLink") matcher.add("/" + rel);
        if (st.type === "Directory") todo.push(rel + "/");
        if (st.type === "File")
          files.push({
            path: rel,
            size: Number(st.size),
            at: st.mtime._tag === "Some" ? st.mtime.value.toISOString() : yield* now,
          });
      }
    }
    return files;
  });
  const scan = Effect.fn("Sync.listSkills")(function* (
    group: Group | null,
    record: (
      scopeId: string,
      values: Snapshot[],
    ) => Effect.Effect<
      void,
      | import("@t3tools/contracts/vibebossSync").SyncError
      | import("effect/PlatformError").PlatformError
      | import("effect/sql/SqlError").SqlError
    >,
  ) {
    issues.clear();
    statuses.clear();
    installed.clear();
    ignored.clear();
    const available = (yield* providers).filter((p) => p.installed);
    const watches = new Set<string>(),
      catalog: Skill[] = [];
    const selected = !!group?.selection.skills;
    for (const agent of agents) {
      if (!available.some((p) => p.driver === drivers[agent])) {
        statuses.set("agent:" + agent, { scopeId: "agent:" + agent, status: "agent_missing" });
        continue;
      }
      const ids = new Set<string>();
      const listing = yield* Effect.result(
        Effect.gen(function* () {
          for (const dir of roots(agent)) {
            if (!(yield* stat(dir))) {
              if (selected && seen.has(dir)) return yield* failure("folder_missing");
              continue;
            }
            if (selected) watches.add(dir);
            for (const name of yield* fs.readDirectory(dir)) {
              const key = agent + ":" + name;
              const st = yield* stat(path.join(dir, name));
              if (identity(key) && (st?.type === "Directory" || st?.type === "SymbolicLink")) {
                ids.add(key);
                if (selected) yield* rememberRoot(dir);
              }
            }
          }
        }),
      );
      if (listing._tag === "Failure") {
        const scopeId = "agent:" + agent;
        const reason =
          problem(listing.failure).reason === "folder_missing" ? "folder_missing" : "read_failed";
        statuses.set(scopeId, { scopeId, status: reason });
        if (selected) issues.set(scopeId, { environmentId: local, reason });
        continue;
      }
      installed.add(agent);
      if (selected)
        for (const {
          entry: { item },
        } of cache.values())
          if (item.kind === "skill" && identity(item.skillId)?.agent === agent)
            ids.add(item.skillId);
      for (const skillId of ids) {
        const scopeId = skillScope(skillId),
          info = identity(skillId)!;
        const enabled = selected && !group.selection.excludedSkillIds.includes(skillId);
        const result = yield* Effect.result(
          Effect.gen(function* () {
            const target = yield* root(skillId);
            if (!target) {
              // No history and no usable location. Block both directions without
              // advertising a user-facing error or overwriting the dangling link.
              if (enabled) statuses.set(scopeId, { scopeId, status: "folder_missing" });
              return;
            }
            const matcher = yield* exclusion(target.folder);
            ignored.set(skillId, matcher);
            if (target.link && enabled) watches.add(target.folder);
            const marker = path.join(target.folder, "SKILL.md");
            const exists = (yield* stat(marker))?.type === "File";
            if (
              !exists &&
              !cache.has(itemKey({ item: { kind: "skill", skillId, path: "SKILL.md" } }))
            )
              return;
            const files = exists ? yield* walk(target.folder, matcher) : [];
            const sizeBytes = files.reduce((s, f) => s + f.size, 0);
            const overLimit = sizeBytes > SYNC_SKILL_MAX_BYTES;
            if (exists) {
              const description = overLimit
                ? ""
                : ((yield* fs.readFileString(marker))
                    .match(/^description:\s*(.+)$/mu)?.[1]
                    ?.trim() ?? "");
              catalog.push({
                skillId,
                ...info,
                description,
                environmentIds: [local],
                sizeBytes,
                overLimit,
              });
            }
            if (!enabled) return;
            if (overLimit) {
              issues.set(scopeId, {
                reason: "skill_too_large",
                skillId,
                environmentId: local,
                sizeBytes,
                limitBytes: SYNC_SKILL_MAX_BYTES,
              });
              statuses.set(scopeId, { scopeId, status: "skill_too_large", sizeBytes });
              return;
            }
            if (exists) {
              for (const link of target.dangling) yield* rememberRoot("skipped:" + link);
              const restored = "skipped:" + target.entry;
              if (seen.has(restored)) {
                yield* db`DELETE FROM vibeboss_sync_group WHERE key=${"skill-root:" + restored}`;
                seen.delete(restored);
              }
            }
            const values: Snapshot[] = [];
            for (const file of files) {
              const item = { kind: "skill" as const, skillId, path: file.path };
              const cached = cache.get(itemKey({ item }));
              if (
                cached?.modified === file.at &&
                cached.entry.sizeBytes === file.size &&
                cached.entry.digest &&
                cached.entry.scopeJoinId === generationFor(group, scopeId)
              ) {
                values.push({ item, text: null, at: file.at });
                continue;
              }
              const text = yield* read(item);
              if (text === null || Buffer.byteLength(text, "base64") !== file.size)
                return yield* failure("read_failed");
              values.push({ item, text, at: file.at });
            }
            yield* record(scopeId, values);
            statuses.set(scopeId, { scopeId, status: "ready", sizeBytes });
          }),
        );
        if (result._tag === "Failure" && enabled) {
          const reason = problem(result.failure).reason;
          issues.set(scopeId, {
            reason:
              reason === "folder_missing" || reason === "backup_failed" ? reason : "read_failed",
            skillId,
            environmentId: local,
          });
          statuses.set(scopeId, {
            scopeId,
            status: reason === "folder_missing" ? "folder_missing" : "read_failed",
          });
        }
      }
    }
    catalogs.set(local, catalog);
    const paths = [...watches].toSorted();
    if (json(paths) !== json(yield* SubscriptionRef.get(watching)))
      yield* SubscriptionRef.set(watching, paths);
  });
  return { catalogs, issues, statuses, changes, scan, allowed, read, write };
});
