import { useAtomValue } from "@effect/atom-react";
import { type TaskCardEntry, taskCardKey } from "@t3tools/client-runtime/vibeboss-task-cards";
import type { TaskCard, TaskCardRecordCard } from "@t3tools/contracts/vibebossTaskCards";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";

import { useTaskCardHost } from "~/components/vibeboss/taskCards/taskCardHost";

import { useChatTaskCards } from "./chatTaskCards";

const NOTHING = Atom.make(AsyncResult.initial<TaskCard, unknown>());

export function findEntry(
  entries: ReadonlyArray<TaskCardEntry>,
  card: Pick<TaskCardRecordCard, "environmentId" | "id">,
): TaskCardEntry | null {
  const key = taskCardKey(card.environmentId, card.id);
  return entries.find((entry) => entry.key === key) ?? null;
}

const isMissing = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "not_found";

/** The live card a row points at, and its full text while that is on screen. */
export function useChatCard(card: Pick<TaskCardRecordCard, "environmentId" | "id">): {
  readonly entry: TaskCardEntry | null;
  readonly detail: TaskCard | null;
  /** Its computer says there is no such card any more. */
  readonly removed: boolean;
} {
  const chat = useChatTaskCards();
  const { online } = useTaskCardHost().machine(card.environmentId);
  const live = findEntry(chat.entries, card);
  const { environmentId, id } = card;
  const [seen, setSeen] = useState(0);
  if (live !== null && live.card.revision !== seen) setSeen(live.card.revision);
  // Cards put away a while ago are no longer sent with the others, but can still be read. One that
  // just left is read again, or the copy from before it arrived would hide that it was removed.
  const revision = live?.card.revision ?? -seen;
  const result = useAtomValue(
    live === null && !online ? NOTHING : chat.detailAtom({ environmentId, id, revision }),
  );
  const loaded = AsyncResult.getOrElse(result, () => null);
  // Keeps the last text while a newer version loads, so the card does not blink.
  const [held, setHeld] = useState<TaskCard | null>(null);
  if (loaded !== null && loaded !== held) setHeld(loaded);
  if (live === null && AsyncResult.isFailure(result) && isMissing(Cause.squash(result.cause)))
    return { entry: null, detail: null, removed: true };
  const detail = loaded ?? (held?.id === id ? held : null);
  return {
    entry:
      live ??
      (detail === null
        ? null
        : { key: taskCardKey(environmentId, id), environmentId, online, card: detail }),
    detail,
    removed: false,
  };
}
