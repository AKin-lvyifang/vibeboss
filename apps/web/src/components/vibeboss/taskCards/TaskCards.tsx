import type { TaskCard } from "@t3tools/contracts/vibebossTaskCards";
import {
  finishedCardLeavesAt,
  isTaskCardFinished,
  openTaskCount,
  taskCardBoard,
  type TaskCardEntry,
  type TaskCardQuestion,
  taskIdeaBoard,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { taskCardErrorText } from "@t3tools/client-runtime/vibeboss-task-card-text";
import { part, plural, useGT, useMessages } from "gt-react";
import { type ComponentType, type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

import { toastManager } from "~/components/ui/toast";
import { useNowAfterDeadlines } from "~/hooks/useDeadline";

import { type SuperWorkstationTab, SuperWorkstationView } from "./SuperWorkstation";
import { type TaskCardCommand, type TaskCardHost, TaskCardHostProvider } from "./taskCardHost";
import { useTaskCardStore } from "./taskCardStore";
import { TaskDetailsDialog } from "./TaskDetailsDialog";
import type { TaskListPageProps } from "./TaskListPage";
import { TaskNoticeBar } from "./TaskNoticeBar";
import { type TaskStatsData, TaskStatsPage } from "./TaskStatsPage";

/** Takes back what was just done. */
type Undo = () => Promise<unknown>;

/** Where cards come from and what carries out a click: the user's computers, or sample data. */
export interface TaskCardSource extends Omit<
  TaskCardHost,
  "isBusy" | "run" | "rework" | "setRework" | "startRework" | "openDetails"
> {
  /** Takes the user to a conversation to write in. False leaves it to the input in the list. */
  readonly writeToLead: (entry: TaskCardEntry) => boolean;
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
  /** An idea was started from the list, so a list that covers the conversation makes way. */
  readonly onIdeaStarted: () => void;
  /** Reads the statistics while it is drawn. Always the same component. */
  readonly Statistics: ComponentType<{
    readonly days: 7 | 30;
    readonly children: (data: TaskStatsData) => ReactNode;
  }>;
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

  const say = ({ card, key }: TaskCardEntry, command: TaskCardCommand, sent: Undo | null) => {
    const { title, projectTitle: project } = card;
    const undo = undoing([key], sent);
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
        if (command.to === "later") {
          notify(gt`“${{ title }}” is now under Waiting`, { undo });
        }
        if (command.to === "recall") notify(gt`“${{ title }}” is back in Ideas`, { undo });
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
      case "removeIdea":
        setLevel(key, undefined);
        notify(gt`“${{ title }}” is removed`, { undo });
        return;
      case "dispatch":
        if (card.status !== "idea") return;
        setLevel(key, undefined);
        useTaskCardStore.setState({ tab: "tasks", details: null });
        source.onIdeaStarted();
        return;
      case "saveIdea":
      case "setAsk":
    }
  };
  const run = async (entry: TaskCardEntry, command: TaskCardCommand) => {
    const sent = await attempt([entry.key], () => source.send(entry, command));
    if (sent !== null) say(entry, command, sent.value);
    return sent !== null;
  };

  return {
    ...source,
    isBusy: (entry) => busy.has(entry.key),
    run,
    rework,
    setRework: (next) => useTaskCardStore.setState({ rework: next }),
    startRework: (entry) => {
      const { key } = entry;
      useTaskCardStore.setState({ details: null });
      if (source.writeToLead(entry)) return;
      useTaskCardStore.setState({
        rework: rework?.key === key ? rework : { key, text: "" },
        tab: "tasks",
      });
    },
    openDetails: (entry, options) => {
      if (entry.card.unread) source.markRead(entry);
      useTaskCardStore.setState({
        details: { key: entry.key, report: options?.report ?? false },
      });
    },
  };
}

/** Gives what is inside it cards to draw, and shows the details of the one that is open. */
export function TaskCardScope(props: {
  readonly source: TaskCardSource;
  /** Cards that left the lists and can still be opened. They are in no list of `source`. */
  readonly archive?: Pick<TaskCardSource, "entries" | "details">;
  readonly children: ReactNode;
}) {
  const { source } = props;
  const host = useTaskCardHostOf(source);
  const details = useTaskCardStore((state) => state.details);
  const isOpen = (one: TaskCardEntry) => one.key === details?.key;
  const entry = source.entries.find(isOpen) ?? props.archive?.entries.find(isOpen) ?? null;
  return (
    <TaskCardHostProvider value={host}>
      {props.children}
      <TaskDetailsDialog
        entry={entry}
        detail={
          entry === null
            ? null
            : (source.details.get(entry.key) ?? props.archive?.details.get(entry.key) ?? null)
        }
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
  const { tab, view, ideas, stats, openedInList, rework, busy, notify, setLevel } =
    useTaskCardStore();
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
  const newIdeas = source.entries.filter(({ card }) => card.status === "idea" && card.unread);
  const ideaBoard = taskIdeaBoard({
    entries: source.entries,
    filter: ideas.filter,
    sort: ideas.sort,
  });
  const goTo = (next: SuperWorkstationTab) => {
    // Ideas that arrive while the user looks at them are seen by the time they leave.
    if (next === "ideas" || tab === "ideas") newIdeas.forEach(source.markRead);
    useTaskCardStore.setState({ tab: next });
  };
  return (
    <SuperWorkstationView
      tab={tab}
      onTabChange={goTo}
      newIdeas={newIdeas.length > 0}
      ideas={{
        board: ideaBoard,
        view: ideas,
        onViewChange: (change) =>
          useTaskCardStore.setState((state) => ({ ideas: { ...state.ideas, ...change } })),
        levels: view.levels,
        onLevelChange: setLevel,
        details: source.details,
        status: source.status,
        onRetry: source.retry,
        defaultMenuOpen: props.defaultMenuOpen ?? false,
      }}
      stats={
        <source.Statistics days={stats.days}>
          {(data) => (
            <TaskStatsPage
              data={data}
              view={stats}
              onViewChange={(change) =>
                useTaskCardStore.setState((state) => ({ stats: { ...state.stats, ...change } }))
              }
              openTasks={openTaskCount(source.entries)}
            />
          )}
        </source.Statistics>
      }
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
    if (column != null && column.width > 0) return column;
    // A panel over the whole window leaves nothing of the column, nor of what is inside it.
    let box = anchor?.parentElement;
    while (box != null && box.getBoundingClientRect().width === 0) box = box.parentElement;
    return box?.getBoundingClientRect();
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
