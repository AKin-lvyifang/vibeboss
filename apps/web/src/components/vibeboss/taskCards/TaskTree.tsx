import type { TaskCard, TaskCardRole } from "@t3tools/contracts/vibebossTaskCards";
import {
  type TaskCardEntry,
  type TaskCardTreeLeaf,
  type TaskCardTreeNode,
  taskCardTree,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { T, useGT, Var } from "gt-react";
import { CheckIcon, CircleMinusIcon, FolderIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Spinner } from "~/components/ui/spinner";

import { TaskChevron, TaskStepCheck } from "./parts";
import css from "./taskCards.module.css";
import { useTaskCardHost } from "./taskCardHost";
import { TaskCutReason, TaskStepHint } from "./TaskSteps";

function RoleState(props: {
  readonly state: TaskCardRole["state"];
  readonly tone?: "info" | "current";
}) {
  const gt = useGT();
  switch (props.state) {
    case "running":
      return <Spinner aria-label={gt`In progress`} role="img" tone={props.tone ?? "info"} />;
    case "done":
      return <CheckIcon aria-label={gt`Done`} role="img" />;
    case "failed":
      return <XIcon aria-label={gt`Failed`} role="img" />;
    case "stopped":
      return <CircleMinusIcon aria-label={gt`Stopped`} role="img" />;
  }
}

/** The server sets `notPicked` once the user settled on another member's design. */
const isNotPicked = (role: TaskCardRole & { readonly notPicked?: true }) => role.notPicked === true;

function RoleEnd(props: { readonly role: TaskCardRole; readonly tone?: "info" | "current" }) {
  return isNotPicked(props.role) ? (
    <em className={css.hint}>
      <T context="a design the user did not choose">Not picked</T>
    </em>
  ) : (
    <RoleState state={props.role.state} {...(props.tone && { tone: props.tone })} />
  );
}

const leadRuns = (card: TaskCard) =>
  card.lead?.running === true && !card.roles.some((role) => role.state === "running");

/** A row that opens a thread, or plain text while there is none to open. */
function ThreadRow(props: {
  readonly className: string;
  readonly label: string;
  readonly onOpen: (() => void) | null;
  readonly children: ReactNode;
}) {
  return props.onOpen === null ? (
    <div className={props.className}>{props.children}</div>
  ) : (
    <button
      type="button"
      className={props.className}
      aria-label={props.label}
      onClick={props.onOpen}
    >
      {props.children}
    </button>
  );
}

function useRoleLabel() {
  const gt = useGT();
  return ({ brief, name }: TaskCardRole) =>
    brief === undefined
      ? gt`Open the thread of ${{ name }}`
      : gt`Open the thread of ${{ name }}: ${{ brief }}`;
}

function RoleNode(props: { readonly entry: TaskCardEntry; readonly role: TaskCardRole }) {
  const { entry, role } = props;
  const roleLabel = useRoleLabel();
  const host = useTaskCardHost();
  const { brief, name, planDone, planTotal, threadId } = role;
  return (
    <li>
      <ThreadRow
        className={css.node!}
        label={roleLabel(role)}
        onOpen={threadId === undefined ? null : () => host.openThread(entry, threadId)}
      >
        <span className={css.agent}>{host.agentIcon(entry, role)}</span>
        <span>
          <b dir="auto">{name}</b>
          {brief !== undefined && <small dir="auto">{brief}</small>}
        </span>
        <span className={css.nodeEnd}>
          {role.state === "running" &&
            !isNotPicked(role) &&
            planTotal !== undefined &&
            planTotal > 0 && (
              <small className="tabular-nums">
                <T>
                  Own steps <Var name="done">{planDone ?? 0}</Var>/
                  <Var name="total">{planTotal}</Var>
                </T>
              </small>
            )}
          <RoleEnd role={role} />
        </span>
      </ThreadRow>
    </li>
  );
}

function LeafNode(props: { readonly entry: TaskCardEntry; readonly leaf: TaskCardTreeLeaf }) {
  const { entry, leaf } = props;
  const { mark, roles, step } = leaf;
  const { agentIcon } = useTaskCardHost();
  const [chosen, setChosen] = useState<boolean | null>(null);
  // Who did a finished step is folded away; the others show it.
  const folds = mark === "done" && roles.length > 0;
  const open = !folds || (chosen ?? leaf.startsOpen);
  const doers = [...new Map(roles.map((role) => [role.driver ?? role.name, role])).values()];
  const content = (
    <>
      <TaskStepCheck mark={mark} />
      <span dir="auto">
        {mark === "cut" ? <s>{step.title}</s> : step.title}
        {mark === "cut" ? (
          <small>
            <TaskCutReason reason={step.cutReason} />
          </small>
        ) : (
          mark === "done" && step.note !== undefined && <small>{step.note}</small>
        )}
      </span>
      {folds ? (
        <span className={css.nodeEnd}>
          <span className={css.doers}>
            {doers.map((role) => (
              <span key={role.driver ?? role.name} className={css.agent}>
                {agentIcon(entry, role)}
              </span>
            ))}
          </span>
          <TaskChevron open={open} />
        </span>
      ) : (
        <span className={css.nodeEnd}>
          <TaskStepHint row={leaf} />
        </span>
      )}
    </>
  );
  return (
    <li>
      {folds ? (
        <button
          type="button"
          className={css.node}
          data-mark={mark}
          aria-expanded={open}
          onClick={() => setChosen(!open)}
        >
          {content}
        </button>
      ) : (
        <div className={css.node} data-mark={mark}>
          {content}
        </div>
      )}
      {open && roles.length > 0 && (
        <ul>
          {roles.map((role, index) => (
            <RoleNode key={role.taskId ?? role.threadId ?? index} entry={entry} role={role} />
          ))}
        </ul>
      )}
    </li>
  );
}

function PhaseNode(props: { readonly entry: TaskCardEntry; readonly phase: TaskCardTreeNode }) {
  const { entry, phase } = props;
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? phase.startsOpen;
  return (
    <li>
      <button
        type="button"
        className={css.node}
        data-mark={phase.mark}
        aria-expanded={open}
        onClick={() => setChosen(!open)}
      >
        <TaskStepCheck mark={phase.mark} />
        <span dir="auto">{phase.step.title}</span>
        <span className={css.nodeEnd}>
          <em className={css.hint}>
            {phase.done}/{phase.total}
          </em>
          <TaskChevron open={open} />
        </span>
      </button>
      {open && (
        <ul>
          {phase.children.map((leaf) => (
            <LeafNode key={leaf.step.id} entry={entry} leaf={leaf} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** Who does what: the lead, its steps, and the members on each of them. */
export function TaskTree(props: { readonly entry: TaskCardEntry; readonly card: TaskCard }) {
  const { entry, card } = props;
  const gt = useGT();
  const host = useTaskCardHost();
  const { steps, looseRoles } = taskCardTree(card);
  const { lead, leadThreadId } = card;
  const model = lead === null ? null : host.modelName(entry, lead);
  return (
    <ul className={css.branches}>
      <li>
        <ThreadRow
          className={css.node!}
          label={gt`Open the project lead's thread`}
          onOpen={leadThreadId === null ? null : () => host.openThread(entry, leadThreadId)}
        >
          <span className={css.agent}>{host.agentIcon(entry, lead ?? {})}</span>
          <span>
            <b>
              <T>Project lead</T>
            </b>
            {model !== null && <small>{model}</small>}
          </span>
          <span className={css.nodeEnd}>{leadRuns(card) && <RoleState state="running" />}</span>
        </ThreadRow>
        {steps.length + looseRoles.length > 0 && (
          <ul>
            {steps.map((step) =>
              step.children.length > 0 ? (
                <PhaseNode key={step.step.id} entry={entry} phase={step} />
              ) : (
                <LeafNode key={step.step.id} entry={entry} leaf={step} />
              ),
            )}
            {looseRoles.map((role, index) => (
              <RoleNode key={role.taskId ?? role.threadId ?? index} entry={entry} role={role} />
            ))}
          </ul>
        )}
      </li>
    </ul>
  );
}

/** The same people as one flat list, for the details, where the steps are already spelled out. */
export function TaskTeam(props: { readonly entry: TaskCardEntry; readonly card: TaskCard }) {
  const { entry, card } = props;
  const roleLabel = useRoleLabel();
  const gt = useGT();
  const host = useTaskCardHost();
  const { lead, leadThreadId } = card;
  const model = lead === null ? null : host.modelName(entry, lead);
  return (
    <div className={css.team}>
      <div>
        {host.projectIcon(entry, css.projectIcon!) ?? <FolderIcon className="size-3.5" />}
        <span className="truncate" dir="auto">
          {card.projectTitle}
        </span>
      </div>
      <button
        type="button"
        data-lead=""
        disabled={leadThreadId === null}
        aria-label={gt`Open the project lead's thread`}
        onClick={() => leadThreadId !== null && host.openThread(entry, leadThreadId)}
      >
        <span className={css.agent}>{host.agentIcon(entry, lead ?? {})}</span>
        <span>
          <b>
            <T>Project lead</T>
          </b>
          {model !== null && <small>{model}</small>}
        </span>
        <span className={css.nodeEnd}>
          {leadRuns(card) && <RoleState state="running" tone="current" />}
        </span>
      </button>
      {card.roles.map((role, index) => (
        <button
          key={role.taskId ?? role.threadId ?? index}
          type="button"
          disabled={role.threadId === undefined}
          aria-label={roleLabel(role)}
          onClick={() => role.threadId !== undefined && host.openThread(entry, role.threadId)}
        >
          <span className={css.agent}>{host.agentIcon(entry, role)}</span>
          <span>
            <b dir="auto">{role.name}</b>
            {role.brief !== undefined && <small dir="auto">{role.brief}</small>}
          </span>
          <span className={css.nodeEnd}>
            <RoleEnd role={role} tone="current" />
          </span>
        </button>
      ))}
    </div>
  );
}
