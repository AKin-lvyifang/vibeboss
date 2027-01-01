import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import {
  type TaskCardEntry,
  type TaskCardPromptButton,
  taskCardPrompt,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import {
  taskCardAnswerLabel,
  taskCardNote,
  taskCardQuestionText,
} from "@t3tools/client-runtime/vibeboss-task-card-text";
import { T, useGT, useMessages } from "gt-react";
import type { KeyboardEvent } from "react";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { textDirection } from "@t3tools/shared/textDirection";

import { TaskLineCounts, TaskOfflineNote } from "./parts";
import css from "./taskCards.module.css";
import { useTaskCardHost } from "./taskCardHost";

/** The buttons under a question. Lists, conversations and the details all draw these. */
export function TaskAnswers(props: {
  readonly entry: TaskCardEntry;
  /** Leaves out the ways into the details, where they are drawn in there. */
  readonly inDetails?: boolean;
  /** Leaves out every way to look at something, beside the thing itself. */
  readonly answersOnly?: boolean;
  /** In the panel a way to look at something is 2px wider than in a conversation. */
  readonly inPanel?: boolean;
}) {
  const { entry, inDetails = false, answersOnly = false, inPanel = false } = props;
  const host = useTaskCardHost();
  const m = useMessages();
  const { card } = entry;
  const prompt = taskCardPrompt(card);
  if (prompt === null) return null;
  if (!host.machine(entry.environmentId).online) return <TaskOfflineNote entry={entry} />;
  const press = ({ action }: TaskCardPromptButton) => {
    switch (action.kind) {
      case "option":
        if (prompt.ask !== null) {
          host.run(entry, { kind: "answer", askId: prompt.ask.id, optionId: action.optionId });
        }
        return;
      case "pullRequest":
        if (card.pullRequest !== null) {
          host.run(entry, {
            kind: "pullRequest",
            pullRequest: card.pullRequest,
            action: action.action,
          });
        }
        return;
      case "rework":
        host.setRework({ key: entry.key, text: "" });
        return;
      case "view":
        if (action.target === "pullRequest") {
          if (card.pullRequest !== null) host.openPullRequest(entry, card.pullRequest);
        } else if (action.target === "report" || action.target === "details") {
          host.openDetails(entry, { report: action.target === "report" });
        } else {
          host.openView(entry, action.target);
        }
    }
  };
  const busy = host.isBusy(entry);
  const buttons = prompt.buttons.filter(
    ({ action }) =>
      action.kind !== "view" ||
      (!answersOnly && (!inDetails || (action.target !== "report" && action.target !== "details"))),
  );
  return buttons.map((button) => (
    <Button
      key={button.id}
      size={button.tone !== "view" ? "card" : inPanel ? "card-view" : "card-text"}
      variant={
        button.tone === "view" ? "ghost-muted" : button.tone === "primary" ? "default" : "outline"
      }
      disabled={
        button.tone !== "view" &&
        (busy ||
          !host.may(
            entry,
            button.action.kind === "option" || button.action.kind === "view"
              ? "answer"
              : button.action.kind,
          ))
      }
      onClick={() => press(button)}
    >
      <span dir="auto">{taskCardAnswerLabel(button, prompt.ask, m)}</span>
    </Button>
  ));
}

/** What the user saw go wrong, sent to the project lead as it is. */
export function TaskReworkForm({ entry }: { readonly entry: TaskCardEntry }) {
  const gt = useGT();
  const { rework, setRework, run, may, isBusy } = useTaskCardHost();
  const text = rework?.text ?? "";
  const ready = text.trim() !== "" && may(entry, "rework") && !isBusy(entry);
  const send = () => {
    if (ready) run(entry, { kind: "rework", text: text.trim() });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      setRework(null);
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      send();
    }
  };
  return (
    <div className={css.rework}>
      <Textarea
        autoFocus
        rows={2}
        size="sm"
        value={text}
        aria-label={gt`What is wrong`}
        placeholder={gt`Describe what you see`}
        onChange={(event) => setRework({ key: entry.key, text: event.currentTarget.value })}
        onKeyDown={onKeyDown}
      />
      <div>
        <Button size="card" variant="outline" onClick={() => setRework(null)}>
          <T>Cancel</T>
        </Button>
        <Button size="card" disabled={!ready} onClick={send}>
          <T>Send to project lead</T>
        </Button>
      </div>
    </div>
  );
}

/** The one thing a card asks: the question, what it adds, and the buttons. */
export function TaskPrompt(props: {
  readonly entry: TaskCardEntry;
  /** Only the full card knows it. */
  readonly qa: TaskCard["qa"];
}) {
  const { entry, qa } = props;
  const m = useMessages();
  const { card } = entry;
  const question = taskCardQuestionText(card, m);
  const note = taskCardNote(card, qa, m);
  return (
    <>
      <p className={css.question} dir={textDirection(question)}>
        {question}
      </p>
      {note !== null && (
        <p className={css.note} dir="auto">
          {note.text}
          {note.lines !== null && (
            <>
              {" "}
              <TaskLineCounts {...note.lines} />
            </>
          )}
          {note.unverified !== null && (
            <>
              {note.text !== null && <br />}
              {note.unverified}
            </>
          )}
        </p>
      )}
      {card.ask?.code !== undefined && (
        <code className={css.command} dir="ltr">
          {card.ask.code}
        </code>
      )}
      <div className={css.answers}>
        <TaskAnswers entry={entry} inPanel />
      </div>
    </>
  );
}
