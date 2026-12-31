import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useLocale } from "gt-react";
import { AlarmClockIcon, ClockIcon } from "lucide-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { vibeBossEnvironment } from "~/rpc/vibeboss";

/** When each waiting task of a computer goes on, by its thread. Empty without a time. */
const waitingThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyMap<string, string> => {
    const feed = AsyncResult.getOrElse(
      get(vibeBossEnvironment.taskCards.feed({ environmentId, input: null })),
      () => null,
    );
    return new Map(
      [...(feed?.cards.values() ?? [])].flatMap((card) =>
        card.status === "waiting" && card.leadThreadId !== null
          ? [[card.leadThreadId, card.waiting?.until ?? ""] as const]
          : [],
      ),
    );
  }).pipe(Atom.withLabel(`web-task-waiting-threads:${environmentId}`)),
);

/** Null when the thread's task does not wait. */
export const useTaskWaiting = (environmentId: EnvironmentId, threadId: ThreadId) =>
  useAtomValue(waitingThreadsAtom(environmentId)).get(threadId) ?? null;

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
