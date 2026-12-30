import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import type { ProjectTrackedFolder } from "@t3tools/contracts/project";
import type {
  ThreadHandoffSummary,
  ThreadHandoffProjectChoice,
  ThreadHandoffOption,
} from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { ProjectListRow } from "../mcp/toolkits/project/tools.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { projectFolders } from "../workspace/WorkspaceFolders.ts";

export type MoveRepository = ThreadHandoffSummary["repositories"][number] & {
  readonly key: string | null;
  readonly root: boolean;
};

const countChanges = (output: string | null) => {
  if (output === null) return null;
  const rows = output.split("\0");
  let count = 0;
  for (let i = 0; i < rows.length - 1; i++) {
    count++;
    if (/[RC]/.test(rows[i]!.slice(0, 2))) i++;
  }
  return count;
};

export const makeMoveRepositories = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* VcsProcess.VcsProcess;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const real = (cwd: string) => fs.realPath(cwd).pipe(Effect.orElseSucceed(() => null));
  const git = (cwd: string, ...args: string[]) =>
    processes
      .run({
        operation: "ThreadHandoff.inspect",
        command: "git",
        cwd,
        args: ["--no-optional-locks", ...args],
      })
      .pipe(
        Effect.map((result) => (result.stdoutTruncated ? null : result.stdout)),
        Effect.orElseSucceed(() => null),
      );
  const isRoot = Effect.fnUntraced(function* (cwd: string) {
    const top = yield* git(cwd, "rev-parse", "--show-toplevel");
    return top !== null && (yield* real(top.trimEnd())) === cwd;
  });
  return Effect.fn("MoveRepositories.inspect")(function* (input: {
    workspaceRoot: string;
    trackedFolders?: readonly ProjectTrackedFolder[] | undefined;
    taskFolders?: readonly { path: string; name: string }[] | undefined;
    sending?: boolean;
  }) {
    const root = yield* real(input.workspaceRoot);
    if (!root) return [];
    const own = yield* isRoot(root);
    // Keep deeper and manually tracked repositories for the inventory only.
    const folders =
      input.taskFolders ??
      (own && !input.sending
        ? []
        : yield* projectFolders({
            workspaceRoot: input.workspaceRoot,
            trackedFolders: input.trackedFolders ?? [],
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          ));
    const candidates = new Map<string, string>();
    if (own) candidates.set(root, path.basename(root));
    for (const folder of folders) {
      const cwd = yield* real(folder.path);
      if (!cwd || candidates.has(cwd) || (!input.sending && path.dirname(cwd) !== root)) continue;
      if (yield* isRoot(cwd)) candidates.set(cwd, folder.name);
    }
    return yield* Effect.forEach(
      [...candidates],
      ([cwd, name]) =>
        Effect.gen(function* () {
          const selectable =
            (own ? cwd === root : path.dirname(cwd) === root) &&
            (yield* git(cwd, "rev-parse", "--verify", "HEAD^{commit}")) !== null;
          const identity = selectable
            ? yield* identities
                .resolve(cwd, { refresh: true })
                .pipe(Effect.orElseSucceed(() => null))
            : null;
          const changes = input.sending
            ? yield* git(cwd, "status", "--porcelain=v1", "-z", "--untracked-files=all")
            : null;
          const ahead = input.sending
            ? yield* git(cwd, "rev-list", "--count", "HEAD", "--not", "--remotes")
            : null;
          return {
            path: cwd,
            name,
            selectable,
            root: cwd === root,
            key: identity ? repositoryGroupingKeyOf(identity) : null,
            uncommitted: countChanges(changes),
            unpushed: ahead === null ? null : Number(ahead.trim()),
          } satisfies MoveRepository;
        }),
      { concurrency: 3 },
    );
  });
});

export const repositoryInventory = (repositories: readonly MoveRepository[]) =>
  repositories.map(({ key: _key, root: _root, ...row }) => row);
export const projectChoice = ({
  id,
  title,
  workspaceRoot,
}: ProjectListRow): ThreadHandoffProjectChoice => ({ id, title, workspaceRoot });

export function matchRepository(
  source: MoveRepository,
  rows: readonly ProjectListRow[],
  legacy: boolean,
) {
  let ambiguous = false;
  const matches = rows.filter((row) => {
    if (!source.key) return false;
    if (legacy)
      return (
        row.repositoryIdentity && repositoryGroupingKeyOf(row.repositoryIdentity) === source.key
      );
    const count = row.handoffRepositories?.filter((repo) => repo.key === source.key).length ?? 0;
    if (count > 1) ambiguous = true;
    return count === 1;
  });
  const active = matches.filter((row) => row.archivedAt == null);
  const projects = (active.length ? active : matches).map(projectChoice);
  const reasonCode = ambiguous
    ? ("ambiguous" as const)
    : legacy
      ? ("update_required" as const)
      : ("no_match" as const);
  return {
    repositoryPath: source.path,
    projects,
    ...(projects.length ? {} : { reasonCode }),
  } satisfies NonNullable<ThreadHandoffOption["repositoryMatches"]>[number];
}
