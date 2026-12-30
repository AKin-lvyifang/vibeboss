import type { ThreadHandoffOption, ThreadHandoffSummary } from "@t3tools/contracts/rpc";

export type ThreadMoveContents = "conversation" | "full";
type SummaryRepository = ThreadHandoffSummary["repositories"][number];
type RepositoryMatch = NonNullable<ThreadHandoffOption["repositoryMatches"]>[number];

export interface ThreadMoveRepository extends SummaryRepository {
  readonly projects: RepositoryMatch["projects"];
  /** Why this repository cannot move, here or to this machine. */
  readonly blocked:
    | Exclude<NonNullable<RepositoryMatch["reasonCode"]>, "choose_project">
    | NonNullable<SummaryRepository["reasonCode"]>
    | null;
  /** No project there matches by itself, so the user says which one takes it. */
  readonly choosesProject: boolean;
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
  /** The agent left work to go on with there, which only a move with the code starts. */
  readonly continues?: boolean;
}) {
  const { summary, scratch, option } = input;
  const repositories = summary.repositories.map((repository): ThreadMoveRepository => {
    const match = option.repositoryMatches?.find(
      ({ repositoryPath }) => repositoryPath === repository.path,
    );
    const projects = match?.projects ?? [];
    const reason = match?.reasonCode;
    const choosesProject = repository.selectable && reason === "choose_project";
    const blocked =
      reason === "choose_project"
        ? null
        : reason === "update_required" || projects.length === 0
          ? (reason ?? "no_match")
          : null;
    return {
      ...repository,
      projects,
      choosesProject,
      blocked: repository.selectable ? blocked : (repository.reasonCode ?? null),
    };
  });
  const movable = repositories.filter(canMove);
  // A scratch folder that is itself a repository moves like any other repository.
  const packsFolder = scratch && !repositories.some(({ selectable }) => selectable);
  const fullAvailable = packsFolder || movable.length > 0;
  // An unread count is not zero, so it counts as changed.
  const contents: ThreadMoveContents = !fullAvailable
    ? "conversation"
    : (input.wantedContents ??
      (packsFolder || input.continues || movable.some(changed) ? "full" : "conversation"));
  const repository =
    contents === "full" && !packsFolder
      ? (movable.find(({ path }) => path === input.wantedRepository) ??
        movable.find(changed) ??
        movable[0])
      : undefined;
  const project: "none" | "conversation" | "matched" | "any" =
    contents === "conversation"
      ? scratch
        ? "none"
        : "conversation"
      : repository === undefined
        ? "none"
        : repository.choosesProject
          ? "any"
          : "matched";
  return {
    contents,
    fullAvailable,
    packsFolder,
    /** Which projects there the move can land in. A thread without a project needs none. */
    project,
    repositories,
    repository,
    choosesRepository:
      contents === "full" &&
      !packsFolder &&
      repositories.filter(({ selectable }) => selectable).length > 1,
  };
}

export type ThreadMove = ReturnType<typeof resolveThreadMove>;
