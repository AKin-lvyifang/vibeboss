import { useAtomValue } from "@effect/atom-react";
import { taskCardNeedsUser } from "@t3tools/client-runtime/vibeboss-task-cards";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TaskCardSize } from "@t3tools/contracts/vibebossTaskCards";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useLocale } from "gt-react";
import { AlarmClockIcon, ClockIcon } from "lucide-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { vibeBossEnvironment } from "~/rpc/vibeboss";

interface ThreadTask {
  readonly asks: boolean;
  readonly size: TaskCardSize;
  /** When a waiting task goes on, empty without a time. Null when it does not wait. */
  readonly waitsUntil: string | null;
}

/** The task each lead's thread of a computer works on. */
const threadTasksAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyMap<string, ThreadTask> => {
    const feed = AsyncResult.getOrElse(
      get(vibeBossEnvironment.taskCards.feed({ environmentId, input: null })),
      () => null,
    );
    return new Map(
      [...(feed?.cards.values() ?? [])].flatMap((card) =>
        card.leadThreadId === null || card.status === "dropped"
          ? []
          : [
              [
                card.leadThreadId,
                {
                  asks: taskCardNeedsUser(card),
                  size: card.size,
                  waitsUntil: card.status === "waiting" ? (card.waiting?.until ?? "") : null,
                },
              ] as const,
            ],
      ),
    );
  }).pipe(Atom.withLabel(`web-thread-tasks:${environmentId}`)),
);

/** Null for a thread that leads no task. */
export const useLedTask = (environmentId: EnvironmentId, threadId: ThreadId) =>
  useAtomValue(threadTasksAtom(environmentId)).get(threadId) ?? null;

const NOTHING_ASKS = Atom.make(false);
const anyTaskAsksAtom = Atom.family((key: string) =>
  Atom.make((get) =>
    (JSON.parse(key) as ReadonlyArray<readonly [EnvironmentId, ThreadId]>).some(
      ([environmentId, threadId]) => get(threadTasksAtom(environmentId)).get(threadId)?.asks,
    ),
  ).pipe(Atom.withLabel("web-any-thread-task-asks")),
);

/** Whether a task led by one of these threads waits on the user. */
export const useAnyTaskAsks = (
  threads: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ThreadId }>,
) =>
  useAtomValue(
    threads.length === 0
      ? NOTHING_ASKS
      : anyTaskAsksAtom(JSON.stringify(threads.map((one) => [one.environmentId, one.id]))),
  );

const DAY_MS = 86_400_000;

/** Takes the time's place in a thread row whose task waits. */
export function TaskWaitingMark({ until }: { readonly until: string }) {
  const gt = useGT();
  const locale = useLocale();
  const nowMinute = useNowMinute();
  const at = new Date(until);
  if (until === "" || Number.isNaN(at.getTime())) {
    return (
      <ClockIcon
        role="img"
        aria-label={gt({ context: "a task that was put off" })`Waiting`}
        className="size-4 text-icon-muted"
      />
    );
  }
  const now = new Date(`${nowMinute}:00.000Z`);
  const format: Intl.DateTimeFormatOptions =
    at.toDateString() === now.toDateString()
      ? { hour: "2-digit", minute: "2-digit" }
      : Math.abs(at.getTime() - now.getTime()) < 6 * DAY_MS
        ? { weekday: "short" }
        : { month: "numeric", day: "numeric" };
  return (
    <span className="inline-flex items-center gap-1 text-info-foreground">
      <AlarmClockIcon aria-hidden className="size-4" />
      <span className="sr-only">{gt({ context: "a task that was put off" })`Waiting until`} </span>
      {new Intl.DateTimeFormat(locale, format).format(at)}
    </span>
  );
}
