import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import {
  isTaskCardFinished,
  type TaskCardEntry,
  taskCardPrompt,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import {
  taskCardQuestionText,
  taskCardStatusText,
} from "@t3tools/client-runtime/vibeboss-task-card-text";
import { textDirection } from "@t3tools/shared/textDirection";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, MessageSquareTextIcon } from "lucide-react";
import { type RefObject, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Spinner } from "~/components/ui/spinner";

import { TaskKindTag, TaskSizeLights, TaskStatusBadge } from "./parts";
import css from "./taskCards.module.css";
import { useTaskCardHost } from "./taskCardHost";
import { TaskDispatchButton, TaskProjectRow } from "./TaskChatCard";
import { TaskFollowToggle, TaskWaitingButton } from "./TaskPanelCard";
import { TaskDecisions, useTaskDecisionsTitle } from "./TaskDecisions";
import { TaskAnswers } from "./TaskPrompt";
import { TaskPullRequestRow } from "./TaskPullRequestRow";
import { TaskGateList, TaskStepList } from "./TaskSteps";
import { TaskTeam } from "./TaskTree";

/** How often the plan changed, what the user said then, and which steps came and went. */
export function TaskChanges({ card }: { readonly card: TaskCard }) {
  const gt = useGT();
  const { formatWhen } = useTaskCardHost();
  const count = card.changes.length;
  if (count === 0) return null;
  return (
    <>
      <h3>
        {gt`${plural({ count }, { one: "Changed once", other: part`Changed ${{ count }} times` })}`}
      </h3>
      {card.changes.map((change) => (
        <div key={change.at} className={css.change}>
          <b>{formatWhen(change.at)}</b>
          <div>
            {change.quote !== null && <p dir="auto">“{change.quote}”</p>}
            {change.removed.map((title) => (
              <small key={title}>{gt`Dropped: ${{ title }}`}</small>
            ))}
            {change.added.map((title) => (
              <small key={title}>{gt`Added: ${{ title }}`}</small>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

/** Said of a task the user started with the project's lead, not with the Super Agent. */
export function TaskOriginLine({ entry }: { readonly entry: TaskCardEntry }) {
  const { card } = entry;
  if (card.origin !== "lead" || isTaskCardFinished(card)) return null;
  return (
    <div className={css.origin}>
      <MessageSquareTextIcon aria-hidden />
      <span>
        {card.followed ? (
          <T>Started with the project lead. The Super Agent hears when it is done</T>
        ) : (
          <T>Started with the project lead. The Super Agent does not hear when it is done</T>
        )}
      </span>
      <TaskFollowToggle entry={entry} />
    </div>
  );
}

function Report({ report }: { readonly report: NonNullable<TaskCard["report"]> }) {
  const gt = useGT();
  const none = gt({ context: "nothing to report here" })`None`;
  const rows: ReadonlyArray<readonly [string, string]> = [
    [gt`Result`, report.outcome],
    [gt`What was done`, report.done],
    [gt`How it was checked`, report.verified],
    [gt`Differences from the request`, report.deviations ?? none],
    [gt`Risks`, report.risks ?? none],
    [gt`Still to decide`, report.openQuestions ?? none],
    [gt`Where the project stands`, report.projectState ?? none],
  ];
  return (
    <dl className={css.report}>
      {rows.map(([name, text]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd dir="auto">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function Details(props: {
  readonly entry: TaskCardEntry;
  readonly detail: TaskCard | null;
  readonly report: boolean;
  readonly headRef: RefObject<HTMLDivElement | null>;
}) {
  const { entry, detail } = props;
  const [reportOpen, setReportOpen] = useState(props.report);
  const host = useTaskCardHost();
  const m = useMessages();
  const decisionsTitle = useTaskDecisionsTitle();
  const { card } = entry;
  const { online } = host.machine(entry.environmentId);
  const { leadThreadId, status } = card;
  const asks = taskCardPrompt(card) !== null;
  const reworkable = status === "done" && online && !host.isHere(entry);
  const offersMore = asks || reworkable || (status === "waiting" && online);
  const pullRequests = detail?.pullRequests ?? [];
  const settable = !isTaskCardFinished(card) && !["draft", "idea", "check"].includes(status);
  return (
    <>
      <div ref={props.headRef} className={css.dialogHead}>
        <div className={css.kindRow}>
          <TaskSizeLights size={card.size} />
          <TaskKindTag kind={card.kind} />
          <TaskStatusBadge entry={entry} />
        </div>
        <DialogTitle dir={textDirection(card.title)}>{card.title}</DialogTitle>
        <TaskProjectRow entry={entry} />
      </div>
      <ScrollArea scrollFade>
        <div className={css.dialogBody}>
          {detail === null ? (
            <Spinner tone="muted" size="md" />
          ) : (
            <>
              {detail.description.split("\n").map((line, index) => (
                // Paragraphs of one text, which only change together.
                // oxlint-disable-next-line react/no-array-index-key
                <p key={index} dir="auto">
                  {line}
                </p>
              ))}
              {card.ask?.code !== undefined && (
                <code className={css.command} dir="ltr">
                  {card.ask.code}
                </code>
              )}
              {detail.steps.length > 0 ? (
                <>
                  <h3>
                    <T>Steps</T>
                    <span>
                      {card.stepsDone}/{card.stepsTotal}
                    </span>
                  </h3>
                  <TaskStepList entry={entry} card={detail} />
                </>
              ) : (
                settable &&
                !asks &&
                detail.gates.length > 0 && (
                  <>
                    <h3>
                      <T>Which steps ask you first</T>
                    </h3>
                    <TaskGateList entry={entry} card={detail} />
                  </>
                )
              )}
              {detail.decisions !== undefined && detail.decisions.length > 0 && (
                <>
                  <h3>{decisionsTitle}</h3>
                  <TaskDecisions decisions={detail.decisions} full />
                </>
              )}
              <TaskChanges card={detail} />
              {pullRequests.length > 0 && (
                <h3>
                  <T>PR</T>
                </h3>
              )}
              {pullRequests.map((pullRequest) => (
                <TaskPullRequestRow
                  key={`${pullRequest.repository}#${pullRequest.number}`}
                  entry={entry}
                  pullRequest={pullRequest}
                  asked={asks}
                />
              ))}
              {detail.report !== null && (
                <>
                  <button
                    type="button"
                    className={css.reportToggle}
                    aria-expanded={reportOpen}
                    ref={(element) => {
                      if (element !== null && props.report) element.scrollIntoView();
                    }}
                    onClick={() => setReportOpen(!reportOpen)}
                  >
                    <T>Full report</T>
                    {reportOpen ? (
                      <ChevronDownIcon aria-hidden />
                    ) : (
                      <ChevronRightIcon aria-hidden />
                    )}
                  </button>
                  {reportOpen && <Report report={detail.report} />}
                </>
              )}
              <TaskOriginLine entry={entry} />
              {detail.roles.length > 0 && (
                <>
                  <h3>
                    <T>Agents taking part</T>
                  </h3>
                  <TaskTeam entry={entry} card={detail} />
                </>
              )}
            </>
          )}
        </div>
      </ScrollArea>
      <div className={css.dialogFoot}>
        <span
          className={css.saying}
          data-question={(asks && status !== "check") || undefined}
          dir="auto"
        >
          {asks
            ? taskCardQuestionText(card, m)
            : taskCardStatusText(card, { resolve: m, formatWhen: host.formatWhen })}
        </span>
        <div className={css.buttons}>
          {leadThreadId !== null && (
            <Button
              size={offersMore ? "card-text" : "card"}
              variant={offersMore ? "ghost-muted" : "outline"}
              onClick={() => host.openThread(entry, leadThreadId)}
            >
              <T>Open thread</T>
            </Button>
          )}
          {(status === "draft" || status === "idea") && <TaskDispatchButton entry={entry} />}
          {asks && <TaskAnswers entry={entry} inDetails />}
          {status === "waiting" && <TaskWaitingButton entry={entry} size="card" />}
          {reworkable && (
            <Button
              size="card"
              variant="outline"
              disabled={!host.may(entry, "rework")}
              onClick={() => host.startRework(entry)}
            >
              <T context="send finished work back">Rework</T>
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

/** Everything a task holds: the text, the steps, what changed, the report and who took part. */
export function TaskDetailsDialog(props: {
  /** Null keeps it closed. */
  readonly entry: TaskCardEntry | null;
  readonly detail: TaskCard | null;
  /** Opens on the report, for "View report". */
  readonly report: boolean;
  readonly onClose: () => void;
}) {
  const { entry } = props;
  // Closing fades out what was shown, not an empty frame.
  const [shown, setShown] = useState(props);
  const headRef = useRef<HTMLDivElement>(null);
  if (entry !== null && (entry !== shown.entry || props.detail !== shown.detail)) setShown(props);
  return (
    <Dialog open={entry !== null} onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup
        // Margins center it. Aligning it instead leaves it no set height, and its text cannot scroll.
        className="max-h-[min(760px,100%)] max-w-150 overflow-hidden sm:my-[max(0px,calc(50dvh-1rem-380px))] max-sm:max-h-[92dvh]"
        // The first button is a pull request, which would open its preview.
        initialFocus={() => headRef.current?.parentElement ?? true}
      >
        {shown.entry !== null && (
          <Details
            key={`${shown.entry.key}:${shown.report}`}
            entry={shown.entry}
            detail={shown.detail}
            report={shown.report}
            headRef={headRef}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
