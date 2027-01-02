import { standingDecisions, type TaskCardDecision } from "@t3tools/contracts/vibebossTaskCards";
import { useGT } from "gt-react";
import { useState } from "react";

import { TaskChevron } from "./parts";
import css from "./taskCards.module.css";
import { localDay, useTaskDates } from "./taskDates";

/** Leaves the cards next to an open one in view. */
const PREVIEW = 3;

export function useTaskDecisionsTitle(): string {
  const gt = useGT();
  return gt({
    context: "heading of a task, what the user settled while it was being done",
  })`Decisions`;
}

function Decision(props: ReturnType<typeof standingDecisions>[number] & { readonly day?: string }) {
  const { decision, earlier, day } = props;
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <li>
      {day !== undefined && <time>{day}</time>}
      <span dir="auto">
        {decision.text}
        {earlier.length > 0 && (
          <button
            type="button"
            className={css.formerToggle}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {gt({
              context: "button, shows what a decision was before the user changed their mind",
            })`${{ count: earlier.length }} before`}
            <TaskChevron open={open} />
          </button>
        )}
        {open && earlier.map(({ id, text }) => <s key={id}>{text}</s>)}
      </span>
    </li>
  );
}

/** What the user settled, newest first. `full` lists all of it with dates, for the details. */
export function TaskDecisions(props: {
  readonly decisions: ReadonlyArray<TaskCardDecision> | undefined;
  readonly full?: boolean;
}) {
  const { decisions, full = false } = props;
  const gt = useGT();
  const dates = useTaskDates();
  const [all, setAll] = useState(full);
  const standing = standingDecisions(decisions);
  const shown = all ? standing : standing.slice(0, PREVIEW);
  const rest = standing.length - shown.length;
  return (
    <>
      <ul className={css.decisions} data-dated={full || undefined}>
        {shown.map((row) => (
          <Decision
            key={row.decision.id}
            {...row}
            {...(full && { day: dates.day(localDay(row.decision.at)) })}
          />
        ))}
      </ul>
      {rest > 0 && (
        <button type="button" className={css.restButton} onClick={() => setAll(true)}>
          {gt({ context: "button, shows the rest of a list" })`${{ count: rest }} more`}
        </button>
      )}
    </>
  );
}
