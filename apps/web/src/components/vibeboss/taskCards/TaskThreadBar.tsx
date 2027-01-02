import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import type { TaskCardEntry } from "@t3tools/client-runtime/vibeboss-task-cards";
import { textDirection } from "@t3tools/shared/textDirection";
import { useGT } from "gt-react";

import { TaskChevron, TaskKindTag, TaskSizeLights, TaskStatusBadge, TaskStepPips } from "./parts";
import css from "./taskCards.module.css";
import { useTaskCardHost } from "./taskCardHost";
import { TaskProjectRow } from "./TaskChatCard";
import { TaskChanges, TaskOriginLine } from "./TaskDetailsDialog";
import { TaskPullRequestRow } from "./TaskPullRequestRow";
import { TaskStepList } from "./TaskSteps";

/**
 * The task a lead works on, on top of its own thread. One the Super Agent sent is shown in full,
 * since it is what the thread starts from. One the user started there is a single line to open.
 */
export function TaskThreadBar(props: {
  readonly entry: TaskCardEntry;
  readonly detail: TaskCard | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { entry, detail } = props;
  const gt = useGT();
  const host = useTaskCardHost();
  const { card } = entry;
  const folds = card.origin === "lead";
  const open = !folds || props.open;
  return (
    <section className={css.bar} data-open={open || undefined}>
      {folds ? (
        <button
          type="button"
          className={css.barToggle}
          aria-expanded={open}
          aria-label={open ? gt`Collapse the task` : gt`Expand the task`}
          onClick={() => props.onOpenChange(!open)}
        >
          <TaskSizeLights size={card.size} />
          <span className={css.title} dir="auto">
            {card.title}
          </span>
          <TaskStepPips card={card} />
          <TaskStatusBadge entry={entry} />
          <TaskChevron open={open} />
        </button>
      ) : (
        <>
          <div className={css.kindRow}>
            <TaskSizeLights size={card.size} />
            <TaskKindTag kind={card.kind} />
            <div className={css.spring} />
            <TaskStatusBadge entry={entry} />
          </div>
          <button
            type="button"
            className={css.barTitle}
            dir={textDirection(card.title)}
            onClick={() => host.openDetails(entry)}
          >
            {card.title}
          </button>
        </>
      )}
      {open && <TaskProjectRow entry={entry} />}
      {open && detail !== null && (
        <>
          {detail.description.split("\n").map((line, index) => (
            // Paragraphs of one text, which only change together.
            // oxlint-disable-next-line react/no-array-index-key
            <p key={index} dir="auto">
              {line}
            </p>
          ))}
          {detail.steps.length > 0 && <TaskStepList entry={entry} card={detail} />}
          <TaskChanges card={detail} />
          {detail.pullRequests.map((pullRequest) => (
            <TaskPullRequestRow
              key={`${pullRequest.repository}#${pullRequest.number}`}
              entry={entry}
              pullRequest={pullRequest}
              asked={false}
            />
          ))}
          <TaskOriginLine entry={entry} />
        </>
      )}
    </section>
  );
}
