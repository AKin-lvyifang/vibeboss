import type { ThreadHandoffOption, ThreadHandoffSummary } from "@t3tools/contracts/rpc";

export type ThreadMoveContents = "conversation" | "full";
type SummaryRepository = ThreadHandoffSummary["repositories"][number];
type RepositoryMatch = NonNullable<ThreadHandoffOption["repositoryMatches"]>[number];

export interface ThreadMoveRepository extends SummaryRepository {
  readonly projects: RepositoryMatch["projects"];
  /** Why this machine cannot take a repository that could otherwise move. */
  readonly blocked: NonNullable<RepositoryMatch["reasonCode"]> | null;
}

/** An environment that sent no summary predates the content choice and explains itself in text. */
export const threadMoveOptionAvailable = (option: ThreadHandoffOption, describes: boolean) =>
  describes
    ? option.reasonCode === undefined
    : option.reason === null || option.projectSelectionRequired === true;

const changed = (repository: SummaryRepository) =>
  repository.uncommitted !== 0 || repository.unpushed !== 0;

const canMove = (repository: ThreadMoveRepository) =>
  repository.selectable && repository.blocked === null;

export function resolveThreadMove(input: {
  readonly summary: ThreadHandoffSummary;
  readonly scratch: boolean;
  readonly option: ThreadHandoffOption;
  readonly wantedContents: ThreadMoveContents | null;
  readonly wantedRepository: string | null;
}) {
  const { summary, scratch, option } = input;
  const repositories = summary.repositories.map((repository): ThreadMoveRepository => {
    const match = option.repositoryMatches?.find(
      ({ repositoryPath }) => repositoryPath === repository.path,
    );
    const projects = match?.projects ?? [];
    const blocked =
      match?.reasonCode === "update_required"
        ? "update_required"
        : projects.length === 0
          ? (match?.reasonCode ?? "no_match")
          : null;
    return { ...repository, projects, blocked: repository.selectable ? blocked : null };
  });
  const movable = repositories.filter(canMove);
  const fullAvailable = scratch || movable.length > 0;
  // An unread count is not zero, so it counts as changed.
  const contents: ThreadMoveContents = !fullAvailable
    ? "conversation"
    : (input.wantedContents ?? (scratch || movable.some(changed) ? "full" : "conversation"));
  const repository =
    contents === "full" && !scratch
      ? (movable.find(({ path }) => path === input.wantedRepository) ??
        movable.find(changed) ??
        movable[0])
      : undefined;
  return {
    contents,
    fullAvailable,
    repositories,
    repository,
    choosesRepository:
      contents === "full" &&
      !scratch &&
      repositories.filter(({ selectable }) => selectable).length > 1,
  };
}

export type ThreadMove = ReturnType<typeof resolveThreadMove>;
