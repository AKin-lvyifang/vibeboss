import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import {
  type TaskCardStepRow,
  taskCardStepRows,
  taskCardStepWindow,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { ThreadDetailsSection } from "~/components/chat/ThreadDetailsSection";
import {
  TaskChevron,
  TaskSizeLights,
  TaskStatusBadge,
  TaskStepCheck,
} from "~/components/vibeboss/taskCards/parts";
import { useTaskCardHost } from "~/components/vibeboss/taskCards/taskCardHost";
import css from "~/components/vibeboss/taskCards/taskCards.module.css";
import { TaskStepHint } from "~/components/vibeboss/taskCards/TaskSteps";

import { type ThreadTask, useThreadTask } from "./chatTaskCards";
import { WithChatTaskCards } from "./ChatTaskCardScope";

const HEADING = "thread-details-task-card-heading";

/** In the thread's details: the task this thread leads. Its members have their own threads. */
export function ThreadTaskCardSection({ compact }: { readonly compact: boolean }) {
  const task = useThreadTask();
  if (task === null || task.member) return null;
  return (
    <WithChatTaskCards>
      {compact ? <CompactRow task={task} /> : <TaskSection key={task.entry.key} task={task} />}
    </WithChatTaskCards>
  );
}

const useSectionTitle = () =>
  useGT()({ context: "thread details: the task this thread works on" })`Task card`;

function CompactRow({ task: { entry } }: { readonly task: ThreadTask }) {
  const host = useTaskCardHost();
  return (
    <ThreadDetailsSection
      headingId={HEADING}
      title={useSectionTitle()}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <button
        type="button"
        className="flex h-6 w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-left text-xs hover:bg-accent"
        onClick={() => host.openDetails(entry)}
      >
        <TaskSizeLights size={entry.card.size} />
        <span className="min-w-0 flex-1 truncate text-foreground/80" dir="auto">
          {entry.card.title}
        </span>
        <TaskStatusBadge entry={entry} />
      </button>
    </ThreadDetailsSection>
  );
}

function TaskSection({ task: { entry, detail } }: { readonly task: ThreadTask }) {
  const gt = useGT();
  const host = useTaskCardHost();
  const [expanded, setExpanded] = useState(false);
  const { card } = entry;
  const rows = detail === null ? [] : taskCardStepRows(detail);
  const folds = rows.length > 3 || rows.some((row) => row.children.length > 0);
  const { stepsDone: done, stepsTotal: total } = card;
  return (
    <ThreadDetailsSection
      headingId={HEADING}
      title={useSectionTitle()}
      actions={<TaskStatusBadge entry={entry} />}
      data-thread-task-card
    >
      <div>
        <button
          type="button"
          className="block w-full min-w-0 rounded-lg px-2.5 py-1.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onClick={() => host.openDetails(entry)}
        >
          <span className="flex items-start gap-2 text-sm/5 font-medium">
            <span className="flex h-5 flex-none items-center">
              <TaskSizeLights size={card.size} />
            </span>
            <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere" dir="auto">
              {card.title}
            </span>
            <ChevronRightIcon aria-hidden className="mt-[3px] size-3.5 flex-none opacity-60" />
          </span>
          {detail !== null && rows.length > 0 && (
            <Steps detail={detail} expanded={folds && expanded} />
          )}
        </button>
        {folds && (
          <button
            type="button"
            className="flex h-7 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-muted-foreground hover:bg-accent"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <TaskChevron open={expanded} />
            {expanded ? gt`Collapse steps` : gt`All steps, ${{ done }} of ${{ total }} done`}
          </button>
        )}
      </div>
    </ThreadDetailsSection>
  );
}

function Steps(props: { readonly detail: TaskCard; readonly expanded: boolean }) {
  const rows = taskCardStepRows(props.detail);
  return (
    // Inside the button, where a list element is not allowed.
    <span className={css.detailSteps} data-all={props.expanded || undefined} role="list">
      {(props.expanded ? rows : taskCardStepWindow(rows)).flatMap((row) => [
        <Step
          key={row.step.id}
          row={row}
          count={row.children.length > 0 ? `${row.done}/${row.total}` : undefined}
        />,
        ...(props.expanded
          ? row.children.map((child) => <Step key={child.step.id} row={child} child />)
          : []),
      ])}
    </span>
  );
}

function Step(props: {
  readonly row: TaskCardStepRow;
  readonly count?: string | undefined;
  readonly child?: boolean;
}) {
  const { row, count } = props;
  return (
    <span role="listitem" data-mark={row.mark} data-child={props.child || undefined}>
      <TaskStepCheck mark={row.mark} />
      <span className={css.stepTitle} dir="auto">
        {row.mark === "cut" ? <s>{row.step.title}</s> : row.step.title}
      </span>
      {count === undefined ? <TaskStepHint row={row} /> : <em className={css.hint}>{count}</em>}
    </span>
  );
}
