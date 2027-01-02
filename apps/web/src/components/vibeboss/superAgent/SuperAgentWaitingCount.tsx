import { useAtomValue } from "@effect/atom-react";
import { waitingCountLabel } from "@t3tools/client-runtime/vibeboss-super-agent";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { superAgentUnreadAtom, useSuperAgentWaitingCount } from "./superAgentState";

/** How many tasks wait for the user. Nothing waiting draws nothing. */
export function WaitingCount({
  count,
  className,
}: {
  readonly count: number;
  readonly className?: string;
}) {
  const label = waitingCountLabel(count);
  return label === null ? null : (
    <span
      data-slot="waiting-count"
      className={cn(
        "h-3.75 min-w-3.75 rounded-lg bg-warning px-1 text-center font-semibold text-3xs text-white leading-3.75 tabular-nums",
        className,
      )}
    >
      {label}
    </span>
  );
}

/** On the way in to the Super Agent: the tasks that wait, or else a dot for an unread reply. */
export function SuperAgentEntryBadge() {
  const gt = useGT();
  const count = useSuperAgentWaitingCount();
  const unread = useAtomValue(superAgentUnreadAtom);
  if (count > 0) return <WaitingCount count={count} />;
  return unread ? (
    <span
      role="img"
      data-slot="unread-dot"
      aria-label={gt({ context: "thread status: finished, not opened yet" })`Unread`}
      // A reply the user is watching is read within a moment; the delay keeps it from flashing.
      className="size-2 rounded-full bg-primary ring-2 ring-sidebar transition-opacity delay-500 duration-200 ease-out starting:opacity-0"
    />
  ) : null;
}
