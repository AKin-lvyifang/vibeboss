import type { TaskCardEntry } from "@t3tools/client-runtime/vibeboss-task-cards";
import type { TaskCardRecordCard } from "@t3tools/contracts/vibebossTaskCards";
import { T } from "gt-react";
import { FolderIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Spinner } from "~/components/ui/spinner";
import { TaskSizeLights } from "~/components/vibeboss/taskCards/parts";
import { useTaskCardHost } from "~/components/vibeboss/taskCards/taskCardHost";

import css from "./superAgentChat.module.css";

/** One gray line: what happened, where the words of a reply would be. */
export function ChatLine(props: {
  readonly icon?: ReactNode;
  readonly wraps?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className={css.line} data-wraps={props.wraps || undefined}>
      {props.icon && (
        <span className={css.icon} aria-hidden>
          {props.icon}
        </span>
      )}
      {props.children}
    </div>
  );
}

/** The Super Agent has the message and has not said anything yet. */
export function ThinkingLine() {
  return (
    <ChatLine icon={<Spinner aria-hidden role="presentation" size="md" />}>
      <T context="the agent works on its reply">Thinking</T>
    </ChatLine>
  );
}

/** A task inside a line of text. Opens its details once its computer has sent it. */
export function TaskCapsule(props: {
  readonly card: TaskCardRecordCard;
  readonly entry: TaskCardEntry | null;
  /** An earlier card folded into a line has no project icon. */
  readonly folded?: boolean;
}) {
  const { card, entry } = props;
  const host = useTaskCardHost();
  return (
    <button
      type="button"
      className={css.capsule}
      disabled={entry === null}
      onClick={() => {
        if (entry !== null) host.openDetails(entry);
      }}
    >
      {props.folded ? null : entry === null ? (
        <FolderIcon aria-hidden className={css.capsuleIcon} />
      ) : (
        host.projectIcon(entry, css.capsuleIcon!)
      )}
      <TaskSizeLights size={entry?.card.size ?? card.size} />
      <span dir="auto">{entry?.card.title ?? card.title}</span>
    </button>
  );
}
