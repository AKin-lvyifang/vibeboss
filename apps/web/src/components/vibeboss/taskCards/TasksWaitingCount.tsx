import { useSuperAgentWaitingCount } from "../superAgent/superAgentState";

/** How many tasks wait for the user, whatever the list is filtered by. */
export function TasksWaitingCount() {
  const count = useSuperAgentWaitingCount();
  return count === 0 ? null : (
    <span className="ms-1.5 shrink-0 font-medium text-2xs text-warning-foreground tabular-nums">
      {count}
    </span>
  );
}
