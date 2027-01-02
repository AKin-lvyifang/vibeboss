import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import {
  type TaskCardEntry,
  type TaskCardStepRow,
  taskCardStepRows,
  taskCardStepWindow,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { taskCardGateLabel } from "@t3tools/client-runtime/vibeboss-task-card-text";
import { T, useGT, useMessages, Var } from "gt-react";
import { CirclePauseIcon } from "lucide-react";

import { cn } from "~/lib/utils";

import { TaskStepCheck } from "./parts";
import css from "./taskCards.module.css";
import { type TaskCardCommand, useTaskCardHost } from "./taskCardHost";

/** Says that a step waits for the user, or will. */
export function TaskStepHint({ row }: { readonly row: TaskCardStepRow }) {
  const { step, mark } = row;
  if (mark === "waiting") {
    return (
      <em className={css.hint} data-hot>
        {step.gate === "check" ? (
          <T context="task card status">Needs review</T>
        ) : (
          <T context="task card status">Needs answer</T>
        )}
      </em>
    );
  }
  if (!step.ask || mark === "done" || mark === "cut" || mark === "failed") return null;
  return (
    <em className={css.hint}>
      <T context="a step that stops for the user">Ask first</T>
    </em>
  );
}

/** The three steps around the one the work is on, for a card of fixed height. */
export function TaskStepPreview({ card }: { readonly card: TaskCard }) {
  return (
    <ol className={css.preview}>
      {taskCardStepWindow(taskCardStepRows(card)).map((row) => (
        <li key={row.step.id} data-mark={row.mark}>
          <TaskStepCheck mark={row.mark} />
          <span className={css.stepNumber}>{row.number}</span>
          <span className={css.stepTitle} dir="auto">
            {row.step.title}
          </span>
          {row.children.length > 0 ? (
            <em className={css.hint}>
              {row.done}/{row.total}
            </em>
          ) : (
            <TaskStepHint row={row} />
          )}
        </li>
      ))}
    </ol>
  );
}

function AskToggle(props: {
  readonly entry: TaskCardEntry;
  readonly label: string;
  readonly ask: boolean;
  readonly target: Extract<TaskCardCommand, { kind: "setAsk" }>["target"];
}) {
  const { entry, label, ask, target } = props;
  const gt = useGT();
  const host = useTaskCardHost();
  const { online } = host.machine(entry.environmentId);
  const word = ask
    ? gt({ context: "a step that stops for the user" })`Ask first`
    : gt({ context: "a step that goes on by itself" })`Automatic`;
  return (
    <button
      type="button"
      className={cn(css.toggle, ask && "min-w-[70px]")}
      data-tone={ask ? "ask" : undefined}
      aria-pressed={ask}
      aria-label={gt`${{ step: label }}: ${{ setting: word }}`}
      disabled={!online || host.isBusy(entry) || !host.may(entry, "setAsk")}
      onClick={() => host.run(entry, { kind: "setAsk", target, ask: !ask })}
    >
      {ask && <CirclePauseIcon aria-hidden />}
      {word}
    </button>
  );
}

function StepLine(props: {
  readonly entry: TaskCardEntry;
  readonly row: TaskCardStepRow;
  readonly child?: boolean;
}) {
  const { entry, row } = props;
  const { step, mark } = row;
  const { cutReason, note } = step;
  // Work that has not been sent out has nothing to change yet.
  const settable =
    mark !== "done" &&
    mark !== "cut" &&
    mark !== "waiting" &&
    !["idea", "draft"].includes(entry.card.status);
  return (
    <li data-mark={mark} data-child={props.child || undefined}>
      <TaskStepCheck mark={mark} />
      <span className={css.stepNumber}>{row.number}</span>
      <span dir="auto">
        {mark === "cut" ? <s>{step.title}</s> : step.title}
        {mark === "cut" && (
          <small>
            <TaskCutReason reason={cutReason} />
          </small>
        )}
        {note !== undefined && <small>{note}</small>}
      </span>
      {settable ? (
        <AskToggle entry={entry} label={step.title} ask={step.ask} target={{ stepId: step.id }} />
      ) : (
        <TaskStepHint row={row} />
      )}
    </li>
  );
}

export function TaskCutReason({ reason }: { readonly reason: string | undefined }) {
  return reason === undefined ? (
    <T context="a step that was dropped">Dropped</T>
  ) : (
    <T context="a step that was dropped">
      Dropped: <Var name="reason">{reason}</Var>
    </T>
  );
}

/** Every step with its note, and whether it asks the user first. */
export function TaskStepList(props: { readonly entry: TaskCardEntry; readonly card: TaskCard }) {
  const { entry, card } = props;
  return (
    <ol className={css.steps}>
      {taskCardStepRows(card).flatMap((row) =>
        row.children.length === 0
          ? [<StepLine key={row.step.id} entry={entry} row={row} />]
          : [
              <li key={row.step.id} data-mark={row.mark} data-phase>
                <TaskStepCheck mark={row.mark} />
                <span className={css.stepNumber}>{row.number}</span>
                <span dir="auto">{row.step.title}</span>
                <em className={css.hint}>
                  {row.done}/{row.total}
                </em>
              </li>,
              ...row.children.map((child) => (
                <StepLine key={child.step.id} entry={entry} row={child} child />
              )),
            ],
      )}
    </ol>
  );
}

/** Small tasks have no steps, but where they stop can still be chosen. */
export function TaskGateList(props: { readonly entry: TaskCardEntry; readonly card: TaskCard }) {
  const m = useMessages();
  return (
    <ol className={css.steps}>
      {props.card.gates.map(({ gate, ask }) => {
        const label = taskCardGateLabel(gate, m);
        return (
          <li key={gate}>
            <span className="first-letter:uppercase">{label}</span>
            <AskToggle entry={props.entry} label={label} ask={ask} target={{ gate }} />
          </li>
        );
      })}
    </ol>
  );
}
