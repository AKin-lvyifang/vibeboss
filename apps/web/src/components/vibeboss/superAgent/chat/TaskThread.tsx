import {
  stoppedForNewApproach,
  taskThreadEnd,
  type TaskThreadMessage,
} from "@t3tools/client-runtime/vibeboss-super-agent-chat";
import { taskCardStatusText } from "@t3tools/client-runtime/vibeboss-task-card-text";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CircleCheckIcon,
  CircleStopIcon,
  CornerDownRightIcon,
  ShieldIcon,
  Undo2Icon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { Spinner } from "~/components/ui/spinner";
import { TaskSizeLights } from "~/components/vibeboss/taskCards/parts";
import { useTaskCardHost } from "~/components/vibeboss/taskCards/taskCardHost";
import { TaskPrompt, TaskReworkForm } from "~/components/vibeboss/taskCards/TaskPrompt";
import { TaskThreadBar } from "~/components/vibeboss/taskCards/TaskThreadBar";

import { ChatLine } from "./ChatLine";
import { type ThreadTask, useChatTaskCards, useThreadTask } from "./chatTaskCards";
import { WithChatTaskCards } from "./ChatTaskCardScope";
import css from "./superAgentChat.module.css";
import { useChatCard } from "./useChatCard";

function Lane({ children }: { readonly children: ReactNode }) {
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane">{children}</div>
    </div>
  );
}

/**
 * Above the first message: the task the user started in this very thread. `origin` says where the
 * thread came from. The header of a member's thread does that already, so `space` stands there.
 */
export function TaskThreadTop(props: { readonly origin: ReactNode; readonly space: ReactNode }) {
  const task = useThreadTask();
  const [open, setOpen] = useState(false);
  if (task === null) return props.origin;
  if (task.member || task.entry.card.origin !== "lead") return props.space;
  return (
    <WithChatTaskCards>
      <Lane>
        <div className={css.threadBar}>
          <TaskThreadBar
            entry={task.entry}
            detail={task.detail}
            open={open}
            onOpenChange={setOpen}
          />
        </div>
      </Lane>
    </WithChatTaskCards>
  );
}

/** Below the last message: what the task waits for, or how it stands. */
export function TaskThreadFoot(props: {
  readonly working: boolean;
  readonly awaitsApproval: boolean;
}) {
  const task = useThreadTask();
  return task === null ? null : (
    <WithChatTaskCards>
      <End {...props} task={task} />
    </WithChatTaskCards>
  );
}

function End(props: {
  readonly task: ThreadTask;
  readonly working: boolean;
  readonly awaitsApproval: boolean;
}) {
  const { task, working, awaitsApproval } = props;
  const { entry, detail, role, member } = task;
  const m = useMessages();
  const { rework, formatWhen } = useTaskCardHost();
  const end = taskThreadEnd({ card: entry.card, role, member, working, awaitsApproval });
  const line = (icon: ReactNode, words: ReactNode) => (
    <ChatLine icon={icon}>
      <span className={css.words}>{words}</span>
    </ChatLine>
  );
  const spinner = <Spinner aria-hidden role="presentation" size="md" />;
  const stopped = useMemberStoppedText();
  const content = () => {
    switch (end?.kind) {
      case undefined:
        return null;
      case "asks":
        return (
          <div className={css.question}>
            {rework?.key === entry.key ? (
              <TaskReworkForm entry={entry} />
            ) : (
              <TaskPrompt entry={entry} qa={detail?.qa ?? null} />
            )}
          </div>
        );
      case "finished":
        return line(
          <CircleCheckIcon />,
          taskCardStatusText(entry.card, { resolve: m, formatWhen }),
        );
      case "running":
        return line(spinner, <T context="status of a task">Running</T>);
      case "memberRunning":
        return line(
          spinner,
          <T>
            Running, <Var name="done">{end.done}</Var> of <Var name="total">{end.total}</Var> of its
            own steps done
          </T>,
        );
      case "memberDone":
        return line(<CircleCheckIcon />, <T>Handed back to the project lead</T>);
      case "memberStopped":
      case "memberReplaced":
        return line(<CircleStopIcon />, stopped);
      case "memberWaits":
        return line(<ShieldIcon />, <T>Goes on once you approve</T>);
    }
  };
  const drawn = content();
  return drawn && <Lane>{drawn}</Lane>;
}

/** How a task's thread says that a member was stopped. Null in a thread without a task. */
export function useMemberStoppedText(): string | null {
  const gt = useGT();
  const task = useThreadTask();
  if (task === null) return null;
  return stoppedForNewApproach(task.entry.card)
    ? gt`Stopped, the approach changed`
    : gt({ context: "a member's work was stopped" })`Stopped`;
}

/** A message that is not the user's own words: the card a thread starts from, or what was done. */
export function TaskThreadMessageRow(props: {
  readonly message: Exclude<TaskThreadMessage, { readonly kind: "said" }>;
  /** The message as it was sent, for a card that is gone. */
  readonly fallback: ReactNode;
}) {
  const { message, fallback } = props;
  switch (message.kind) {
    case "card":
      return (
        <WithChatTaskCards fallback={fallback}>
          <SentCard cardId={message.cardId} fallback={fallback} />
        </WithChatTaskCards>
      );
    case "answeredForUser":
      return (
        <ChatLine icon={<CornerDownRightIcon />}>
          <span className="flex-none">
            <T>Answered for you</T>
          </span>
          <span className={css.words} dir="auto">
            {message.text}
          </span>
        </ChatLine>
      );
    case "withdrawn":
      return (
        <ChatLine icon={<Undo2Icon />}>
          <span className={css.words}>
            <T context="a sentence the user had passed on">
              Taken back: <Var name="text">{message.text}</Var>
            </T>
          </span>
        </ChatLine>
      );
  }
}

function SentCard(props: { readonly cardId: string; readonly fallback: ReactNode }) {
  const chat = useChatTaskCards();
  const { entry, detail } = useChatCard({
    environmentId: chat.threadRef.environmentId,
    id: props.cardId,
  });
  if (entry === null) return chat.ready ? props.fallback : null;
  return <TaskThreadBar entry={entry} detail={detail} open onOpenChange={() => {}} />;
}

/** Size of the task, in front of its title in the header. */
export function TaskThreadLights() {
  const task = useThreadTask();
  return task && <TaskSizeLights size={task.entry.card.size} />;
}

/** Whom the next message goes to. Undefined in a thread without a task. */
export function useTaskThreadPlaceholder(): string | undefined {
  const gt = useGT();
  const task = useThreadTask();
  if (task === null) return undefined;
  if (!task.member) return gt`Reply to the project lead`;
  return task.role === null ? undefined : gt`Reply to ${{ member: task.role.name }}`;
}
