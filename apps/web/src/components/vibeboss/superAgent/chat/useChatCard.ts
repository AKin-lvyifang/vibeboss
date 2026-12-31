import { useAtomValue } from "@effect/atom-react";
import { type TaskCardEntry, taskCardKey } from "@t3tools/client-runtime/vibeboss-task-cards";
import type { TaskCard, TaskCardRecordCard } from "@t3tools/contracts/vibebossTaskCards";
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

/** The live card a row points at, and its full text while that is on screen. */
export function useChatCard(card: Pick<TaskCardRecordCard, "environmentId" | "id">): {
  readonly entry: TaskCardEntry | null;
  readonly detail: TaskCard | null;
} {
  const chat = useChatTaskCards();
  const { online } = useTaskCardHost().machine(card.environmentId);
  const live = findEntry(chat.entries, card);
  const { environmentId, id } = card;
  // Cards put away a while ago are no longer sent with the others, but can still be read.
  const revision = live?.card.revision ?? 0;
  const loaded = AsyncResult.getOrElse(
    useAtomValue(
      live === null && !online ? NOTHING : chat.detailAtom({ environmentId, id, revision }),
    ),
    () => null,
  );
  // Keeps the last text while a newer version loads, so the card does not blink.
  const [held, setHeld] = useState<TaskCard | null>(null);
  if (loaded !== null && loaded !== held) setHeld(loaded);
  const detail = loaded ?? (held?.id === id ? held : null);
  return {
    entry:
      live ??
      (detail === null
        ? null
        : { key: taskCardKey(environmentId, id), environmentId, online, card: detail }),
    detail,
  };
}
