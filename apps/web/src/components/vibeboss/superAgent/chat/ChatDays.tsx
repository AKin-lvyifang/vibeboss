import { chatDayStarts } from "@t3tools/client-runtime/vibeboss-super-agent-chat";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import { useGT } from "gt-react";

import type { MessagesTimelineRow } from "~/components/chat/MessagesTimeline.logic";
import { useNowMinute } from "~/hooks/useNowMinute";

import css from "./superAgentChat.module.css";

const midnight = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Days of the Super Agent's conversation by the row they begin at. Empty in any other. */
export function useChatDays(
  threadRef: ScopedThreadRef | null,
  rows: ReadonlyArray<MessagesTimelineRow>,
): ReadonlyMap<string, number> {
  const now = useNowMinute();
  const starts =
    threadRef !== null && isSuperAgent(threadRef)
      ? chatDayStarts(
          rows.flatMap((row) =>
            row.kind === "message" || row.kind === "event"
              ? [{ id: row.id, day: midnight(new Date(row.createdAt)) }]
              : [],
          ),
          midnight(new Date(now)),
        )
      : [];
  // One string, so a streamed reply does not draw every row again.
  const key = JSON.stringify(starts.map(({ id, day }) => [id, day]));
  return new Map(JSON.parse(key) as ReadonlyArray<[string, number]>);
}

export function ChatDayRow({ day }: { readonly day: number }) {
  const gt = useGT();
  const now = new Date(useNowMinute());
  const date = new Date(day);
  const ago = (days: number) =>
    midnight(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)) === day;
  return (
    <div className="messages-timeline-row-frame">
      <div className={`chat-content-lane ${css.day}`}>
        {ago(0)
          ? gt`Today`
          : ago(1)
            ? gt`Yesterday`
            : date.toLocaleDateString(undefined, {
                month: "long",
                day: "numeric",
                ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
              })}
      </div>
    </div>
  );
}

/** What its folded work reads as. Undefined anywhere else, and for a turn that was cut short. */
export function useSuperAgentFoldLabel(
  threadRef: ScopedThreadRef | null,
  duration: string | undefined,
): string | undefined {
  const gt = useGT();
  return duration !== undefined && threadRef !== null && isSuperAgent(threadRef)
    ? gt`Handled in ${{ duration }}`
    : undefined;
}
