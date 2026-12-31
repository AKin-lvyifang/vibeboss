import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import {
  finishedCardLeavesAt,
  isTaskCardFinished,
  taskCardBoard,
  type TaskCardEntry,
  type TaskCardQuestion,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { taskCardErrorText } from "@t3tools/client-runtime/vibeboss-task-card-text";
import { part, plural, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

import { toastManager } from "~/components/ui/toast";
import { useNowAfterDeadlines } from "~/hooks/useDeadline";

import { SuperWorkstationView } from "./SuperWorkstation";
import { type TaskCardCommand, type TaskCardHost, TaskCardHostProvider } from "./taskCardHost";
import { useTaskCardStore } from "./taskCardStore";
import { TaskDetailsDialog } from "./TaskDetailsDialog";
import type { TaskListPageProps } from "./TaskListPage";
import { TaskNoticeBar } from "./TaskNoticeBar";

/** Takes back what was just done. */
type Undo = () => Promise<unknown>;

/** Where cards come from and what carries out a click: the user's computers, or sample data. */
export interface TaskCardSource extends Omit<
  TaskCardHost,
  "isBusy" | "run" | "rework" | "setRework" | "openDetails" | "returnToIdeas"
> {
  readonly entries: ReadonlyArray<TaskCardEntry>;
  readonly questions: ReadonlyArray<TaskCardQuestion>;
  /** loading and failed are for when no computer has reported anything. */
  readonly status: "ready" | "loading" | "failed";
  readonly retry: () => void;
  readonly machines: TaskListPageProps["machines"];
  /** Full cards by key. A card keeps its last one while a newer one loads. */
  readonly details: ReadonlyMap<string, TaskCard>;
  /** Rejects when it did not work. Gives a way back where there is one. */
  readonly send: (entry: TaskCardEntry, command: TaskCardCommand) => Promise<Undo | null>;
  readonly settleAll: (entries: ReadonlyArray<TaskCardEntry>) => Promise<Undo | null>;
  readonly answerQuestion: (questionId: string, optionId: string) => Promise<unknown>;
  readonly markRead: (entry: TaskCardEntry) => void;
  readonly returnToIdeas?: (entry: TaskCardEntry) => Promise<Undo | null>;
  readonly now?: number;
}

/** One thing at a time per card. Says what went wrong, and offers the way back when it worked. */
function useAttempt() {
  const m = useMessages();
  const { setBusy, dismiss } = useTaskCardStore();
  const attempt = async <A,>(keys: ReadonlyArray<string>, action: () => Promise<A>) => {
    if (keys.some((key) => useTaskCardStore.getState().busy.has(key))) return null;
    for (const key of keys) setBusy(key, true);
    try {
      return { value: await action() };
    } catch (error) {
      toastManager.add({ type: "error", title: taskCardErrorText(error, m) });
      return null;
    } finally {
      for (const key of keys) setBusy(key, false);
    }
  };
  const undoing = (keys: ReadonlyArray<string>, undo: Undo | null) =>
    undo === null
      ? undefined
      : () => {
          dismiss();
          void attempt(keys, undo);
        };
  return { attempt, undoing };
}

function useTaskCardHostOf(source: TaskCardSource): TaskCardHost {
  const gt = useGT();
  const { attempt, undoing } = useAttempt();
  const { busy, rework, notify, setLevel } = useTaskCardStore();
  const { returnToIdeas, ...shared } = source;

  const run = async (entry: TaskCardEntry, command: TaskCardCommand) => {
    const { card, key } = entry;
    const { title, projectTitle: project } = card;
    const sent = await attempt([key], () => source.send(entry, command));
    if (sent === null) return;
    const undo = undoing([key], sent.value);
    switch (command.kind) {
      case "answer":
        setLevel(key, undefined);
        if (command.optionId === "accept") notify(gt`“${{ title }}” is done`, { undo });
        return;
      case "rework":
        useTaskCardStore.setState({ rework: null });
        setLevel(key, undefined);
        notify(gt`Sent to the project lead of ${{ project }}`, { undo });
        return;
      case "move":
        setLevel(key, undefined);
        if (command.to === "start") notify(gt`“${{ title }}” has started`);
        if (command.to === "resume") notify(gt`“${{ title }}” goes on`);
        return;
      case "settle":
        if (command.settled) notify(gt`“${{ title }}” is put away`, { undo, forMs: 8_000 });
        return;
      case "follow":
        notify(
          command.followed
            ? gt`You will hear about it in the Super Agent’s conversation when it is done`
            : gt`You will not be told when it is done`,
        );
        return;
      case "pullRequest":
        setLevel(key, undefined);
        return;
      case "dispatch":
      case "setAsk":
    }
  };

  return {
    ...shared,
    isBusy: (entry) => busy.has(entry.key),
    run: (entry, command) => void run(entry, command),
    rework,
    setRework: (next) => {
      // A card in the details is written on in the list, where the input is.
      if (next !== null && next.key !== rework?.key) {
        useTaskCardStore.setState({ rework: next, details: null, tab: "tasks" });
      } else useTaskCardStore.setState({ rework: next });
    },
    openDetails: (entry, options) => {
      if (entry.card.unread) source.markRead(entry);
      useTaskCardStore.setState({
        details: { key: entry.key, report: options?.report ?? false },
      });
    },
    ...(returnToIdeas && {
      returnToIdeas: (entry: TaskCardEntry) => {
        const { title } = entry.card;
        void attempt([entry.key], () => returnToIdeas(entry)).then((sent) => {
          if (sent === null) return;
          notify(gt`“${{ title }}” is back in Ideas`, { undo: undoing([entry.key], sent.value) });
        });
      },
    }),
  };
}

/** Gives what is inside it cards to draw, and shows the details of the one that is open. */
export function TaskCardScope(props: {
  readonly source: TaskCardSource;
  readonly children: ReactNode;
}) {
  const { source } = props;
  const host = useTaskCardHostOf(source);
  const details = useTaskCardStore((state) => state.details);
  const entry = source.entries.find((one) => one.key === details?.key) ?? null;
  return (
    <TaskCardHostProvider value={host}>
      {props.children}
      <TaskDetailsDialog
        entry={entry}
        detail={entry === null ? null : (source.details.get(entry.key) ?? null)}
        report={details?.report ?? false}
        onClose={() => useTaskCardStore.setState({ details: null })}
      />
    </TaskCardHostProvider>
  );
}

/** The Super Workstation, as the user left it. */
export function SuperWorkstation(props: {
  readonly source: TaskCardSource;
  readonly defaultMenuOpen?: boolean;
}) {
  const { source } = props;
  const gt = useGT();
  const { attempt, undoing } = useAttempt();
  const { tab, view, openedInList, rework, busy, notify, setLevel } = useTaskCardStore();
  const clock = useNowAfterDeadlines(
    source.entries
      .filter(({ card }) => isTaskCardFinished(card))
      .map(({ card }) => finishedCardLeavesAt(card)),
  );
  const held = new Set(openedInList.filter((key) => view.levels[key] !== 0));
  if (rework !== null) held.add(rework.key);
  const board = taskCardBoard({
    entries: source.entries,
    questions: source.questions,
    now: source.now ?? clock,
    filter: view.filter,
    segment: view.segment,
    sort: view.sort,
    held,
  });
  const settleAll = async (entries: ReadonlyArray<TaskCardEntry>) => {
    const keys = entries.map((entry) => entry.key);
    const count = entries.length;
    const sent = await attempt(keys, () => source.settleAll(entries));
    if (sent === null) return;
    notify(
      gt`${plural({ count }, { one: "1 task is put away", other: part`${{ count }} tasks are put away` })}`,
      { undo: undoing(keys, sent.value), forMs: 8_000 },
    );
  };
  const ideas = source.entries.filter(({ card }) => card.status === "idea" && card.unread);
  return (
    <SuperWorkstationView
      tab={tab}
      onTabChange={(next) => useTaskCardStore.setState({ tab: next })}
      newIdeas={ideas.length > 0}
      board={board}
      view={view}
      onViewChange={(change) => {
        for (const [key, level] of Object.entries(change.levels ?? {})) {
          if (level === view.levels[key] || level === 0) continue;
          if (board.items.some((item) => item.key === key) && !openedInList.includes(key)) {
            useTaskCardStore.setState({ openedInList: [...openedInList, key] });
          }
          const entry = source.entries.find((one) => one.key === key);
          if (entry?.card.unread) source.markRead(entry);
        }
        useTaskCardStore.setState((state) => ({ view: { ...state.view, ...change } }));
      }}
      machines={source.machines}
      details={source.details}
      status={source.status}
      onRetry={source.retry}
      onSettleAll={(entries) => void settleAll(entries)}
      answeringQuestion={source.questions.find(({ id }) => busy.has(id))?.id ?? null}
      onAnswerQuestion={(questionId, optionId) => {
        setLevel(questionId, undefined);
        void attempt([questionId], () => source.answerQuestion(questionId, optionId));
      }}
      {...(props.defaultMenuOpen === undefined ? {} : { defaultMenuOpen: props.defaultMenuOpen })}
    />
  );
}

/**
 * What was just done, at the bottom of the column it is put in, above any sheet on a phone. From
 * outside that column, `over` finds an element in the middle of it.
 */
export function TaskCardNoticeBar({ over }: { readonly over?: string }) {
  const notice = useTaskCardStore((state) => state.notice);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const columnRect = () => {
    const column =
      over === undefined
        ? null
        : anchor?.ownerDocument.querySelector(over)?.getBoundingClientRect();
    // A panel over the whole window leaves nothing of the column.
    return column != null && column.width > 0
      ? column
      : anchor?.parentElement?.getBoundingClientRect();
  };
  const rect = notice === null ? null : columnRect();
  return (
    <>
      <span ref={setAnchor} hidden />
      {notice !== null &&
        rect != null &&
        createPortal(
          <TaskNoticeBar
            key={notice.id}
            text={notice.text}
            center={rect.left + rect.width / 2}
            maxWidth={rect.width}
            onUndo={notice.undo}
          />,
          document.body,
        )}
    </>
  );
}
