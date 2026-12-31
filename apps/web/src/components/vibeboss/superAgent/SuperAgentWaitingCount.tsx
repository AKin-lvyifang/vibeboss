import { waitingCountLabel } from "@t3tools/client-runtime/vibeboss-super-agent";

import { cn } from "~/lib/utils";
import { useSuperAgentWaitingCount } from "./superAgentState";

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

export function SuperAgentWaitingCount({ className }: { readonly className?: string }) {
  return <WaitingCount count={useSuperAgentWaitingCount()} {...(className ? { className } : {})} />;
}
