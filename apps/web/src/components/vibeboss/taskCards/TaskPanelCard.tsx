import type { TaskCard, TaskCardSummary } from "@t3tools/contracts/vibebossTaskCards";
import {
  isTaskCardFinished,
  nextTaskCardLevel,
  type TaskCardEntry,
  type TaskCardLevel,
  taskCardLevel,
  taskCardOptionButtons,
  taskCardPrompt,
  type TaskCardQuestion,
  type TaskCardWaitingAction,
  taskCardWaitingAction,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import {
  taskCardAnswerLabel,
  taskCardStatusText,
} from "@t3tools/client-runtime/vibeboss-task-card-text";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, FolderIcon, WaypointsIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import {
  TaskChevron,
  TaskKindTag,
  TaskMachineTag,
  TaskPullRequestChip,
  TaskSizeLights,
  TaskStatusBadge,
  TaskStepPips,
  useTaskProjectName,
} from "./parts";
import { TaskDecisions, useTaskDecisionsTitle } from "./TaskDecisions";
import css from "./taskCards.module.css";
import { useTaskCardHost } from "./taskCardHost";
import { TaskPrompt, TaskReworkForm } from "./TaskPrompt";
import { TaskPullRequestRow } from "./TaskPullRequestRow";
import { TaskTree } from "./TaskTree";
import { useFactFold } from "./useFactFold";

export function TaskProjectIcon(props: {
  readonly entry: TaskCardEntry;
  readonly className: string;
}) {
  return (
    useTaskCardHost().projectIcon(props.entry, props.className) ?? (
      <FolderIcon aria-hidden className={props.className} />
    )
  );
}

/** The user went straight to a project's lead; the Super Agent hears of it only when asked to. */
export function TaskFollowToggle({ entry }: { readonly entry: TaskCardEntry }) {
  const host = useTaskCardHost();
  const { followed } = entry.card;
  return (
    <button
      type="button"
      className={css.toggle}
      data-tone={followed ? "follow" : undefined}
      aria-pressed={followed}
      disabled={
        !host.machine(entry.environmentId).online ||
        host.isBusy(entry) ||
        !host.may(entry, "follow")
      }
      onClick={() => host.run(entry, { kind: "follow", followed: !followed })}
    >
      {followed ? <CheckIcon aria-hidden /> : <WaypointsIcon aria-hidden />}
      {followed ? <T>Super Agent is following</T> : <T>Super Agent follows</T>}
    </button>
  );
}

/** How a waiting task goes on. */
export function TaskWaitingButton(props: {
  readonly entry: TaskCardEntry;
  readonly size: "card" | "card-row";
}) {
  const { entry } = props;
  const host = useTaskCardHost();
  if (!host.machine(entry.environmentId).online) return null;
  const { card } = entry;
  const action = taskCardWaitingAction(card);
  const words: Record<TaskCardWaitingAction, ReactNode> = {
    start: <T context="begin a task that waits">Start</T>,
    resume: <T context="go on with a stopped task">Continue</T>,
    askNow: <T context="answer a put off question now">Answer now</T>,
    merge: <T>Merge</T>,
    ship: <T>Go live</T>,
  };
  return (
    <Button
      size={props.size}
      variant="outline"
      disabled={host.isBusy(entry) || !host.may(entry, action === "merge" ? "pullRequest" : "move")}
      onClick={() => {
        if (action !== "merge") {
          host.run(entry, { kind: "move", to: action === "start" ? "start" : "resume" });
        } else if (card.pullRequest !== null) {
          host.run(entry, { kind: "pullRequest", pullRequest: card.pullRequest, action });
        }
      }}
    >
      {words[action]}
    </Button>
  );
}

function SettleButton({ entry }: { readonly entry: TaskCardEntry }) {
  const gt = useGT();
  const host = useTaskCardHost();
  if (!host.machine(entry.environmentId).online || !host.may(entry, "settle")) return null;
  const label = gt({ context: "put finished work away" })`Settle`;
  return (
    <button
      type="button"
      className={css.settle}
      aria-label={label}
      disabled={host.isBusy(entry)}
      onClick={() => host.run(entry, { kind: "settle", settled: true })}
    >
      <CheckIcon aria-hidden />
    </button>
  );
}

/** How a task in the archive ended, and what the user settled on the way. */
function Outcome({
  card,
  detail,
}: {
  readonly card: TaskCardSummary;
  readonly detail: TaskCard | null;
}) {
  const m = useMessages();
  const title = useTaskDecisionsTitle();
  const decisions = detail?.decisions ?? [];
  return (
    <div className={css.outcome}>
      <p dir="auto">{taskCardStatusText(card, { resolve: m })}</p>
      {decisions.length > 0 && (
        <>
          <h4>{title}</h4>
          <TaskDecisions decisions={decisions} />
        </>
      )}
    </div>
  );
}

/** The pull requests, the work tree and the footer. */
function SecondLevel(props: {
  readonly entry: TaskCardEntry;
  readonly detail: TaskCard | null;
  readonly asked: boolean;
  readonly archived: boolean;
}) {
  const { entry, detail } = props;
  const host = useTaskCardHost();
  const { card } = entry;
  const { online } = host.machine(entry.environmentId);
  const pullRequests =
    detail !== null && detail.pullRequests.length > 0
      ? detail.pullRequests
      : card.pullRequest === null
        ? []
        : [card.pullRequest];
  const reworking = host.rework?.key === entry.key;
  const { leadThreadId } = card;
  const started = leadThreadId !== null || card.startedAt !== null;
  return (
    <>
      {pullRequests.map((pullRequest) => (
        <div
          key={`${pullRequest.repository}#${pullRequest.number}`}
          className={cn(css.section, css.prSection)}
        >
          <TaskPullRequestRow entry={entry} pullRequest={pullRequest} asked={props.asked} />
        </div>
      ))}
      {detail === null ? (
        <div className={cn(css.section, "flex")}>
          <Spinner size="sm" tone="muted" />
        </div>
      ) : started || detail.steps.length + detail.roles.length > 0 ? (
        <div className={cn(css.section, css.tree)}>
          <TaskTree entry={entry} card={detail} />
        </div>
      ) : (
        <p className={cn(css.section, css.plain)} dir="auto">
          {detail.description.split("\n")[0]}
        </p>
      )}
      <div className={cn(css.section, css.foot)}>
        {card.status === "done" && !reworking && online && !host.isHere(entry) && (
          <Button
            size="card-foot"
            variant="ghost-muted"
            disabled={!host.may(entry, "rework")}
            onClick={() => host.startRework(entry)}
          >
            <T context="send finished work back">Rework</T>
          </Button>
        )}
        {card.status === "waiting" &&
          card.idea !== null &&
          card.leadThreadId === null &&
          online && (
            <Button
              size="card-foot"
              variant="ghost-muted"
              disabled={host.isBusy(entry) || !host.may(entry, "move")}
              onClick={() => host.run(entry, { kind: "move", to: "recall" })}
            >
              <T>Back to ideas</T>
            </Button>
          )}
        {card.origin === "lead" && !isTaskCardFinished(card) && <TaskFollowToggle entry={entry} />}
        <div className={css.spring} />
        {props.archived && leadThreadId !== null && (
          <Button
            size="card-foot"
            variant="ghost-muted"
            onClick={() => host.openThread(entry, leadThreadId)}
          >
            <T>Open thread</T>
          </Button>
        )}
        <Button size="card-foot" variant="ghost-muted" onClick={() => host.openDetails(entry)}>
          <T>Task details</T>
        </Button>
      </div>
    </>
  );
}

export interface TaskPanelCardProps {
  readonly entry: TaskCardEntry;
  /** The full card, once it was read. Only an open card needs it. */
  readonly detail: TaskCard | null;
  /** How far the user opened it, if they did. */
  readonly stored: TaskCardLevel | undefined;
  readonly onLevelChange: (level: TaskCardLevel) => void;
  /** Shown while several questions wait, so an answer in words can name one. */
  readonly number?: number | null;
  /** The first card that needs the user opens by itself. */
  readonly first?: boolean;
  /** One of the waiting or finished rows, which share a frame and have no status. */
  readonly row?: boolean;
  /** A row of the archive: says how it went and what was decided, and has nothing left to settle. */
  readonly archived?: boolean;
}

/**
 * A task in the list. One click opens what it asks, the next one the people and the pull request,
 * the third closes it. A task that asks nothing opens all the way at once.
 */
export function TaskPanelCard(props: TaskPanelCardProps) {
  const { entry, detail, archived = false } = props;
  const row = archived || (props.row ?? false);
  const gt = useGT();
  const m = useMessages();
  const host = useTaskCardHost();
  const factRow = useFactFold();
  const project = useTaskProjectName(entry.card);
  const { card } = entry;
  const { title } = card;
  const finished = isTaskCardFinished(card);
  const prompt = taskCardPrompt(card);
  const reworking = host.rework?.key === entry.key;
  const level = taskCardLevel({
    stored: props.stored,
    prompted: prompt !== null,
    first: props.first ?? false,
    reworking,
  });
  const next = nextTaskCardLevel(level, prompt !== null);
  const reason = archived
    ? null
    : row
      ? !finished || card.pullRequest === null
        ? taskCardStatusText(card, { resolve: m, formatWhen: host.formatWhen })
        : null
      : finished && card.pullRequest === null
        ? taskCardStatusText(card, { resolve: m })
        : null;
  return (
    <article
      className={cn(
        row ? css.row : css.card,
        archived && css.archived,
        !host.machine(entry.environmentId).online && css.offline,
      )}
      data-level={level}
      data-motion={`card:${entry.key}`}
    >
      <div className={css.head}>
        <button
          type="button"
          className={css.hit}
          aria-expanded={level > 0}
          aria-label={
            next === 0
              ? gt`Collapse: ${{ title }}`
              : next === 1
                ? gt`Expand: ${{ title }}`
                : prompt === null
                  ? gt`Expand: ${{ title }}`
                  : gt`Show agents and details: ${{ title }}`
          }
          onClick={() => props.onLevelChange(next)}
        />
        <div className={css.titleRow}>
          {props.number != null && <b className={css.number}>{props.number}</b>}
          <TaskSizeLights size={card.size} />
          <span className={css.title} dir="auto">
            {title}
          </span>
          {!row || (archived && !finished) ? (
            <TaskStatusBadge entry={entry} />
          ) : archived ? null : finished ? (
            <>
              {card.unread && (
                <i className={css.unread} role="img" aria-label={gt`Not looked at yet`} />
              )}
              <SettleButton entry={entry} />
            </>
          ) : (
            <TaskWaitingButton entry={entry} size="card-row" />
          )}
        </div>
        <div ref={factRow} className={css.factRow}>
          <TaskProjectIcon entry={entry} className={css.projectIcon!} />
          <SharedTooltipTrigger
            label={project}
            render={<span className={css.project} data-fact="project" dir="auto" />}
          >
            {project}
          </SharedTooltipTrigger>
          <TaskMachineTag entry={entry} />
          <TaskKindTag kind={card.kind} />
          <span className={css.spring} />
          {reason !== null && (
            <SharedTooltipTrigger
              label={reason}
              render={
                <span
                  className={css.reason}
                  data-fact="reason"
                  data-warn={card.waiting?.reason === "quota" || undefined}
                  dir="auto"
                />
              }
            >
              {reason}
            </SharedTooltipTrigger>
          )}
          <TaskPullRequestChip entry={entry} />
          {!row && <TaskStepPips card={card} />}
          <TaskChevron open={level === 2} />
        </div>
      </div>
      {level > 0 && (prompt !== null || reworking) && (
        <div className={cn(css.section, css.asking)}>
          {reworking ? (
            <TaskReworkForm entry={entry} />
          ) : (
            <TaskPrompt entry={entry} qa={detail?.qa ?? null} />
          )}
        </div>
      )}
      {level === 2 && archived && <Outcome card={card} detail={detail} />}
      {level === 2 && (
        <SecondLevel entry={entry} detail={detail} asked={prompt !== null} archived={archived} />
      )}
    </article>
  );
}

/** A question of the Super Agent that belongs to no task, such as whether to add a team member. */
export function TaskQuestionCard(props: {
  readonly question: TaskCardQuestion;
  readonly number: number | null;
  readonly stored: TaskCardLevel | undefined;
  readonly first: boolean;
  readonly busy: boolean;
  readonly onLevelChange: (level: TaskCardLevel) => void;
  readonly onAnswer: (optionId: string) => void;
}) {
  const { question } = props;
  const gt = useGT();
  const m = useMessages();
  const title = question.question;
  const open = (props.stored ?? (props.first ? 1 : 0)) > 0;
  return (
    <article
      className={css.card}
      data-level={open ? 2 : 0}
      data-motion={`card:question:${question.id}`}
    >
      <div className={css.head}>
        <button
          type="button"
          className={css.hit}
          aria-expanded={open}
          aria-label={open ? gt`Collapse: ${{ title }}` : gt`Expand: ${{ title }}`}
          onClick={() => props.onLevelChange(open ? 0 : 1)}
        />
        <div className={css.titleRow}>
          {props.number !== null && <b className={css.number}>{props.number}</b>}
          <span className={css.title} dir="auto">
            {title}
          </span>
          <Badge
            size="md"
            variant="status"
            className="[--status-foreground:var(--warning-foreground)] [--status-surface:color-mix(in_srgb,var(--warning)_15%,transparent)]"
          >
            <T context="task card status">Needs answer</T>
          </Badge>
        </div>
        <div className={css.factRow}>
          <span className={css.project} dir="auto">
            {question.detail}
          </span>
          <span className={css.spring} />
          <TaskChevron open={open} />
        </div>
      </div>
      {open && (
        <div className={cn(css.section, css.asking)}>
          <div className={css.answers}>
            {taskCardOptionButtons(question.options).map((button) => (
              <Button
                key={button.id}
                size="card"
                variant={button.tone === "primary" ? "default" : "outline"}
                disabled={props.busy}
                onClick={() => props.onAnswer(button.id)}
              >
                {taskCardAnswerLabel(button, null, m)}
              </Button>
            ))}
          </div>
        </div>
      )}
    </article>
  );
}
