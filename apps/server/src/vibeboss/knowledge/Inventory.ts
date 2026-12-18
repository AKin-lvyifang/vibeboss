// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- native file change stamps and nonpersistent watchers bound to the idle cache.
import * as NodeFS from "node:fs";

import { VIBE_BOSS_KNOWLEDGE_CACHE_MS, type VibeBossKnowledgeScanStatus } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import { GENERATED_DIR, INDEX_FILE, inGeneratedDirectory } from "../KnowledgeNaming.ts";

const FILE_BATCH = 32;
const WATCH_IDLE_MS = 60_000;
const MAX_CHANGES = 64;
const CACHE_FOLDERS = 4;

export interface ScannedFile {
  readonly path: string;
  readonly size: number;
  readonly modifiedAt: string;
  readonly stamp: string;
}

interface Inventory {
  readonly files: ReadonlyArray<ScannedFile>;
  readonly status: VibeBossKnowledgeScanStatus;
}

interface CacheEntry {
  readonly serial: ReturnType<typeof Semaphore.makeUnsafe>;
  snapshot?: Inventory;
  watcher?: NodeFS.FSWatcher;
  release?: ReturnType<typeof setTimeout>;
  changed: Set<string> | null;
  checkedAt: number;
  rootStamp: string;
  generation: number;
  scannedGeneration: number;
}

const inventoryCaches = new WeakMap<FileSystem.FileSystem, Map<string, CacheEntry>>();

const ignoredName = (name: string) => name.startsWith(".") || name.startsWith("~$");

function visiblePath(relative: string) {
  return (
    relative !== INDEX_FILE &&
    !inGeneratedDirectory(relative) &&
    !relative.split("/").some(ignoredName)
  );
}

// Effect's file info lacks ctime. A sync tool can replace equal-length text and restore mtime.
export const fileInfo = (absolute: string) =>
  Effect.tryPromise({
    try: () => NodeFS.promises.lstat(absolute, { bigint: true }),
    catch: (cause) =>
      (cause as NodeJS.ErrnoException).code === "ENOENT"
        ? ("missing" as const)
        : ("unavailable" as const),
  });

export function directoryStamp(info: FileSystem.File.Info) {
  return `${info.dev}:${Option.getOrElse(info.ino, () => 0n)}:${info.mode}:${Option.getOrUndefined(info.mtime)?.getTime()}`;
}

export function fileStamp(info: NodeFS.BigIntStats) {
  return `${info.dev}:${info.ino}:${info.size}:${info.mode}:${info.mtimeNs}:${info.ctimeNs}`;
}

function scannedFile(relative: string, info: NodeFS.BigIntStats): ScannedFile {
  return {
    path: relative,
    size: Number(info.size),
    modifiedAt: info.mtime.toISOString(),
    stamp: fileStamp(info),
  };
}

function cacheEntry(fs: FileSystem.FileSystem, folder: string): CacheEntry {
  let entries = inventoryCaches.get(fs);
  if (!entries) {
    entries = new Map();
    inventoryCaches.set(fs, entries);
  }
  const existing = entries.get(folder);
  const entry: CacheEntry = existing ?? {
    serial: Semaphore.makeUnsafe(1),
    changed: null,
    checkedAt: 0,
    rootStamp: "",
    generation: 0,
    scannedGeneration: -1,
  };
  entries.delete(folder);
  entries.set(folder, entry);
  const oldest = entries.keys().next().value;
  if (entries.size > CACHE_FOLDERS && oldest !== undefined) {
    const evicted = entries.get(oldest)!;
    clearTimeout(evicted.release);
    evicted.watcher?.close();
    entries.delete(oldest);
  }
  if (entry.release) entry.release.refresh();
  else {
    entry.release = setTimeout(() => {
      if (entries.get(folder) !== entry) return;
      entry.watcher?.close();
      entries.delete(folder);
    }, WATCH_IDLE_MS).unref();
  }
  return entry;
}

function ensureWatcher(folder: string, entry: CacheEntry) {
  if (entry.watcher) return;
  try {
    const watcher = NodeFS.watch(
      folder,
      { recursive: true, persistent: false },
      (event, filename) => {
        const relative = filename?.replaceAll("\\", "/");
        if (relative && !visiblePath(relative)) return;
        entry.generation++;
        // Rename events can cover whole subtrees. Only patch known files for unambiguous edits.
        if (relative && event === "change" && entry.changed && entry.changed.size < MAX_CHANGES)
          entry.changed.add(relative);
        else entry.changed = null;
      },
    );
    entry.watcher = watcher;
    watcher.on("error", () => {
      watcher.close();
      if (entry.watcher !== watcher) return;
      delete entry.watcher;
      entry.changed = null;
      entry.generation++;
    });
  } catch {
    // Periodic full reconciliation covers unavailable watchers and lost filesystem events.
  }
}

const scanFolder = Effect.fn("VibeBossKnowledge.scanFolder")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files: Array<ScannedFile> = [];
  const directories = [""];
  let status: VibeBossKnowledgeScanStatus = "complete";
  for (const relative of directories) {
    const dir = relative === "" ? folder : path.join(folder, ...relative.split("/"));
    const entries = yield* fs.readDirectoryEntries(dir).pipe(Effect.option);
    if (Option.isNone(entries)) {
      status = relative === "" ? "unavailable" : "partial";
      continue;
    }
    const candidates = entries.value.filter(
      (entry) =>
        !ignoredName(entry.name) &&
        (relative !== "" || entry.name !== INDEX_FILE) &&
        (entry.type === "File" || entry.type === "Unknown"),
    );
    for (const entry of entries.value) {
      if (entry.type === "Directory" && entry.name !== GENERATED_DIR && !ignoredName(entry.name)) {
        directories.push(relative === "" ? entry.name : `${relative}/${entry.name}`);
      }
    }
    for (let offset = 0; offset < candidates.length; offset += FILE_BATCH) {
      yield* Effect.forEach(
        candidates.slice(offset, offset + FILE_BATCH),
        (candidate) =>
          Effect.gen(function* () {
            const child = relative === "" ? candidate.name : `${relative}/${candidate.name}`;
            const info = yield* fileInfo(path.join(dir, candidate.name)).pipe(Effect.option);
            if (Option.isNone(info)) status = "partial";
            else if (info.value.isFile()) files.push(scannedFile(child, info.value));
            else if (info.value.isDirectory() && candidate.name !== GENERATED_DIR)
              directories.push(child);
          }),
        { concurrency: FILE_BATCH, discard: true },
      );
    }
  }
  return { files: files.sort((left, right) => left.path.localeCompare(right.path)), status };
});

export const scanInventory = Effect.fn("VibeBossKnowledge.scanInventory")(function* (
  folder: string,
  force = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const entry = cacheEntry(fs, folder);
  return yield* entry.serial.withPermits(1)(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const root = yield* fs.stat(folder).pipe(Effect.option);
      const rootStamp = Option.isSome(root) ? directoryStamp(root.value) : "";
      const snapshotMatches =
        !force &&
        entry.snapshot?.status === "complete" &&
        rootStamp !== "" &&
        entry.rootStamp === rootStamp &&
        now - entry.checkedAt < VIBE_BOSS_KNOWLEDGE_CACHE_MS;
      if (snapshotMatches && entry.snapshot) {
        if (entry.scannedGeneration === entry.generation)
          return { ...entry.snapshot, reused: true };
        if (entry.changed && entry.changed.size > 0) {
          const generation = entry.generation;
          const changed = entry.changed;
          const checked = yield* Effect.forEach(changed, (file) => verifyDocument(folder, file), {
            concurrency: FILE_BATCH,
          });
          const replacements = new Map(
            checked.flatMap((check) =>
              check.status === "found" ? [[check.file.path, check.file] as const] : [],
            ),
          );
          const files = entry.snapshot.files.map((old) => {
            const next = replacements.get(old.path);
            if (!next) return old;
            replacements.delete(old.path);
            return next;
          });
          if (
            generation === entry.generation &&
            checked.every((check) => check.status === "found") &&
            replacements.size === 0
          ) {
            entry.changed.clear();
            entry.scannedGeneration = generation;
            entry.snapshot = { files, status: "complete" };
            return { ...entry.snapshot, reused: true };
          }
        }
      }
      if (entry.rootStamp !== rootStamp && entry.watcher) {
        entry.watcher.close();
        delete entry.watcher;
      }
      ensureWatcher(folder, entry);
      let generation = entry.generation;
      entry.changed = new Set();
      let scanned = yield* scanFolder(folder);
      if (scanned.status === "complete" && generation !== entry.generation) {
        generation = entry.generation;
        entry.changed = new Set();
        scanned = yield* scanFolder(folder);
      }
      const status =
        scanned.status === "complete" && generation !== entry.generation
          ? "partial"
          : scanned.status;
      const snapshot: Inventory = { ...scanned, status };
      entry.snapshot = snapshot;
      entry.rootStamp = rootStamp;
      entry.checkedAt = now;
      entry.scannedGeneration = generation;
      return { ...snapshot, reused: false };
    }),
  );
});

export type FileCheck =
  | { readonly status: "found"; readonly file: ScannedFile; readonly absolute: string }
  | { readonly status: "missing" }
  | { readonly status: "unavailable" };

export const verifyDocument = Effect.fn("VibeBossKnowledge.verifyDocument")(function* (
  folder: string,
  relative: string,
): Effect.fn.Return<FileCheck, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parts = relative.split("/");
  if (
    !visiblePath(relative) ||
    parts.some(
      (part) => part === "" || part.includes("\0") || (path.sep === "\\" && /[\\:]/.test(part)),
    )
  ) {
    return { status: "missing" };
  }
  const root = yield* fs.realPath(folder).pipe(Effect.result);
  if (root._tag === "Failure") return { status: "unavailable" };
  const absolute = path.join(root.success, ...parts);
  const canonical = yield* fs.realPath(absolute).pipe(Effect.result);
  if (canonical._tag === "Failure") {
    return { status: canonical.failure.reason._tag === "NotFound" ? "missing" : "unavailable" };
  }
  if (canonical.success !== absolute) return { status: "missing" };
  const info = yield* fileInfo(absolute).pipe(Effect.result);
  if (info._tag === "Failure") {
    return { status: info.failure };
  }
  return info.success.isFile()
    ? { status: "found", file: scannedFile(relative, info.success), absolute }
    : { status: "missing" };
});
