import type { TaskCardPullRequest } from "@t3tools/contracts/vibebossTaskCards";
import {
  type TaskCardEntry,
  taskCardPullRequestAction,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import {
  taskCardPullRequestActionLabel,
  taskCardPullRequestFact,
  taskCardPullRequestLabel,
} from "@t3tools/client-runtime/vibeboss-task-card-text";
import { useMessages } from "gt-react";
import { CircleCheckIcon } from "lucide-react";

import { TaskPullRequestIcon, taskPullRequestColor } from "./parts";
import css from "./taskCards.module.css";
import { useTaskCardHost } from "./taskCardHost";

/** A pull request with where it stands and the one thing to do about it. */
export function TaskPullRequestRow(props: {
  readonly entry: TaskCardEntry;
  readonly pullRequest: TaskCardPullRequest;
  /** The question above already offers the action. */
  readonly asked: boolean;
}) {
  const { entry, pullRequest } = props;
  const host = useTaskCardHost();
  const m = useMessages();
  const fact = taskCardPullRequestFact(pullRequest, m);
  const { online } = host.machine(entry.environmentId);
  const action = props.asked || !online ? null : taskCardPullRequestAction(entry.card, pullRequest);
  return (
    <div className={css.prLine}>
      <button
        type="button"
        className={css.prTitle}
        onClick={() => host.openPullRequest(entry, pullRequest)}
      >
        <TaskPullRequestIcon state={pullRequest.state} />
        <span dir="auto">{pullRequest.title}</span>
      </button>
      <div className={css.prFacts}>
        <span>#{pullRequest.number}</span>
        <span className={taskPullRequestColor(pullRequest.state)}>
          {taskCardPullRequestLabel(pullRequest.state, m)}
        </span>
        {fact !== null && (
          <span>
            {fact.passed && <CircleCheckIcon aria-hidden className="text-success" />}
            {fact.text}
          </span>
        )}
        <div className={css.spring} />
        {action !== null && (
          <button
            type="button"
            className={css.prAction}
            data-tone={action === "resolve" || action === "fix" ? "problem" : undefined}
            disabled={host.isBusy(entry) || !host.may(entry, "pullRequest")}
            onClick={() => host.run(entry, { kind: "pullRequest", pullRequest, action })}
          >
            {taskCardPullRequestActionLabel(action, m)}
          </button>
        )}
      </div>
    </div>
  );
}
