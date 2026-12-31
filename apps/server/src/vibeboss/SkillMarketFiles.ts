import { MarketTargetKind as Kind } from "@t3tools/contracts/vibeboss";
import {
  MarketDigest,
  MarketError,
  MarketId,
  type MarketInstallState,
} from "@t3tools/contracts/vibebossMarket";
import { SYNC_SKILL_MAX_BYTES } from "@t3tools/contracts/vibebossSync";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import { syncFilePath } from "./SyncFiles.ts";
import * as Policy from "./CommunityPolicy.ts";
import { id, json, now } from "./SyncStore.ts";
import { homes } from "./VibeBossCapabilities.ts";

const MARKER = ".vibeboss-builtin.json";
const MAIN = "SKILL.md";
const bad = new MarketError({ reason: "bad_package" });
const failed = new MarketError({ reason: "write_failed" });
const Marker = Schema.Struct({
  id: MarketId,
  listing: Schema.optionalKey(MarketId),
  listingDigest: Schema.optionalKey(MarketDigest),
  version: Schema.optionalKey(Schema.String),
  displayVersion: Schema.optionalKey(Schema.String),
  sha256: Schema.optionalKey(MarketDigest),
  files: Schema.optionalKey(Schema.Record(Schema.String, MarketDigest)),
});
type Marker = typeof Marker.Type;
const decodeDisabled = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ disabledReason: Schema.String, disabledBackupPath: Schema.String }),
  ),
);
const targetOf = (marker: Marker): Policy.Target | undefined => {
  const digest = marker.listingDigest ?? marker.sha256;
  if (!marker.listing || !digest || !marker.files?.["SKILL.md"]) return undefined;
  return {
    item: "skill:" + marker.listing,
    version: marker.displayVersion ?? marker.version ?? "",
    digest,
  };
};
const decodeMarker = Schema.decodeUnknownOption(Schema.fromJsonString(Marker));
const isBatch = Schema.is(Schema.String.check(Schema.isUUID(4)));
const decodePending = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const validId = Schema.is(MarketId);
const stamp = (at: string) => at.replaceAll(":", "-");
export const validPath = (relative: string) =>
  relative
    .split("/")
    .every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        !/[\\:<>|"?*]|[. ]$/u.test(part) &&
        !part.includes("\0") &&
        !part.endsWith(".tmp") &&
        part.toLowerCase() !== MARKER &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part),
    );
export interface Member {
  folder: string;
  sha256?: string;
  listingDigest?: string;
  legacyVersion?: string;
  displayVersion?: string;
  version?: string;
}
export interface Package extends Member {
  files: ReadonlyMap<string, Uint8Array>;
}
type Location = {
  dir: string;
  index: number;
  marker: Marker | null;
  state: MarketInstallState["state"];
};
type Write = { file: string; bytes: Uint8Array; mode?: number };
const ownedBy = (marker: Marker, listing: string) =>
  marker.listing !== undefined
    ? marker.listing === listing
    : marker.id === listing ||
      (listing === "lark" && marker.id.startsWith("lark-")) ||
      (listing === "Fdesign" &&
        [
          "Fdesign-build",
          "Fdesign-explore",
          "Fdesign-review",
          "Fdesign-demo",
          "Fdesign-style",
        ].includes(marker.id));

export const make = Effect.gen(function* () {
  const policy = yield* Policy.Runtime;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const config = yield* ServerConfig.ServerConfig;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const roots = yield* Effect.cached(
    homes.pipe(
      Effect.map(({ home, skillDirs, previewOnly }) => {
        const suffix = env.HERMES_DATA_DIR_SUFFIX ?? "";
        const hermes =
          platform === "win32"
            ? path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "hermes" + suffix)
            : path.join(home, ".hermes" + suffix);
        const skills = (base: string) => [path.join(expandHomePath(base, home), "skills")];
        const dirs = {
          ...skillDirs,
          hermes: skills(env.HERMES_HOME?.trim() || hermes),
          trae: skills(path.join(home, ".trae")),
          bob: skills(path.join(home, ".bob")),
          "cortex-code": skills(path.join(home, ".snowflake", "cortex")),
          harn: skills(path.join(home, ".harn")),
          kimchi: skills(
            env.KIMCHI_CODING_AGENT_DIR?.trim() || path.join(home, ".config", "kimchi", "harness"),
          ),
          "minion-code": skills(path.join(home, ".minion")),
          sigit: skills(env.SIGIT_CONFIG_DIR?.trim() || path.join(home, ".config", "sigit")),
          stakpak: skills(path.join(home, ".stakpak")),
        } satisfies Record<Kind, string[]>;
        if (previewOnly) {
          for (const kind of Kind.literals) {
            if (!Object.hasOwn(skillDirs, kind))
              dirs[kind] = [path.join(config.stateDir, "vibeboss", "preview", kind, "skills")];
          }
        }
        return dirs;
      }),
      Effect.mapError(() => failed),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ServerConfig.ServerConfig, config),
    ),
  );
  const backup = (kind: Kind, folder: string) =>
    path.join(config.stateDir, "vibeboss", "backups", "skills", kind, folder);
  const hash = (bytes: Uint8Array) => digest.digestHex(Digest.sha256, bytes);
  const stat = (file: string) =>
    fs.lstat(file).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
  const names = (dir: string) =>
    fs.readDirectory(dir).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
    );
  const pending = path.join(config.stateDir, "vibeboss", "market", "pending");
  const recovery = yield* Effect.gen(function* () {
    for (const batch of yield* names(pending)) {
      if (!isBatch(batch)) continue;
      const log = path.join(pending, batch);
      if ((yield* stat(log))?.type !== "File") continue;
      const paths = decodePending(yield* fs.readFileString(log));
      if (Option.isSome(paths)) {
        const bases = [
          ...Object.values(yield* roots).flat(),
          path.join(config.stateDir, "vibeboss", "backups", "skills"),
        ];
        for (const file of paths.value) {
          if (path.basename(file) !== batch + ".tmp") continue;
          const base = bases.find((b) => file.startsWith(path.resolve(b) + path.sep));
          if (!base || path.resolve(file) !== file) continue;
          const relative = path.relative(base, file).split(path.sep).join("/");
          yield* Effect.gen(function* () {
            if ((yield* stat(base))?.type !== "Directory") return;
            const safe = yield* syncFilePath(fs, path, base, relative, false);
            if (safe === file && (yield* stat(file))?.type === "File") yield* fs.remove(file);
          }).pipe(Effect.ignore);
        }
      }
      yield* fs.remove(log, { force: true }).pipe(Effect.ignore);
    }
  }).pipe(Effect.ignore, Effect.forkScoped);
  const temporary = (file: string, batch: string) => path.join(path.dirname(file), batch + ".tmp");
  const atomic = Effect.fn("SkillMarket.writeFile")(function* (
    { file, bytes, mode }: Write,
    batch = id(),
  ) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    const temp = temporary(file, batch);
    const executable = bytes[0] === 35 && bytes[1] === 33;
    yield* fs
      .writeFile(temp, bytes, { flag: "wx", mode: mode ?? (executable ? 0o755 : undefined) })
      .pipe(
        Effect.andThen(mode === undefined ? Effect.void : fs.chmod(temp, mode)),
        Effect.andThen(fs.rename(temp, file)),
        Effect.onError(() => fs.remove(temp, { force: true }).pipe(Effect.ignore)),
      );
  });
  const markerIn = Effect.fn("SkillMarket.marker")(function* (dir: string, folder: string) {
    const file = path.join(dir, MARKER);
    if ((yield* stat(file))?.type !== "File") return null;
    const marker = Option.getOrNull(decodeMarker(yield* fs.readFileString(file)));
    return marker && marker.id === folder && (marker.version !== undefined || marker.sha256)
      ? marker
      : null;
  });
  const empty = Effect.fn("SkillMarket.empty")(function* (dir: string) {
    const queue = [dir];
    while (queue.length) {
      const parent = queue.pop()!;
      for (const name of yield* fs.readDirectory(parent)) {
        if (name === ".DS_Store" || name === "__pycache__" || name.endsWith(".tmp")) continue;
        const child = path.join(parent, name);
        if ((yield* stat(child))?.type !== "Directory") return false;
        queue.push(child);
      }
    }
    return true;
  });
  const locate = Effect.fn("SkillMarket.locate")(function* (
    kind: Kind,
    listing: string,
    member: Member,
  ) {
    const { folder } = member;
    if (!validId(folder) || !validPath(folder)) return yield* bad;
    const dirs = (yield* roots)[kind];
    for (const [index, parent] of dirs.entries()) {
      const dir = path.join(parent, folder);
      const info = yield* stat(dir);
      if (!info) continue;
      const own: Location = { dir, index, marker: null, state: "own" };
      if (info.type !== "Directory" || (yield* stat(parent))?.type !== "Directory") return own;
      const marker = yield* markerIn(dir, folder);
      if (!marker) {
        if (yield* empty(dir)) continue;
        return own;
      }
      if (!ownedBy(marker, listing)) return own;
      const main = yield* stat(path.join(dir, MAIN));
      const matches =
        member.sha256 !== undefined
          ? marker.sha256 === member.sha256 ||
            (member.legacyVersion !== undefined && marker.version === member.legacyVersion)
          : member.version === undefined || member.version === marker.version;
      const state: Location["state"] = !main
        ? "missing"
        : main.type === "File" && matches
          ? "installed"
          : "outdated";
      return { dir, index, marker, state };
    }
    return { dir: path.join(dirs[0]!, folder), index: 0, marker: null, state: "missing" as const };
  });
  const originals = Effect.fn("SkillMarket.originals")(function* (
    kind: Kind,
    listing: string,
    members: readonly Member[],
    at?: string,
  ) {
    const found = new Map(members.map((m) => [m.folder, m]));
    const dirs = at ? [path.dirname(backup(kind, listing))] : (yield* roots)[kind];
    for (const parent of dirs)
      for (const folder of yield* names(parent)) {
        if (found.has(folder) || !validId(folder) || !validPath(folder)) continue;
        if (listing === "lark" && !folder.startsWith("lark-")) continue;
        const dir = path.join(parent, folder);
        if ((yield* stat(dir))?.type !== "Directory") continue;
        const paths = at
          ? (yield* names(dir))
              .filter((n) => n.startsWith(stamp(at) + "-"))
              .map((n) => path.join(dir, n))
          : [dir];
        for (const original of paths) {
          const marker = yield* markerIn(original, folder);
          if (marker && ownedBy(marker, listing)) found.set(folder, { folder });
        }
      }
    return [...found.values()];
  });
  const restorations = Effect.fn("SkillMarket.restoreData")(function* (
    kind: Kind,
    target: string,
    pkg: Package,
  ) {
    const root = backup(kind, pkg.folder);
    const latest = (yield* names(root))
      .filter((name) => /Z-\d+$/u.test(name))
      .sort()
      .at(-1);
    const writes: Write[] = [];
    if (!latest) return writes;
    const original = path.join(root, latest);
    const marker = yield* markerIn(original, pkg.folder);
    if (!marker) return writes;
    const queue = [""];
    while (queue.length) {
      const prefix = queue.pop()!;
      for (const name of yield* fs.readDirectory(path.join(original, prefix))) {
        const relative = prefix + name;
        if (
          relative === MARKER ||
          pkg.files.has(relative) ||
          Object.hasOwn(marker.files ?? {}, relative)
        )
          continue;
        const file = path.join(original, relative);
        const st = yield* fs.lstat(file);
        if (st.type === "Directory") {
          queue.push(relative + "/");
          continue;
        }
        if (
          st.type !== "File" ||
          name.endsWith(".tmp") ||
          name === ".DS_Store" ||
          relative.includes("__pycache__/")
        )
          continue;
        const dest = yield* syncFilePath(fs, path, target, relative, false);
        if (dest && !(yield* stat(dest)))
          writes.push({ file: dest, bytes: yield* fs.readFile(file), mode: st.mode & 0o777 });
      }
    }
    return writes;
  });
  const plan = Effect.fn("SkillMarket.plan")(function* (
    kind: Kind,
    listing: string,
    pkg: Package,
    at: string,
  ) {
    const current = yield* locate(kind, listing, pkg);
    if (current.state === "own" || current.state === "installed") return null;
    const { dir, marker } = current;
    const fresh = current.state === "missing";
    const parent = yield* stat(path.dirname(dir));
    if (parent && parent.type !== "Directory") return yield* failed;
    const hashes: Record<string, string> = Object.create(null);
    const writes: Write[] = [],
      saved: Write[] = [],
      deletes: string[] = [];
    const restore = fresh ? yield* restorations(kind, dir, pkg) : [];
    const backupPath = path.join(backup(kind, listing), stamp(at));
    const previous = marker?.files ?? {};
    const paths = new Set([...Object.keys(previous), ...pkg.files.keys()]);
    let size = 0;
    for (const relative of paths) {
      if (!validPath(relative)) return yield* failed;
      const file = yield* syncFilePath(fs, path, dir, relative, false);
      if (!file) return yield* failed;
      const old = Object.hasOwn(previous, relative) ? previous[relative] : undefined;
      const bytes = pkg.files.get(relative);
      const info = yield* stat(file);
      if (bytes) {
        size += bytes.length;
        hashes[relative] = yield* hash(bytes);
      }
      if (!info) {
        if (bytes) writes.push({ file, bytes });
        continue;
      }
      const local = yield* fs.readFile(file);
      const actual = yield* hash(local);
      if (!bytes) {
        if (
          actual === old &&
          (yield* fs.readDirectory(path.dirname(file))).includes(path.basename(file))
        )
          deletes.push(file);
        continue;
      }
      if (actual === hashes[relative] || (actual !== old && old === hashes[relative])) continue;
      const mode = info.mode & 0o777;
      if (actual !== old)
        saved.push({
          file: path.join(backupPath, ...(listing === pkg.folder ? [] : [pkg.folder]), relative),
          bytes: local,
          mode,
        });
      writes.push({ file, bytes, mode });
    }
    const markerBytes = Buffer.from(
      json({
        id: pkg.folder,
        listing,
        listingDigest: pkg.listingDigest,
        sha256: pkg.sha256,
        version: pkg.version,
        displayVersion: pkg.displayVersion,
        files: hashes,
      }) + "\n",
    );
    if (markerBytes.length + size > SYNC_SKILL_MAX_BYTES) return yield* bad;
    const mark = { file: path.join(dir, MARKER), bytes: markerBytes };
    const batch = id();
    const log = path.join(pending, batch);
    // Writes are sequential, so one temporary path per destination directory is enough.
    const write = (entry: Write) => atomic(entry, batch);
    return {
      backupPath,
      saved,
      apply: Effect.gen(function* () {
        yield* Fiber.join(recovery);
        const temps = new Set(
          [mark, ...saved, ...restore, ...writes].map((w) => temporary(w.file, batch)),
        );
        yield* fs.makeDirectory(pending, { recursive: true });
        yield* fs.writeFileString(log, json([...temps]), { flag: "wx", mode: 0o600 });
        if (fresh) yield* write(mark);
        for (const entry of saved) yield* write(entry);
        for (const entry of restore) yield* write(entry);
        for (const file of deletes) yield* fs.remove(file);
        const main = path.join(dir, MAIN);
        for (const entry of writes) if (entry.file !== main) yield* write(entry);
        const body = writes.find((entry) => entry.file === main);
        if (body) yield* write(body);
        if (!fresh) yield* write(mark);
      }).pipe(Effect.ensuring(fs.remove(log, { force: true }).pipe(Effect.ignore))),
    };
  });
  const remove = Effect.fn("SkillMarket.remove")(function* (
    kind: Kind,
    listing: string,
    member: Member,
    at: string,
  ) {
    const current = yield* locate(kind, listing, member);
    if (!current.marker) return false;
    const root = backup(kind, member.folder);
    yield* fs.makeDirectory(root, { recursive: true });
    yield* fs.rename(current.dir, path.join(root, stamp(at) + "-" + current.index));
    return true;
  });
  const undo = Effect.fn("SkillMarket.undoRemove")(function* (
    kind: Kind,
    listing: string,
    member: Member,
    at: string,
  ) {
    const dirs = (yield* roots)[kind];
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(at)) return yield* failed;
    for (const dir of dirs) if (yield* stat(path.join(dir, member.folder))) return false;
    for (const [index, dir] of dirs.entries()) {
      const original = path.join(backup(kind, member.folder), stamp(at) + "-" + index);
      if ((yield* stat(original))?.type !== "Directory") continue;
      const marker = yield* markerIn(original, member.folder);
      if (!marker || !ownedBy(marker, listing)) continue;
      const target = targetOf(marker);
      if (policy && target && (yield* policy.lookup(target)).entry?.action === "disable")
        return yield* failed;
      const parent = yield* stat(dir);
      if (parent && parent.type !== "Directory") return yield* failed;
      yield* fs.makeDirectory(dir, { recursive: true });
      yield* fs.rename(original, path.join(dir, member.folder));
      return true;
    }
    return false;
  });
  const noticePath = (kind: Kind, listing: string) =>
    path.join(config.stateDir, "vibeboss", "community", "disabled", kind, listing + ".json");
  const notice = Effect.fn("SkillMarket.disabledNotice")(function* (kind: Kind, listing: string) {
    if (!validId(listing)) return undefined;
    const text = yield* fs
      .readFileString(noticePath(kind, listing))
      .pipe(Effect.orElseSucceed(() => ""));
    return Option.getOrUndefined(decodeDisabled(text));
  });
  const inventory = Effect.fn("SkillMarket.inventory")(function* () {
    const entries = [];
    const locations = yield* roots;
    for (const kind of Kind.literals) {
      const seen = new Set<string>();
      for (const [index, parent] of locations[kind].entries()) {
        if ((yield* stat(parent))?.type !== "Directory") continue;
        for (const folder of yield* names(parent)) {
          if (!validId(folder) || seen.has(folder) || !validPath(folder)) continue;
          const dir = path.join(parent, folder);
          if ((yield* stat(dir))?.type !== "Directory") continue;
          const marker = yield* markerIn(dir, folder).pipe(Effect.orElseSucceed(() => null));
          if (!marker) continue;
          const target = targetOf(marker);
          if (!target || !marker.listing) continue;
          seen.add(folder);
          entries.push({ kind, dir, folder, index, listing: marker.listing, target });
        }
      }
    }
    return entries;
  });
  const enforce = Effect.fn("SkillMarket.enforce")(function* (
    snapshot: import("@t3tools/contracts/vibebossCommunity").CommunityPolicySnapshot,
  ) {
    const affected = new Set<Kind>();
    if (!policy) return affected;
    const at = yield* now;
    const items = yield* inventory();
    let live = items.length;
    for (const { kind, folder, listing, dir, index, target } of items) {
      yield* policy.rememberDownload(target.item);
      const match = Policy.restriction(snapshot, target);
      if (match?.action !== "disable") continue;
      const moved = yield* Effect.gen(function* () {
        const current = yield* locate(kind, listing, { folder });
        if (
          current.dir !== dir ||
          !current.marker ||
          targetOf(current.marker)?.digest !== target.digest
        )
          return false;
        const root = backup(kind, folder);
        const dest = path.join(root, stamp(at) + "-" + index);
        yield* fs.makeDirectory(root, { recursive: true });
        yield* fs.rename(dir, dest);
        const info = {
          disabledReason: match.reason,
          disabledBackupPath: folder === listing ? dest : path.dirname(root),
        };
        yield* atomic({
          file: noticePath(kind, listing),
          bytes: Buffer.from(json(info)),
          mode: 0o600,
        });
        return true;
      }).pipe(Effect.orElseSucceed(() => false));
      if (moved) {
        live--;
        affected.add(kind);
      }
    }
    yield* policy.setManaged("skill", live > 0);
    return affected;
  });
  return { locate, originals, plan, remove, undo, enforce, notice, inventory };
});
