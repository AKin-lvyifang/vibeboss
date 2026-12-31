import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import { type TaskCardEntry, taskCardPrompt } from "@t3tools/client-runtime/vibeboss-task-cards";
import {
  taskCardQuestionText,
  taskCardStatusText,
} from "@t3tools/client-runtime/vibeboss-task-card-text";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";

import { Button } from "~/components/ui/button";
import { observeResize } from "~/lib/observeResize";

import {
  TaskKindTag,
  TaskMachineTag,
  TaskPullRequestChip,
  TaskSizeLights,
  TaskStatusBadge,
  useTaskProjectName,
} from "./parts";
import css from "./taskCards.module.css";
import { useTaskCardHost } from "./taskCardHost";
import { TaskProjectIcon } from "./TaskPanelCard";
import { TaskAnswers } from "./TaskPrompt";
import { TaskStepPreview } from "./TaskSteps";

function showMore(body: HTMLElement, always: boolean) {
  const text = body.querySelector("p");
  const more = body.querySelector<HTMLElement>("[data-more]");
  if (text && more) more.hidden = !always && text.scrollHeight <= text.clientHeight + 2;
}

/** Shows "more" only when the text or the steps do not fit the fixed height. */
function useMoreWhenCut(always: boolean) {
  const body = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Whether the text is cut is known only after layout, and any render can change it.
  useLayoutEffect(() => {
    if (body.current !== null) showMore(body.current, always);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The width of the conversation decides how much text fits.
  useLayoutEffect(() => {
    const element = body.current;
    if (element === null) return;
    return observeResize(element, () => showMore(element, always));
  }, [always]);
  return body;
}

/** The project, the computer and the pull request, on a line of their own. */
export function TaskProjectRow({ entry }: { readonly entry: TaskCardEntry }) {
  const project = useTaskProjectName(entry.card);
  return (
    <div className={css.projectRow}>
      <TaskProjectIcon entry={entry} className={css.projectIcon!} />
      <span className={css.projectName} dir="auto">
        {project}
      </span>
      <TaskMachineTag entry={entry} />
      <div className={css.spring} />
      <TaskPullRequestChip entry={entry} />
    </div>
  );
}

/** Sends a drafted task to its project. */
export function TaskDispatchButton({ entry }: { readonly entry: TaskCardEntry }) {
  const host = useTaskCardHost();
  return (
    <Button
      size="card"
      disabled={
        !host.machine(entry.environmentId).online ||
        host.isBusy(entry) ||
        !host.may(entry, "dispatch")
      }
      onClick={() => host.run(entry, { kind: "dispatch" })}
    >
      <T context="send a drafted task to its project">Send out</T>
    </Button>
  );
}

function ChatButtons({ entry }: { readonly entry: TaskCardEntry }) {
  const host = useTaskCardHost();
  const { card } = entry;
  const { leadThreadId, status } = card;
  if (taskCardPrompt(card) !== null) return <TaskAnswers entry={entry} />;
  if (status === "draft") return <TaskDispatchButton entry={entry} />;
  // A merge or a conflict that is being solved cannot be called back.
  if (card.activity === "merging" || card.activity === "resolving") return null;
  return (
    <>
      {status === "running" && host.machine(entry.environmentId).online && (
        <Button
          size="card-text"
          variant="ghost-muted"
          disabled={host.isBusy(entry) || !host.may(entry, "move")}
          onClick={() => host.run(entry, { kind: "move", to: "recall" })}
        >
          <T context="take back a task that was sent out">Take back</T>
        </Button>
      )}
      {leadThreadId !== null && (
        <Button size="card" variant="outline" onClick={() => host.openThread(entry, leadThreadId)}>
          <T>Open thread</T>
        </Button>
      )}
    </>
  );
}

/**
 * A task in a conversation. Its height never changes, so what is above and below stays put while
 * the task goes on; what does not fit opens in the details.
 */
export function TaskChatCard(props: {
  readonly entry: TaskCardEntry;
  /** The full card, once it was read. */
  readonly detail: TaskCard | null;
  /** Stands in for "Send out" on a draft that asks nothing. Null leaves the button out. */
  readonly draftAction?: ReactNode;
}) {
  const { entry, detail, draftAction } = props;
  const gt = useGT();
  const m = useMessages();
  const host = useTaskCardHost();
  const { card } = entry;
  const { planVersion: version, title } = card;
  const steps = detail?.steps ?? [];
  const code = card.ask?.code;
  const showsSteps = steps.length > 0 && code === undefined;
  const count = steps.filter((step) => step.state !== "cut").length;
  const body = useMoreWhenCut(steps.length > 0 && count > 3);
  const asks = taskCardPrompt(card) !== null;
  const ownAction = !asks && card.status === "draft" ? draftAction : undefined;
  const bare =
    !asks &&
    (ownAction === null ||
      card.activity === "merging" ||
      card.activity === "resolving" ||
      (card.status !== "draft" && card.leadThreadId === null));
  return (
    <div className={css.chatFrame}>
      <article className={css.chatCard}>
        <button
          type="button"
          className={css.hit}
          aria-label={gt`Task details: ${{ title }}`}
          onClick={() => host.openDetails(entry)}
        />
        <div className={css.kindRow}>
          <TaskSizeLights size={card.size} />
          <TaskKindTag kind={card.kind} />
          <div className={css.spring} />
          {version > 1 && (
            <span className={css.version}>
              <T>
                Version <Var name="version">{version}</Var>
              </T>
            </span>
          )}
          <TaskStatusBadge entry={entry} />
        </div>
        <div className={css.chatTitle} dir="auto">
          {title}
        </div>
        <TaskProjectRow entry={entry} />
        <div ref={body} className={css.chatBody}>
          <p
            dir="auto"
            style={{ WebkitLineClamp: steps.length > 0 ? 1 : code === undefined ? 4 : 2 }}
          >
            {detail?.description}
          </p>
          {code !== undefined && (
            <code className={css.command} dir="ltr">
              {code}
            </code>
          )}
          {showsSteps && detail !== null && <TaskStepPreview card={detail} />}
          <button
            type="button"
            className={css.more}
            data-more
            data-steps={showsSteps || undefined}
            tabIndex={-1}
            onClick={() => host.openDetails(entry)}
          >
            {steps.length === 0 || count <= 3
              ? gt({ context: "show the rest of a task" })`More`
              : steps[0]?.children === undefined
                ? gt`More, ${plural({ count }, { other: part`${{ count }} steps` })}`
                : gt`More, ${plural({ count }, { other: part`${{ count }} phases` })}`}
          </button>
        </div>
        <div className={css.chatFoot} data-bare={bare || undefined}>
          <span className={css.saying} data-question={asks || undefined} dir="auto">
            {asks
              ? taskCardQuestionText(card, m)
              : taskCardStatusText(card, { resolve: m, formatWhen: host.formatWhen })}
          </span>
          {!bare && <div className={css.buttons}>{ownAction ?? <ChatButtons entry={entry} />}</div>}
        </div>
      </article>
    </div>
  );
}
