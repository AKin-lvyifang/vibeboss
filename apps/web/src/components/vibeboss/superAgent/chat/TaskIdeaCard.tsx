import type { TaskCardEntry } from "@t3tools/client-runtime/vibeboss-task-cards";
import { taskCardStateLabel } from "@t3tools/client-runtime/vibeboss-task-card-text";
import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import {
  TaskKindTag,
  TaskPriorityFlag,
  TaskSizeLights,
  TaskStatusBadge,
} from "~/components/vibeboss/taskCards/parts";
import { useTaskCardHost } from "~/components/vibeboss/taskCards/taskCardHost";

import css from "./superAgentChat.module.css";

type Priority = NonNullable<TaskCard["idea"]>["priority"];

/** Something mentioned that is not decided yet. Opens where ideas are kept. */
export function TaskIdeaCard(props: {
  readonly entry: TaskCardEntry;
  readonly onOpen: (entry: TaskCardEntry) => void;
}) {
  const { entry } = props;
  const gt = useGT();
  const m = useMessages();
  const host = useTaskCardHost();
  const { card } = entry;
  const priority = card.idea?.priority ?? "medium";
  const labels: Record<Priority, string> = {
    high: gt({ context: "how important an idea is" })`High priority`,
    medium: gt({ context: "how important an idea is" })`Medium priority`,
    low: gt({ context: "how important an idea is" })`Low priority`,
  };
  return (
    <button
      type="button"
      className={css.idea}
      aria-label={`${taskCardStateLabel("idea", m)}: ${card.title}`}
      onClick={() => props.onOpen(entry)}
    >
      <span className={css.ideaTitle}>
        <TaskSizeLights size={card.size} />
        <span dir="auto">{card.title}</span>
        <TaskStatusBadge entry={entry} />
      </span>
      <span className={css.ideaFacts}>
        {host.projectIcon(entry, css.ideaProject!)}
        <span className={css.ideaProjectName} dir="auto">
          {card.projectId === null ? gt`No project` : card.projectTitle}
        </span>
        <span className={css.priority}>
          <TaskPriorityFlag priority={priority} />
          {labels[priority]}
        </span>
        <TaskKindTag kind={card.kind} />
        <ChevronRightIcon aria-hidden />
      </span>
    </button>
  );
}
