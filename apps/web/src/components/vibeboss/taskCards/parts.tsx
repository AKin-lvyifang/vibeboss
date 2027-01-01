import type {
  TaskCardKind,
  TaskCardPriority,
  TaskCardPullRequest,
  TaskCardSize,
  TaskCardSummary,
} from "@t3tools/contracts/vibebossTaskCards";
import {
  type TaskCardEntry,
  type TaskCardState,
  type TaskCardStepMark,
  taskCardPips,
  taskCardState,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import {
  taskCardConflictText,
  taskCardKindLabel,
  taskCardPullRequestLabel,
  taskCardSizeLabel,
  taskCardStateLabel,
  taskCardStepMarkLabel,
} from "@t3tools/client-runtime/vibeboss-task-card-text";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  BugIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CirclePlusIcon,
  CircleXIcon,
  FileDiffIcon,
  FileTextIcon,
  FlagIcon,
  GitBranchIcon,
  type LucideIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { CSSProperties } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { Badge } from "~/components/ui/badge";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "~/components/ui/preview-card";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import css from "./taskCards.module.css";
import { useTaskCardHost } from "./taskCardHost";

const LIT: Record<TaskCardSize, number> = { small: 1, medium: 2, large: 3 };

/** What a task belongs to, also when that is no project. */
export function useTaskProjectName({
  projectId,
  projectTitle,
}: Pick<TaskCardSummary, "projectId" | "projectTitle">): string {
  const gt = useGT();
  return projectId === null && projectTitle === "" ? gt`No project` : projectTitle;
}

/** Three lights for how large a task is: one green, two amber, three red. */
export function TaskSizeLights({ size }: { readonly size: TaskCardSize }) {
  const label = taskCardSizeLabel(size, useMessages());
  return (
    <span
      role="img"
      aria-label={label}
      className={css.lights}
      style={{ "--light": `var(--task-${size})` } as CSSProperties}
    >
      <svg viewBox="0 0 18 6" aria-hidden>
        {[0, 1, 2].map((index) => (
          <circle
            key={index}
            cx={3 + index * 6}
            cy="3"
            r="2.4"
            data-lit={index < LIT[size] || undefined}
          />
        ))}
      </svg>
    </span>
  );
}

export const TASK_KIND_ICONS: Record<TaskCardKind, LucideIcon> = {
  bug: BugIcon,
  improve: SlidersHorizontalIcon,
  feature: CirclePlusIcon,
  doc: FileTextIcon,
  research: SearchIcon,
};

/** A flag in the color its level has everywhere else: red, amber or green. */
export function TaskPriorityFlag({ priority }: { readonly priority: TaskCardPriority }) {
  return <FlagIcon aria-hidden className={css.flag} data-priority={priority} />;
}

export function TaskKindTag({ kind }: { readonly kind: TaskCardKind }) {
  const Icon = TASK_KIND_ICONS[kind];
  const label = taskCardKindLabel(kind, useMessages());
  return (
    <SharedTooltipTrigger label={label} render={<span className={css.tag} data-fact="kind" />}>
      <Icon aria-hidden />
      <span>{label}</span>
    </SharedTooltipTrigger>
  );
}

export function TaskMachineTag({ entry }: { readonly entry: TaskCardEntry }) {
  const gt = useGT();
  const { label, kind, online } = useTaskCardHost().machine(entry.environmentId);
  const offline = gt({ context: "computer is not connected" })`Offline`;
  return (
    <SharedTooltipTrigger
      label={online ? label : `${label} · ${offline}`}
      render={<span className={css.tag} data-fact="machine" />}
    >
      <EnvironmentMachineIcon kind={kind} aria-hidden />
      <span>{label}</span>
      {!online && (
        <>
          <i className={css.offlineDot} />
          <span>{offline}</span>
        </>
      )}
    </SharedTooltipTrigger>
  );
}

const TONES = {
  info: ["info-foreground", "info-foreground", 9],
  warning: ["warning-foreground", "warning", 15],
  problem: ["destructive-foreground", "destructive", 11],
  review: ["task-review-foreground", "task-review", 14],
  success: ["success-foreground", "success", 14],
  quiet: ["muted-foreground", "foreground", 6],
} as const;
const STATE_TONES: Record<TaskCardState, keyof typeof TONES> = {
  idea: "quiet",
  draft: "quiet",
  running: "info",
  reworking: "info",
  resolving: "info",
  merging: "info",
  confirm: "warning",
  approve: "warning",
  error: "problem",
  conflict: "problem",
  check: "review",
  waiting: "quiet",
  done: "success",
  dropped: "quiet",
};

/** The one status a card has. Work on a machine that cannot be reached goes gray and stops turning. */
export function TaskStatusBadge({ entry }: { readonly entry: TaskCardEntry }) {
  const state = taskCardState(entry.card);
  const { online } = useTaskCardHost().machine(entry.environmentId);
  const turning = STATE_TONES[state] === "info" && online;
  const tone = STATE_TONES[state] === "info" && !online ? "quiet" : STATE_TONES[state];
  const [foreground, surface, share] = TONES[tone];
  const label = taskCardStateLabel(state, useMessages());
  return (
    <span
      key={state}
      className={css.status}
      data-tone={tone}
      style={
        {
          "--status-foreground": `var(--${foreground})`,
          "--status-surface": `color-mix(in srgb, var(--${surface}) var(--status-share, ${share}%), transparent)`,
        } as CSSProperties
      }
    >
      <Badge size="md" variant="status">
        {turning && <Spinner aria-hidden role="presentation" size="xs" />}
        {label}
      </Badge>
    </span>
  );
}

export function TaskStepPips({ card }: { readonly card: TaskCardSummary }) {
  const gt = useGT();
  const pips = taskCardPips(card);
  if (pips.length === 0) return null;
  const { stepsDone: done, stepsTotal: total } = card;
  return (
    <>
      <span
        role="img"
        aria-label={gt`${plural({ total }, { one: "1 step", other: part`${{ total }} steps` })}, ${{ done }} done`}
        className={css.pips}
      >
        {pips.map((pip, index) => (
          // The place is the identity: a step that gets done keeps it.
          // oxlint-disable-next-line react/no-array-index-key
          <i key={index} data-pip={pip} />
        ))}
      </span>
      <span className={css.pipCount} aria-hidden>
        {done}/{total}
      </span>
    </>
  );
}

const MARK_PATHS: Partial<Record<TaskCardStepMark, string>> = {
  done: "M2.6 6.3 5 8.6 9.5 3.7",
  failed: "M3.4 3.4l5.2 5.2M8.6 3.4 3.4 8.6",
  cut: "M3.2 6h5.6",
};
export function TaskStepCheck({ mark }: { readonly mark: TaskCardStepMark }) {
  const path = MARK_PATHS[mark];
  return (
    <span
      role="img"
      aria-label={taskCardStepMarkLabel(mark, useMessages())}
      className={css.check}
      data-mark={mark}
    >
      {path !== undefined && (
        <svg viewBox="0 0 12 12" aria-hidden>
          <path d={path} />
        </svg>
      )}
      {mark === "waiting" && <span />}
      {mark === "now" && <span className="motion-safe:animate-status-pulse" />}
    </span>
  );
}

export function TaskChevron({ open }: { readonly open: boolean }) {
  return (
    <span className={css.chevron} data-open={open || undefined} aria-hidden>
      <ChevronDownIcon />
    </span>
  );
}

type PullRequestState = TaskCardPullRequest["state"];
const PULL_REQUEST_ICONS: Record<Exclude<PullRequestState, "resolving" | "merging">, LucideIcon> = {
  open: PullRequestGlyph.pullRequest,
  draft: PullRequestGlyph.draft,
  closed: PullRequestGlyph.closed,
  merged: PullRequestGlyph.merged,
  conflict: PullRequestGlyph.conflicting,
  checksFailed: CircleXIcon,
};
const PULL_REQUEST_COLORS: Record<PullRequestState, string> = {
  open: "text-(--task-pr-open)",
  draft: "text-muted-foreground",
  closed: "text-destructive-foreground",
  merged: "text-(--task-pr-merged)",
  conflict: "text-destructive-foreground",
  resolving: "text-info-foreground",
  merging: "text-info-foreground",
  checksFailed: "text-destructive-foreground",
};
export const taskPullRequestColor = (state: PullRequestState): string => PULL_REQUEST_COLORS[state];

export function TaskPullRequestIcon({ state }: { readonly state: PullRequestState }) {
  if (state === "resolving" || state === "merging") {
    return <Spinner aria-hidden role="presentation" data-spin tone="info" />;
  }
  const Icon = PULL_REQUEST_ICONS[state];
  return <Icon key={state} aria-hidden className={PULL_REQUEST_COLORS[state]} />;
}

/** Green and red line counts. */
export function TaskLineCounts(props: { readonly additions: number; readonly deletions: number }) {
  return (
    <span className="tabular-nums" dir="ltr">
      <span className="text-success-foreground">+{props.additions}</span>{" "}
      <span className="text-destructive-foreground">−{props.deletions}</span>
    </span>
  );
}

/** The number of the task's pull request. Pointing at it says what it is, a click opens it. */
export function TaskPullRequestChip({ entry }: { readonly entry: TaskCardEntry }) {
  const gt = useGT();
  const m = useMessages();
  const { openPullRequest } = useTaskCardHost();
  const { pullRequest } = entry.card;
  if (pullRequest === null) return null;
  const { number, state } = pullRequest;
  const status = taskCardPullRequestLabel(state, m);
  return (
    <PreviewCard>
      <PreviewCardTrigger
        delay={160}
        closeDelay={80}
        render={
          <button
            type="button"
            aria-label={gt`PR ${{ number }}, ${{ status }}`}
            className={cn(css.pr, PULL_REQUEST_COLORS[state])}
            onClick={() => openPullRequest(entry, pullRequest)}
          />
        }
      >
        <TaskPullRequestIcon state={state} />
        {number}
      </PreviewCardTrigger>
      <PreviewCardPopup align="end" side="bottom" variant="float" className="max-md:hidden">
        <div className={css.prTip}>
          <div>
            <TaskPullRequestIcon state={state} />
            <span className="text-foreground tabular-nums">#{number}</span>
            <span>{status}</span>
          </div>
          <p dir="auto">{pullRequest.title}</p>
          <div>
            <GitBranchIcon aria-hidden />
            <span className="truncate" dir="ltr">
              {pullRequest.baseBranch} ← {pullRequest.headBranch}
            </span>
          </div>
          {pullRequest.changedFiles !== null && (
            <div>
              <FileDiffIcon aria-hidden />
              {gt`${plural({ count: pullRequest.changedFiles }, { one: "1 file", other: part`${{ count: pullRequest.changedFiles }} files` })}`}
              {pullRequest.additions !== null && pullRequest.deletions !== null && (
                <TaskLineCounts
                  additions={pullRequest.additions}
                  deletions={pullRequest.deletions}
                />
              )}
            </div>
          )}
          {state === "conflict" ? (
            <div className="text-destructive-foreground!">
              <TriangleAlertIcon aria-hidden />
              {taskCardConflictText(pullRequest.conflictFiles, m)}
            </div>
          ) : (
            (state === "open" || state === "merged") &&
            pullRequest.checks?.state === "passed" && (
              <div>
                <CircleCheckIcon aria-hidden className="text-success" />
                <T>Checks passed</T>
              </div>
            )
          )}
        </div>{" "}
      </PreviewCardPopup>
    </PreviewCard>
  );
}

/** Stands where the buttons were while the card's machine cannot be reached. */
export function TaskOfflineNote({ entry }: { readonly entry: TaskCardEntry }) {
  const { label } = useTaskCardHost().machine(entry.environmentId);
  return (
    <span className={css.offlineNote}>
      <T>
        Back once <Var name="computer">{label}</Var> is connected again
      </T>
    </span>
  );
}
