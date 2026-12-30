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
  const topLevel = Effect.fnUntraced(function* (cwd: string) {
    const top = yield* git(cwd, "rev-parse", "--show-toplevel");
    return top === null ? null : yield* real(top.trimEnd());
  });
  return Effect.fn("MoveRepositories.inspect")(function* (input: {
    workspaceRoot: string;
    trackedFolders?: readonly ProjectTrackedFolder[] | undefined;
    taskFolders?: readonly { path: string; name: string }[] | undefined;
    sending?: boolean;
  }) {
    const root = yield* real(input.workspaceRoot);
    if (!root) return [];
    const top = yield* topLevel(root);
    const own = top === root;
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
      if ((yield* topLevel(cwd)) === cwd) candidates.set(cwd, folder.name);
    }
    // projectFolders deliberately skips linked worktrees. Inventory those directly under
    // the wrapper too, without turning them into destinations or scanning their contents.
    const linked = new Set<string>();
    if (!own && input.sending && !input.taskFolders) {
      const entries = yield* fs.readDirectoryEntries(root).pipe(Effect.orElseSucceed(() => []));
      yield* Effect.forEach(
        entries,
        ({ name, type }) =>
          Effect.gen(function* () {
            if (type !== "Directory" && type !== "Unknown") return;
            const cwd = path.join(root, name);
            const info = yield* fs
              .stat(path.join(cwd, ".git"))
              .pipe(Effect.orElseSucceed(() => null));
            if (info?.type !== "File") return;
            const dirs = yield* git(cwd, "rev-parse", "--git-dir", "--git-common-dir");
            const [dir, common] = dirs?.trimEnd().split("\n") ?? [];
            if (
              dir &&
              common &&
              path.resolve(cwd, dir) !== path.resolve(cwd, common) &&
              (yield* topLevel(cwd)) === cwd
            ) {
              candidates.set(cwd, name);
              linked.add(cwd);
            }
          }),
        { concurrency: 4, discard: true },
      );
    }
    const describe = Effect.fnUntraced(function* (cwd: string, fallback: string, isRoot: boolean) {
      const hasCommit = (yield* git(cwd, "rev-parse", "--verify", "HEAD^{commit}")) !== null;
      const reasonCode: MoveRepository["reasonCode"] = linked.has(cwd)
        ? "worktree"
        : !isRoot && (own || path.dirname(cwd) !== root)
          ? "nested"
          : !hasCommit
            ? "no_commit"
            : undefined;
      const selectable = reasonCode === undefined;
      const identity = selectable
        ? yield* identities.resolve(cwd, { refresh: true }).pipe(Effect.orElseSucceed(() => null))
        : null;
      // Siblings of the repository would otherwise all carry its name.
      const common =
        input.sending && !linked.has(cwd)
          ? (yield* git(cwd, "rev-parse", "--git-common-dir"))?.trimEnd()
          : null;
      const name =
        common && path.basename(common) === ".git"
          ? path.basename(path.dirname(path.resolve(cwd, common)))
          : fallback;
      const changes = input.sending
        ? yield* git(cwd, "status", "--porcelain=v1", "-z", "--untracked-files=all")
        : null;
      const ahead =
        input.sending && hasCommit
          ? yield* git(cwd, "rev-list", "--count", "HEAD", "--not", "--remotes")
          : null;
      return {
        path: cwd,
        name,
        selectable,
        ...(reasonCode ? { reasonCode } : {}),
        root: isRoot,
        key: identity ? repositoryGroupingKeyOf(identity) : null,
        uncommitted: countChanges(changes),
        unpushed: !hasCommit ? 0 : ahead === null ? null : Number(ahead.trim()),
      } satisfies MoveRepository;
    });
    const repos = yield* Effect.forEach(
      [...candidates],
      ([cwd, name]) => describe(cwd, name, cwd === root),
      { concurrency: 3 },
    );
    if (top && !own && !repos.some((repo) => repo.selectable)) {
      return [yield* describe(top, path.basename(top), true)];
    }
    return repos.filter(
      (repo) => !linked.has(repo.path) || repo.uncommitted !== 0 || repo.unpushed !== 0,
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
    : source.root
      ? ("choose_project" as const)
      : legacy && source.key
        ? ("update_required" as const)
        : ("no_match" as const);
  return {
    repositoryPath: source.path,
    projects,
    ...(projects.length ? {} : { reasonCode }),
  } satisfies NonNullable<ThreadHandoffOption["repositoryMatches"]>[number];
}
