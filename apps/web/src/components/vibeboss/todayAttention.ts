import type {
  VibeBossTodayState,
  VibeBossTodayAttentionReason,
  VibeBossTodayAttentionTodo,
  VibeBossTodayMeetings,
  VibeBossTodaySnooze,
  VibeBossTodayTodo,
} from "@t3tools/contracts";
import { msg, part, plural } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

const MINUTE = 60_000;
const DAY = 86_400_000;
/** A reminder needs this much free time before the next meeting. */
const MEETING_GAP_MS = 15 * MINUTE;

const two = (value: number) => String(value).padStart(2, "0");
const clock = (iso: string) => {
  const at = new Date(iso);
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
};
const monthDay = (date: string) => date.slice(5);

/** "周五" when the date falls within the next six days, else "12-12". */
function dayName(date: string, now: Date, resolve: MessageResolver) {
  const day = new Date(`${date}T00:00:00`);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((day.getTime() - today.getTime()) / DAY);
  if (diff < 0 || diff > 6) return monthDay(date);
  const names = [
    msg("Sun"),
    msg("Mon"),
    msg("Tue"),
    msg("Wed"),
    msg("Thu"),
    msg("Fri"),
    msg("Sat"),
  ];
  return resolve(names[day.getDay()] ?? "");
}

/** The few words a row, the HUD and a notification show for one reason. */
export function reasonShort(
  reason: VibeBossTodayAttentionReason,
  now: Date,
  resolve: MessageResolver,
): string {
  switch (reason.kind) {
    case "overdue": {
      const days = reason.days;
      return days <= 0
        ? resolve(msg("Past its deadline"))
        : resolve(
            msg`Overdue by ${plural({ days }, { one: part`${{ days }} day`, other: part`${{ days }} days` })}`,
          );
    }
    case "dueToday":
      return resolve(msg`Due today at ${{ time: reason.time }}`);
    case "awaitingReply":
      return reason.count >= 2
        ? resolve(msg`${{ who: reason.who }} asked ${{ count: reason.count }} times`)
        : resolve(msg`${{ who: reason.who }} is waiting`);
    case "dueThisWeek":
      return resolve(
        msg`Due ${{ day: dayName(reason.date, now, resolve) }}, quiet for ${{ days: reason.quietDays }} days`,
      );
  }
}

/** The fuller sentence the detail panel lists under "why now". */
export function reasonDetail(
  reason: VibeBossTodayAttentionReason,
  now: Date,
  resolve: MessageResolver,
): string {
  switch (reason.kind) {
    case "overdue":
      return reason.days <= 0
        ? resolve(msg("The deadline has just passed"))
        : resolve(msg`Past its deadline by ${{ days: reason.days }} days`);
    case "dueToday":
      return resolve(msg`Due today at ${{ time: reason.time }}`);
    case "awaitingReply":
      return reason.count >= 2
        ? resolve(
            msg`${{ who: reason.who }} has asked ${{ count: reason.count }} times since ${{ since: shortStamp(reason.since) }}, and you have not replied`,
          )
        : resolve(
            msg`${{ who: reason.who }} asked at ${{ since: shortStamp(reason.since) }} and you have not replied`,
          );
    case "dueThisWeek":
      return resolve(
        msg`Due ${{ day: dayName(reason.date, now, resolve) }}, with nothing new for ${{ days: reason.quietDays }} days`,
      );
  }
}

/** Sender times arrive either as ISO or already as "12-05 11:20"; keep the short form. */
function shortStamp(value: string) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || !value.includes("T")) return value;
  const at = new Date(parsed);
  return `${two(at.getMonth() + 1)}-${two(at.getDate())} ${clock(value)}`;
}

/** All reasons in one line: "过期 3 天，施雨纯在等". */
export const reasonsLine = (
  todo: Pick<VibeBossTodayAttentionTodo, "reasons">,
  now: Date,
  resolve: MessageResolver,
) => todo.reasons.map((reason) => reasonShort(reason, now, resolve)).join(resolve(msg(", ")));

export const snoozeLabel = (mode: VibeBossTodaySnooze, resolve: MessageResolver) =>
  mode === "later" ? resolve(msg("Remind me later")) : resolve(msg("Remind me tomorrow"));

/** The mark a snoozed row keeps: "14:00 后再提" or "明天再提"; null once it has come back. */
export function snoozedTag(
  todo: Pick<VibeBossTodayTodo, "snoozedUntil" | "snoozeMode" | "done">,
  now: Date,
  resolve: MessageResolver,
): string | null {
  if (todo.done || todo.snoozedUntil === undefined) return null;
  const until = Date.parse(todo.snoozedUntil);
  if (!Number.isFinite(until) || until <= now.getTime()) return null;
  const sameDay = new Date(until).toDateString() === now.toDateString();
  return todo.snoozeMode === "later" && sameDay
    ? resolve(msg`Back at ${{ time: clock(todo.snoozedUntil) }}`)
    : resolve(msg("Back tomorrow"));
}

export interface PinnedTodo {
  readonly attention: VibeBossTodayAttentionTodo;
  readonly todo: VibeBossTodayTodo;
}

/**
 * The "do now" list matched to live to-dos. A server answer can trail a local change by a moment,
 * so a to-do that is done, shelved or gone by now is dropped rather than shown twice.
 */
export function pinnedTodos(
  attention: ReadonlyArray<VibeBossTodayAttentionTodo>,
  todos: ReadonlyArray<VibeBossTodayTodo>,
): ReadonlyArray<PinnedTodo> {
  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  const seen = new Set<string>();
  return attention.flatMap((entry) => {
    const todo = byId.get(entry.todoId);
    if (!todo || todo.done || todo.shelvedAt !== undefined || seen.has(todo.id)) return [];
    seen.add(todo.id);
    return [{ attention: entry, todo }];
  });
}

/** Days since anything last happened on a shelved to-do, for "9 天没动静". */
export function quietDays(todo: VibeBossTodayTodo, now: Date): number {
  const times = [
    todo.createdAt,
    todo.lastReplyAt,
    ...todo.messages.map((message) => message.at),
    ...(todo.replyRequests ?? []).map((message) => message.at),
  ]
    .map((value) => Date.parse(value ?? ""))
    .filter(Number.isFinite);
  const last = times.length > 0 ? Math.max(...times) : Date.parse(todo.shelvedAt ?? "");
  if (!Number.isFinite(last)) return 0;
  return Math.max(0, Math.floor((now.getTime() - last) / DAY));
}

/**
 * Whether now is a good moment to remind: the calendar is readable, no meeting is on and the next
 * one is at least 15 minutes away. Without calendar access nothing is pushed; the lists still show.
 */
export function freeToRemind(meetings: VibeBossTodayMeetings | null, now: Date): boolean {
  if (meetings === null || meetings.status !== "ok") return false;
  const at = now.getTime();
  return meetings.meetings.every((meeting) => {
    if (meeting.allDay || meeting.canceled || meeting.myStatus === "declined") return true;
    const start = Date.parse(meeting.start);
    const end = Date.parse(meeting.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return true;
    if (start <= at && at < end) return false;
    return start <= at || start - at >= MEETING_GAP_MS;
  });
}

export interface ReminderGate {
  /** The HUD's do-not-disturb switch, which quiets reminders everywhere. */
  readonly doNotDisturb: boolean;
  /** Notifications are on in settings and the browser allows them. */
  readonly canNotify: boolean;
  /** This window draws the macOS HUD and it is turned on. */
  readonly canPeek: boolean;
  /** The server claims per channel; an older one only knows a single, system claim. */
  readonly channels: boolean;
}

/** "legacy" is the old single claim, sent without a channel to a server that predates them. */
export type ReminderClaim = "system" | "hud" | "legacy";

/**
 * Which reminders this window may claim, before asking the calendar. Each channel is spent for
 * the day once taken, so a window claims only what it can actually show.
 */
export function reminderClaims(gate: ReminderGate): ReadonlyArray<ReminderClaim> {
  if (gate.doNotDisturb) return [];
  if (!gate.channels) return gate.canNotify ? ["legacy"] : [];
  return [
    ...(gate.canNotify ? ["system" as const] : []),
    ...(gate.canPeek ? ["hud" as const] : []),
  ];
}

/**
 * When to read the list next. Only a successful read's snooze time counts: a failed read keeps
 * the last answer, whose snooze may already be past, and would retry every second.
 */
export function nextReadDelay(nextSnoozeAt: string | null, now: number, pollMs: number): number {
  const snoozeWait = Date.parse(nextSnoozeAt ?? "") - now + 1_000;
  return Number.isFinite(snoozeWait) ? Math.max(1_000, Math.min(pollMs, snoozeWait)) : pollMs;
}

/** A full state and when this window received it. */
export interface ReceivedTodayState {
  readonly state: VibeBossTodayState;
  readonly receivedAt: number;
}

/**
 * The state an open Today shows: the higher store version wins, and at the same version the one
 * received later wins, whichever read it came from (extraction progress moves without a new
 * version). An unchecked passive snapshot keeps the last known agent and Reminders status.
 */
export function newestTodayState(
  previous: ReceivedTodayState | null,
  active: ReceivedTodayState | null,
  passive: ReceivedTodayState | null,
): ReceivedTodayState | null {
  const versioned = [passive, active, previous].filter(
    (entry): entry is ReceivedTodayState => entry != null && entry.state.storeVersion !== undefined,
  );
  if (versioned.length === 0) return active ?? previous;
  const order = versioned.toSorted(
    (a, b) =>
      (b.state.storeVersion ?? 0) - (a.state.storeVersion ?? 0) || b.receivedAt - a.receivedAt,
  );
  const best = order[0] ?? null;
  const known = (entry: ReceivedTodayState) => entry.state.runtimeStatusKnown !== false;
  if (best === null || known(best)) return best;
  const lastKnown = order.find(known);
  return lastKnown === undefined
    ? best
    : {
        ...best,
        state: {
          ...best.state,
          agent: lastKnown.state.agent,
          reminders: lastKnown.state.reminders,
        },
      };
}
