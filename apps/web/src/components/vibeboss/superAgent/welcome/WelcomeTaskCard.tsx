import { type TaskCardEntry, taskCardKey } from "@t3tools/client-runtime/vibeboss-task-cards";
import { taskCardSizeLabel } from "@t3tools/client-runtime/vibeboss-task-card-text";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TaskCard, TaskCardSummary } from "@t3tools/contracts/vibebossTaskCards";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  TaskKindTag,
  TaskSizeLights,
  TaskStatusBadge,
  TaskStepCheck,
} from "~/components/vibeboss/taskCards/parts";
import {
  type TaskCardHost,
  TaskCardHostProvider,
} from "~/components/vibeboss/taskCards/taskCardHost";
import cardCss from "~/components/vibeboss/taskCards/taskCards.module.css";
import { TaskStepPreview } from "~/components/vibeboss/taskCards/TaskSteps";
import { cn } from "~/lib/utils";

import css from "./superAgentWelcome.module.css";

/** The badge asks only this of the app. Nothing on the sample card is sent anywhere. */
const SAMPLE_HOST = {
  machine: () => ({ label: "", kind: "server", online: true }),
} as Pick<TaskCardHost, "machine"> as TaskCardHost;

const STEP_MS = 2_200;
/** Fixing, QA, waiting for the user, merged. */
type Stage = 0 | 1 | 2 | 3;
const STATUS: readonly TaskCardSummary["status"][] = ["running", "running", "confirm", "done"];

const SAMPLE_AT = "2027-01-01T00:00:00.000Z";
function sampleCard(
  stage: Stage,
  title: string,
  projectTitle: string,
  steps: ReadonlyArray<string>,
): TaskCard {
  const states = steps.map((_, index) =>
    index < stage ? ("done" as const) : index === stage ? ("doing" as const) : ("todo" as const),
  );
  return {
    id: "welcome-sample",
    number: 1,
    revision: 1,
    projectId: null,
    projectTitle,
    title,
    kind: "bug",
    size: "small",
    status: STATUS[stage]!,
    statusLine: null,
    working: [],
    reworkCount: 0,
    ask: null,
    waiting: null,
    planVersion: 1,
    provisional: false,
    asksAt: ["merge"],
    stepsDone: stage,
    stepsTotal: steps.length,
    stepMarks: states,
    pullRequest: null,
    pullRequestCount: 0,
    leadThreadId: null,
    followed: true,
    origin: "superAgent",
    idea: null,
    unread: false,
    settledAt: null,
    startedAt: SAMPLE_AT,
    finishedAt: null,
    createdAt: SAMPLE_AT,
    updatedAt: SAMPLE_AT,
    description: title,
    steps: steps.map((name, index) => ({
      id: `s${index + 1}`,
      title: name,
      state: states[index]!,
      ask: index === steps.length - 1,
    })),
    gates: [],
    changes: [],
    qa: null,
    report: null,
    picks: [],
    grants: [],
    roles: [],
    lead: null,
    pullRequests: [],
  };
}

type Part = "size" | "status" | "steps";

/** A task card that goes through its steps by itself and stops where the user decides. */
export function WelcomeTaskCard(props: {
  readonly environmentId: EnvironmentId;
  readonly project: { readonly title: string; readonly icon: ReactNode };
}) {
  const { environmentId, project } = props;
  const gt = useGT();
  const m = useMessages();
  const [stage, setStage] = useState<Stage>(0);
  const [held, setHeld] = useState(false);
  const [lit, setLit] = useState<Part | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sample card plays on a timer
  useEffect(() => {
    if (stage > 1) return;
    const timer = setTimeout(() => setStage(stage === 0 ? 1 : 2), STEP_MS);
    return () => clearTimeout(timer);
  }, [stage]);

  const card = sampleCard(stage, gt`Pasting images on phones fails`, project.title, [
    gt({ context: "step of a sample task" })`Fix and self-test`,
    gt({ context: "step of a sample task" })`QA check`,
    gt({ context: "step of a sample task" })`Merge`,
  ]);
  const entryOf = (shown: TaskCardSummary): TaskCardEntry => ({
    key: taskCardKey(environmentId, shown.id),
    environmentId,
    online: true,
    card: shown,
  });
  const point = (part: Part) => ({
    onMouseEnter: () => setLit(part),
    onMouseLeave: () => setLit(null),
  });
  const saying =
    stage === 0
      ? gt`backend is fixing it`
      : stage === 1
        ? gt`QA is checking it`
        : stage === 3
          ? gt({ context: "state of a pull request" })`Merged`
          : held
            ? gt`The PR stays open, merge whenever you like`
            : gt`QA passed. Merge it?`;
  return (
    <TaskCardHostProvider value={SAMPLE_HOST}>
      <div className={cn(cardCss.chatFrame, css.cardFrame)}>
        <div className={cardCss.chatCard} data-lit={lit ?? undefined}>
          <div className={cardCss.kindRow}>
            <span className="inline-flex" data-part="size">
              <TaskSizeLights size="small" />
            </span>
            <TaskKindTag kind="bug" />
            <div className={cardCss.spring} />
            <span className="inline-flex" data-part="status">
              <TaskStatusBadge entry={entryOf(card)} />
            </span>
          </div>
          <div className={cardCss.chatTitle}>{card.title}</div>
          <div className={cardCss.projectRow}>
            {project.icon}
            <span className={cardCss.projectName} dir="auto">
              {project.title}
            </span>
          </div>
          <div className={cardCss.chatBody} data-part="steps">
            <TaskStepPreview card={card} />
          </div>
          <div className={cardCss.chatFoot} data-bare={stage < 2 || undefined}>
            <span className={cardCss.saying} data-question={stage === 2 || undefined}>
              {saying}
            </span>
            {stage === 2 && (
              <div className={cardCss.buttons}>
                {!held && (
                  <Button size="card-text" variant="ghost-muted" onClick={() => setHeld(true)}>
                    <T context="answer to a question about merging">Not now</T>
                  </Button>
                )}
                <Button size="card" onClick={() => setStage(3)}>
                  <T context="merge a pull request">Merge</T>
                </Button>
              </div>
            )}
            {stage === 3 && (
              <div className={cardCss.buttons}>
                <Button
                  size="card-text"
                  variant="ghost-muted"
                  onClick={() => {
                    setHeld(false);
                    setStage(0);
                  }}
                >
                  <T context="show the sample task from the start">Play again</T>
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
      <dl className={css.legend}>
        <div {...point("size")}>
          <dt>
            {(["large", "medium", "small"] as const).map((size) => (
              <span key={size}>
                <TaskSizeLights size={size} />
                <span aria-hidden>{taskCardSizeLabel(size, m)}</span>
              </span>
            ))}
          </dt>
          <dd>
            <T>How large the task is</T>
          </dd>
        </div>
        <div {...point("status")}>
          <dt>
            <TaskStatusBadge entry={entryOf({ ...card, status: "running" })} />
            <TaskStatusBadge entry={entryOf({ ...card, status: "confirm" })} />
          </dt>
          <dd>
            <T>Where it is now</T>
          </dd>
        </div>
        <div {...point("steps")}>
          <dt>
            <TaskStepCheck mark="done" />
            <TaskStepCheck mark="now" />
            <TaskStepCheck mark="none" />
          </dt>
          <dd>
            <T>Checked off step by step</T>
          </dd>
        </div>
        <div {...point("steps")}>
          <dt>
            <T context="a step that stops for the user">Ask first</T>
          </dt>
          <dd>
            <T>Stops at this step for you to decide</T>
          </dd>
        </div>
      </dl>
    </TaskCardHostProvider>
  );
}
