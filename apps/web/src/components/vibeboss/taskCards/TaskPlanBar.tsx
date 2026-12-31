import { useAtomValue } from "@effect/atom-react";
import { type TaskCardEntry, taskPlanFile } from "@t3tools/client-runtime/vibeboss-task-cards";
import { taskCardQuestionText } from "@t3tools/client-runtime/vibeboss-task-card-text";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react";

import { vibeBossEnvironment } from "~/state/vibeboss";

import css from "./taskCards.module.css";
import { TaskCardScope } from "./TaskCards";
import { TaskAnswers } from "./TaskPrompt";
import { useLiveTaskCards } from "./useLiveTaskCards";

/** The question about a plan and its answers, for under the plan itself. */
export function TaskPlanQuestion({ entry }: { readonly entry: TaskCardEntry }) {
  const m = useMessages();
  return (
    <div className={css.planBar}>
      <b dir="auto">{taskCardQuestionText(entry.card, m)}</b>
      <TaskAnswers entry={entry} answersOnly />
    </div>
  );
}

function LivePlanQuestion(props: { readonly threadRef: ScopedThreadRef; readonly id: string }) {
  const source = useLiveTaskCards(props.threadRef);
  const entry = source.entries.find(
    ({ environmentId, card }) =>
      environmentId === props.threadRef.environmentId && card.id === props.id,
  );
  return (
    entry !== undefined && (
      // Without entries of its own it opens no second details dialog.
      <TaskCardScope source={{ ...source, entries: [] }}>
        <TaskPlanQuestion entry={entry} />
      </TaskCardScope>
    )
  );
}

/** Draws nothing unless the open file is the plan this thread's task asks about. */
export function TaskPlanBar(props: { readonly threadRef: ScopedThreadRef; readonly path: string }) {
  const { threadRef, path } = props;
  const { environmentId, threadId } = threadRef;
  const feed = AsyncResult.getOrElse(
    useAtomValue(vibeBossEnvironment.taskCards.feed({ environmentId, input: null })),
    () => null,
  );
  const asking = [...(feed?.cards.values() ?? [])].find(
    (card) => card.leadThreadId === threadId && taskPlanFile(card) === path,
  );
  return asking === undefined ? null : <LivePlanQuestion threadRef={threadRef} id={asking.id} />;
}
