import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadHandoffOption, ThreadHandoffSummary } from "@t3tools/contracts/rpc";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { FolderGit2Icon, FolderIcon, MessageSquareIcon, PaperclipIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { useHandoffProject } from "../chat/useHandoffProject";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  resolveThreadMove,
  type ThreadMove,
  type ThreadMoveContents as Contents,
  type ThreadMoveRepository,
} from "./threadMove.logic";

export interface ThreadMoveRequest {
  readonly contents?: Contents;
  readonly repositoryPath?: string;
  readonly projectId?: ProjectId;
}

export function threadMoveMachineReason(
  code: NonNullable<ThreadHandoffOption["reasonCode"]>,
  resolve: MessageResolver,
): string {
  switch (code) {
    case "expired":
      return resolve(msg("Link expired"));
    case "unreachable":
      return resolve(msg({ context: "a linked machine that does not answer" })`Not connected`);
    case "read_only":
      return resolve(msg("Read-only link"));
    case "update_required":
      return resolve(msg("VibeBoss update required"));
  }
}

function blockedReason(
  code: NonNullable<ThreadMoveRepository["blocked"]>,
  machine: string,
  resolve: MessageResolver,
): string {
  switch (code) {
    case "no_match":
      return resolve(msg`No matching project on ${{ machine }}`);
    case "ambiguous":
      return resolve(msg`Several matching repositories on ${{ machine }}`);
    case "update_required":
      return resolve(msg`Update VibeBoss on ${{ machine }} first`);
    case "no_commit":
      return resolve(msg("Cannot move: no commits yet"));
    case "nested":
      return resolve(msg("Cannot move: in a deeper folder"));
    case "worktree":
      return resolve(msg("Cannot move: a worktree of another repository"));
  }
}

/** What moves with the repository, or what stays behind when it does not. */
function changesLabel(
  { uncommitted: files, unpushed: commits }: ThreadMoveRepository,
  moves: boolean,
  resolve: MessageResolver,
): string {
  if (files === 0 && commits === 0) return resolve(msg("No changes"));
  if (files && commits) {
    return moves
      ? resolve(
          msg`${plural({ files }, { one: part`${{ files }} uncommitted file`, other: part`${{ files }} uncommitted files` })}, ${plural({ commits }, { one: part`${{ commits }} unpushed commit`, other: part`${{ commits }} unpushed commits` })} on the current branch`,
        )
      : resolve(
          msg`${plural({ files }, { one: part`${{ files }} file`, other: part`${{ files }} files` })} and ${plural({ commits }, { one: part`${{ commits }} commit`, other: part`${{ commits }} commits` })} left behind`,
        );
  }
  if (files) {
    if (commits === null) {
      return moves
        ? resolve(
            msg`${plural({ files }, { one: part`${{ files }} uncommitted file`, other: part`${{ files }} uncommitted files` })}, commits could not be read`,
          )
        : resolve(
            msg`${plural({ files }, { one: part`${{ files }} file`, other: part`${{ files }} files` })} left behind, commits could not be read`,
          );
    }
    return moves
      ? resolve(
          msg`${plural({ files }, { one: part`${{ files }} uncommitted file`, other: part`${{ files }} uncommitted files` })}`,
        )
      : resolve(
          msg`${plural({ files }, { one: part`${{ files }} file`, other: part`${{ files }} files` })} left behind`,
        );
  }
  if (commits) {
    if (files === null) {
      return moves
        ? resolve(
            msg`${plural({ commits }, { one: part`${{ commits }} unpushed commit`, other: part`${{ commits }} unpushed commits` })} on the current branch, files could not be read`,
          )
        : resolve(
            msg`${plural({ commits }, { one: part`${{ commits }} commit`, other: part`${{ commits }} commits` })} left behind, files could not be read`,
          );
    }
    return moves
      ? resolve(
          msg`${plural({ commits }, { one: part`${{ commits }} unpushed commit`, other: part`${{ commits }} unpushed commits` })} on the current branch`,
        )
      : resolve(
          msg`${plural({ commits }, { one: part`${{ commits }} commit`, other: part`${{ commits }} commits` })} left behind`,
        );
  }
  return resolve(msg("Could not be read"));
}

function ContentRow({
  lead,
  name,
  value,
  stays = false,
  selectable = false,
}: {
  readonly lead: ReactNode;
  readonly name: ReactNode;
  readonly value?: ReactNode;
  readonly stays?: boolean;
  readonly selectable?: boolean;
}) {
  const Row = selectable ? "label" : "div";
  return (
    <Row
      className={cn(
        "flex min-h-9 items-center gap-3 py-1 text-sm max-sm:min-h-11 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
        stays && "text-muted-foreground [&>svg]:opacity-60",
        selectable && "cursor-pointer has-data-disabled:cursor-default",
      )}
    >
      {lead}
      <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
      {value === undefined ? null : (
        <span className="max-w-1/2 text-balance text-end text-muted-foreground tabular-nums sm:max-w-2/3">
          {value}
        </span>
      )}
    </Row>
  );
}

function SkippedFiles({
  files,
  summary,
}: {
  readonly files: ThreadHandoffSummary["skippedAttachments"];
  readonly summary: string;
}) {
  if (files.length === 0) return null;
  // Two attachments may share a name, so equal names are told apart by how often they came up.
  const seen = new Map<string, number>();
  const rows = files.map(({ name }) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return { key: `${count}:${name}`, name };
  });
  return (
    <ContentRow
      stays
      lead={<PaperclipIcon aria-hidden />}
      name={
        <>
          {rows.map(({ key, name }) => (
            <span key={key} dir="auto" className="block">
              {name}
            </span>
          ))}
          <span className="block text-xs">{summary}</span>
        </>
      }
    />
  );
}

function MoveItems({
  summary,
  move,
  machine,
  disabled,
  onRepositoryChange,
}: {
  readonly summary: ThreadHandoffSummary;
  readonly move: ThreadMove;
  readonly machine: string;
  readonly disabled: boolean;
  readonly onRepositoryChange: (path: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const messages = summary.messageCount;
  const attachments = summary.attachmentCount;
  const tooLarge = summary.skippedAttachments.filter(({ reason }) => reason === "too_large");
  const missing = summary.skippedAttachments.filter(({ reason }) => reason === "missing");
  const full = move.contents === "full";
  const rows = move.repositories.map((repository) => {
    const moves = repository.path === move.repository?.path;
    const offered = move.choosesRepository && repository.selectable;
    const reason =
      repository.blocked !== null && (full || !move.fullAvailable)
        ? blockedReason(repository.blocked, machine, m)
        : null;
    return (
      <ContentRow
        key={repository.path}
        selectable={offered}
        stays={!moves}
        lead={
          offered ? (
            <Radio value={repository.path} disabled={disabled || repository.blocked !== null} />
          ) : (
            <FolderGit2Icon aria-hidden />
          )
        }
        name={
          <>
            <span dir="auto" className="block">
              {repository.name}
            </span>
            {reason === null ? null : <span className="block text-xs">{reason}</span>}
          </>
        }
        value={changesLabel(repository, moves, m)}
      />
    );
  });
  return (
    <div className="flex flex-col">
      <ContentRow
        lead={<MessageSquareIcon aria-hidden />}
        name={gt`Chat history`}
        value={
          summary.truncated
            ? gt`Latest ${plural({ messages }, { one: part`${{ messages }} message`, other: part`${{ messages }} messages` })}, earlier ones left behind`
            : gt`${plural({ messages }, { one: part`${{ messages }} message`, other: part`${{ messages }} messages` })}`
        }
      />
      <ContentRow
        lead={<PaperclipIcon aria-hidden />}
        name={gt`Images and files`}
        value={
          attachments === 0
            ? gt({ context: "no items of this kind" })`None`
            : gt({
                context: "how many images and files move",
              })`${plural({ attachments }, { one: part`${{ attachments }} item`, other: part`${{ attachments }} items` })}`
        }
      />
      <SkippedFiles
        files={tooLarge}
        summary={gt`${plural({ count: tooLarge.length }, { one: part`${{ count: tooLarge.length }} file over 50 MB left behind`, other: part`${{ count: tooLarge.length }} files over 50 MB left behind` })}`}
      />
      <SkippedFiles
        files={missing}
        summary={gt`${plural({ count: missing.length }, { one: part`${{ count: missing.length }} file not found`, other: part`${{ count: missing.length }} files not found` })}`}
      />
      {move.packsFolder ? (
        <ContentRow
          stays={!full}
          lead={<FolderIcon aria-hidden />}
          name={gt`Temporary folder`}
          value={full ? gt`Moves with the thread` : gt`Left behind`}
        />
      ) : move.repositories.length === 0 ? (
        <ContentRow
          stays
          lead={<FolderGit2Icon aria-hidden />}
          name={gt`Code repository`}
          value={gt({ context: "no items of this kind" })`None`}
        />
      ) : null}
      {move.packsFolder && full ? null : move.choosesRepository ? (
        <RadioGroup
          aria-label={gt`Repository to move`}
          value={move.repository?.path ?? ""}
          onValueChange={(value) => onRepositoryChange(String(value))}
        >
          <div>{rows}</div>
        </RadioGroup>
      ) : (
        rows
      )}
    </div>
  );
}

/**
 * The choice of what a move takes, shared by the dialog and the agent's request card. Null until
 * a machine is chosen, and always on an environment that does not describe the contents.
 */
export function useThreadMoveContents(input: {
  readonly threadRef: ScopedThreadRef;
  readonly summary: ThreadHandoffSummary | undefined;
  readonly scratch: boolean;
  readonly option: ThreadHandoffOption | undefined;
  readonly disabled: boolean;
  readonly suggestedProjectId?: ProjectId | undefined;
  readonly continues?: boolean;
}) {
  const { summary, scratch, option, disabled } = input;
  const gt = useGT();
  const labelId = useId();
  const [wantedContents, setWantedContents] = useState<Contents | null>(null);
  const [wantedRepository, setWantedRepository] = useState<string | null>(null);
  const move =
    summary && option
      ? resolveThreadMove({
          summary,
          scratch,
          option,
          wantedContents,
          wantedRepository,
          continues: input.continues === true,
        })
      : null;
  // The agent's own suggestion wins, except where only a matching repository can take the code.
  const known =
    move?.project === "conversation"
      ? (input.suggestedProjectId ?? option?.projectId ?? undefined)
      : move?.project === "any"
        ? input.suggestedProjectId
        : undefined;
  const needsProject = move !== null && move.project !== "none" && known === undefined;
  const project = useHandoffProject(
    input.threadRef,
    option?.environmentId,
    needsProject,
    disabled,
    move?.project === "matched" ? move.repository?.projects : option?.projectChoices,
    {
      repositoryPath: move?.repository?.path,
      anyProject: move?.project === "any",
      suggestedProjectId: input.suggestedProjectId,
    },
  );
  if (move === null || !summary || !option) return null;

  const projectId = known ?? project.projectId;
  const request = (cloned?: ProjectId): ThreadMoveRequest => {
    const chosen = cloned ?? projectId;
    return {
      contents: move.contents,
      ...(move.repository ? { repositoryPath: move.repository.path } : {}),
      ...(chosen === undefined ? {} : { projectId: chosen }),
    };
  };
  const asksProject =
    needsProject &&
    (move.project === "matched"
      ? move.repository?.projects.length !== 1
      : project.picker !== null || project.clone === undefined);
  return {
    clone: project.clone,
    ready: !needsProject || projectId !== undefined || project.clone !== undefined,
    request,
    panel: (
      <div className="flex min-w-0 flex-col gap-3 transition-[opacity,translate] duration-200 ease-out starting:-translate-y-1.5 starting:opacity-0 motion-reduce:transition-none">
        <div className="flex flex-col gap-2">
          <span id={labelId} className="font-medium text-sm">
            <T>What to move</T>
          </span>
          <ToggleGroup
            aria-labelledby={labelId}
            className="w-full"
            size="default"
            disabled={disabled}
            value={[move.contents]}
            onValueChange={([value]) => {
              if (value === "conversation" || value === "full") setWantedContents(value);
            }}
          >
            <Toggle className="flex-1" value="conversation">
              {gt`Conversation only`}
            </Toggle>
            <Toggle className="flex-1" value="full" disabled={!move.fullAvailable}>
              {gt({ context: "move the thread with its code" })`Everything`}
            </Toggle>
          </ToggleGroup>
        </div>
        <MoveItems
          summary={summary}
          move={move}
          machine={option.label}
          disabled={disabled}
          onRepositoryChange={setWantedRepository}
        />
        {asksProject ? (
          <div className="flex min-w-0 flex-col gap-2">
            <span className="font-medium text-sm">
              <T>Destination project</T>
            </span>
            {project.picker ?? (
              <p className="text-muted-foreground text-sm">
                {gt`No project is available on this machine.`}
              </p>
            )}
          </div>
        ) : null}
      </div>
    ),
  };
}
