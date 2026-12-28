import type { IssueListInput } from "@t3tools/contracts/issue";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { PullRequestListInput } from "@t3tools/contracts/pullRequest";
import type { IssueTrackerApi } from "@t3tools/source-control-core/server/IssueTracker";
import * as Effect from "effect/Effect";

type Candidate = {
  readonly project: OrchestrationProjectShell;
  readonly host: string;
  readonly api: Pick<IssueTrackerApi, "repositoryWriteAccess">;
} & ({ readonly scope: string } | { readonly cursorKey: string; readonly repository: string });

function discovered(project: OrchestrationProjectShell) {
  return project.trackedFolders?.some(
    (folder) => folder.discovered === true && folder.path === project.workspaceRoot,
  );
}

export function rememberExplicitSource(
  sources: Map<string, OrchestrationProjectShell>,
  key: string,
  project: OrchestrationProjectShell,
) {
  if (!sources.has(key) && !discovered(project)) sources.set(key, project);
}

const keyOf = (item: Candidate) =>
  "cursorKey" in item ? item.cursorKey : `${item.host} ${item.scope.toLowerCase()}`;

function explicitBindings(candidates: ReadonlyArray<Candidate>) {
  const sources = new Map<string, OrchestrationProjectShell>();
  for (const item of candidates) {
    if (item.api.repositoryWriteAccess) rememberExplicitSource(sources, keyOf(item), item.project);
  }
  return sources;
}

export const visibleRepositories = Effect.fn("RepositoryListVisibility.visibleRepositories")(
  function* <T extends Candidate>(
    candidates: ReadonlyArray<T>,
    input: Pick<IssueListInput | PullRequestListInput, "projectId" | "involvement">,
    explicitSources?: ReadonlyMap<string, OrchestrationProjectShell>,
  ) {
    if (input.projectId !== undefined || (input.involvement ?? "all") !== "all") return candidates;
    if (!candidates.some((item) => item.api.repositoryWriteAccess && discovered(item.project)))
      return candidates;

    // PRs have already been deduplicated. Issues still have every binding, including both sides of a fork.
    const sources = explicitSources ?? explicitBindings(candidates);
    const rows = yield* Effect.forEach(
      candidates,
      (item) => {
        const access = item.api.repositoryWriteAccess;
        if (!access || !discovered(item.project)) return Effect.succeed(item);
        const explicit = sources.get(keyOf(item));
        if (explicit) return Effect.succeed({ ...item, project: explicit });
        return access(item.host, "scope" in item ? item.scope : item.repository).pipe(
          Effect.map((writable) => (writable === false ? null : item)),
        );
      },
      { concurrency: "unbounded" },
    );
    return rows.filter((item) => item !== null);
  },
);
