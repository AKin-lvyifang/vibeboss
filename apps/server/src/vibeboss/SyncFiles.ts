import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import { CommandId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import { SyncError } from "@t3tools/contracts/vibebossSync";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../config.ts";
import * as Schema from "effect/Schema";
import type { BeforeRename } from "./RulesVersions.ts";
import { id as identifier } from "./SyncStore.ts";
import type * as Projects from "../project/ProjectService.ts";
import * as Memory from "./ProjectMemory.ts";
import type { Entry, Project } from "./SyncModel.ts";

export type ProjectSource = Pick<
  Projects.ProjectService["Service"],
  "getById" | "listPage" | "update"
>;
export const failure = (reason: SyncError["reason"]) => new SyncError({ reason });
const isSyncError = Schema.is(SyncError);
const isFileError = Schema.is(VibeBossError);
export const problem = (error: unknown, reason: SyncError["reason"] = "read_failed") =>
  isSyncError(error)
    ? error
    : isFileError(error) && isSyncError(error.cause)
      ? error.cause
      : failure(reason);

// Re-read through the same path checks after staging, immediately before rename.
export const verifyTarget = <E>(read: Effect.Effect<string | null, E>, expected: string | null) =>
  read.pipe(
    Effect.mapError((e) => problem(e)),
    Effect.flatMap((actual) =>
      actual === expected ? Effect.void : Effect.fail(failure("version_conflict")),
    ),
  );

const statOptional = (fs: FileSystem.FileSystem, file: string) =>
  fs.lstat(file).pipe(
    Effect.catchIf(
      (e) => e.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
  );

// A deletion names one exact file. On a case-insensitive volume lstat alone
// can find a different file, so also check the spelling of each directory entry.
export const syncFilePath = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  folder: string,
  relative: string,
  deleting: boolean,
) {
  const segments = relative.split("/");
  let file = folder;
  for (const [idx, segment] of segments.entries()) {
    const parent = file;
    file = path.join(parent, segment);
    const st = yield* statOptional(fs, file);
    if (!st) {
      if (deleting) return null;
      continue;
    }
    if (st.type !== "File" && st.type !== "Directory") return yield* failure("invalid_scope");
    if (st.type !== (idx === segments.length - 1 ? "File" : "Directory")) {
      if (deleting) return null;
      return yield* failure("invalid_scope");
    }
    if (deleting && !(yield* fs.readDirectory(parent)).includes(segment)) return null;
  }
  return file;
});

// A case-only move can leave the old directory behind, including ignored
// files. Rename it in place only after all managed files have moved out.
export const prepareSyncParents = Effect.fnUntraced(function* <E>(
  fs: FileSystem.FileSystem,
  path: Path.Path,
  folder: string,
  relative: string,
  managed: Effect.Effect<ReadonlyArray<{ path: string }>, E>,
) {
  const segments = relative.split("/").slice(0, -1);
  let parent = folder;
  for (const [index, segment] of segments.entries()) {
    const next = path.join(parent, segment);
    const st = yield* statOptional(fs, next);
    if (!st) return;
    if (st.type !== "Directory") return yield* failure("invalid_scope");
    const names = yield* fs.readDirectory(parent);
    if (!names.includes(segment)) {
      const actual = names.find((name) => name.toLowerCase() === segment.toLowerCase());
      if (!actual) return yield* failure("invalid_scope");
      const prefix = [...segments.slice(0, index), actual].join("/") + "/";
      if ((yield* managed).some((file) => file.path.startsWith(prefix)))
        return yield* failure("invalid_scope");
      yield* fs.rename(path.join(parent, actual), next);
    }
    parent = next;
  }
});

export const makeFiles = Effect.fn("Sync.files")(function* (
  local: EnvironmentId,
  projects: ProjectSource,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  const root = Effect.fn("Sync.root")(function* (id: ProjectId) {
    if (isSuperAgent({ projectId: id })) return yield* failure("invalid_scope");
    const current = Option.getOrUndefined(yield* projects.getById(id));
    if (
      !current ||
      current.archivedAt ||
      current.deletedAt ||
      !path.isAbsolute(current.workspaceRoot)
    )
      return yield* failure("folder_missing");
    const stat = yield* fs
      .lstat(current.workspaceRoot)
      .pipe(
        Effect.mapError((e) =>
          failure(e.reason._tag === "NotFound" ? "folder_missing" : "read_failed"),
        ),
      );
    if (stat.type !== "Directory") return yield* failure("folder_missing");
    return current.workspaceRoot;
  });
  const locate = Effect.fn("Sync.locate")(function* (id: ProjectId, seen: boolean) {
    const dir = yield* root(id);
    const folder = path.join(dir, Memory.MEMORY_FOLDER);
    const info = yield* fs.lstat(folder).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    if (!info && seen) return yield* failure("folder_missing");
    if (info && info.type !== "Directory") return yield* failure("read_failed");
    return { dir, folder, exists: !!info };
  });
  const list = Effect.gen(function* () {
    const out: Project[] = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: Effect.Success<ReturnType<ProjectSource["listPage"]>> = yield* projects.listPage({
        cursor,
        limit: 100,
      });
      for (const project of page.projects) {
        if (isSuperAgent({ projectId: project.id }) || project.deletedAt || project.archivedAt)
          continue;
        const identity = project.repositoryIdentity;
        const relative = identity?.rootPath
          ? path.relative(identity.rootPath, project.workspaceRoot)
          : null;
        const repositoryKey = identity ? repositoryGroupingKeyOf(identity) : null;
        out.push({
          environmentId: local,
          projectId: project.id,
          title: project.title,
          displayPath: path.basename(project.workspaceRoot),
          ...(repositoryKey &&
          relative !== null &&
          relative !== ".." &&
          !relative.startsWith(".." + path.sep) &&
          !path.isAbsolute(relative)
            ? {
                repositoryKey: Memory.hashOf(repositoryKey),
                repositoryFolder: Memory.hashOf(relative.split(path.sep).join("/")),
              }
            : {}),
        });
      }
      cursor = page.nextCursor;
    }
    return out;
  });
  const rename = Effect.fn("Sync.rename")(function* (id: ProjectId, title: string) {
    if (isSuperAgent({ projectId: id })) return yield* failure("invalid_scope");
    const current = Option.getOrUndefined(yield* projects.getById(id));
    if (current && !current.archivedAt && !current.deletedAt && current.title !== title)
      yield* projects.update({
        projectId: id,
        commandId: CommandId.make(identifier()),
        title,
      });
  });
  const listFiles = Effect.fn("Sync.listFiles")(function* (dir: string) {
    return yield* Memory.listFiles(dir, true).pipe(Effect.provide(env));
  });
  const read = Effect.fn("Sync.readFile")(function* (
    folder: string,
    file: string,
    deleting = false,
  ) {
    const known = Memory.classifyPath(file);
    if (typeof known === "string" || known.path !== file) return yield* failure("invalid_scope");
    if (deleting && !(yield* syncFilePath(fs, path, folder, file, true))) return null;
    return yield* Memory.readOptional(folder, file).pipe(Effect.provide(env));
  });
  // Read the actual timestamp before publishing the file. A later stat could
  // cache the time of a user's subsequent edit against the received digest.
  const fileTime = (milliseconds: number) => {
    let modified: string | null = null;
    const beforeRename = Effect.fnUntraced(function* (tmp: string) {
      // utimes truncates fractional microseconds. Stay inside the requested millisecond.
      const seconds = milliseconds / 1000 + 0.000001;
      yield* fs.utimes(tmp, seconds, seconds);
      const time = (yield* fs.stat(tmp)).mtime;
      if (time._tag === "Some") modified = time.value.toISOString();
    });
    return {
      beforeRename,
      get modified() {
        return modified;
      },
    };
  };
  const write = Effect.fn("Sync.write")(function* (input: {
    id: ProjectId;
    seen: boolean;
    entry: Entry;
    expected: string | null;
    text: string | null;
    source: string;
    beforeRename: BeforeRename;
  }) {
    const { entry, text } = input;
    if (entry.item.kind !== "projectMemory") return yield* failure("invalid_scope");
    const location = yield* locate(input.id, input.seen);
    const current = yield* read(location.folder, entry.item.path, text === null);
    if ((current === null ? null : Memory.hashOf(current)) !== input.expected)
      return yield* failure("version_conflict");
    if (current === null && text !== null)
      yield* prepareSyncParents(
        fs,
        path,
        location.folder,
        entry.item.path,
        listFiles(location.folder),
      );
    if (current !== text)
      yield* Memory.applyChangeLocked(location.dir, {
        author: "system",
        summary: entry.item.path,
        source: "同步 · " + input.source,
        files: [
          {
            path: entry.item.path,
            content: text,
            expected: current,
            beforeRename: input.beforeRename,
          },
        ],
      }).pipe(
        Effect.provide(env),
        Effect.mapError((e) => problem(e, "write_failed")),
      );
    return location.exists || text !== null;
  });
  const watch = (dir: string, exists: boolean) =>
    Stream.merge(
      fs.watch(dir).pipe(Stream.filter((e) => path.basename(e.path) === Memory.MEMORY_FOLDER)),
      exists
        ? fs
            .watch(path.join(dir, Memory.MEMORY_FOLDER), { recursive: true })
            .pipe(Stream.filter((e) => !e.path.endsWith(".tmp")))
        : Stream.empty,
    );
  return { list, rename, root, locate, listFiles, read, write, fileTime, watch };
});
