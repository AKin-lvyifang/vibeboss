// VibeBoss: turns the Mac's calendar events into meetings and keeps reminders in step with the
// Today to-dos. The Mac stays the source of truth for a reminder's title, deadline and done state,
// except that a deadline the user changed in VibeBoss stays until the Mac's own value changes.
// @effect-diagnostics globalDate:off - reminder deadlines are shown in the machine's local time.
import type {
  VibeBossTodayDue,
  VibeBossTodayMeeting,
  VibeBossTodayTier,
  VibeBossTodayTodo,
} from "@t3tools/contracts";

import type { MacEvent, MacReminder } from "./MacCalendar.ts";

const JOIN_URL =
  /https?:\/\/[^\s"'<>）)]*(?:vc\.larkenterprise\.com|vc\.feishu\.cn|zoom\.us|meeting\.tencent\.com|teams\.microsoft\.com|meet\.google\.com)[^\s"'<>）)]*/i;

const decodeEntities = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"');

const STATUS_RANK = { accepted: 0, tentative: 1, pending: 2, declined: 3 } as const;

/**
 * Calendars often hold the same meeting more than once (a Lark copy and an Exchange invite);
 * keep one per title and start, preferring the one the user answered.
 */
export function toMeetings(
  events: ReadonlyArray<MacEvent>,
  tiers: Readonly<Record<string, VibeBossTodayTier>>,
): Array<VibeBossTodayMeeting> {
  const byKey = new Map<string, MacEvent>();
  for (const event of events) {
    const key = `${event.title.trim()}|${event.start}`;
    const kept = byKey.get(key);
    const rank = (item: MacEvent) => STATUS_RANK[item.myStatus ?? "pending"];
    if (
      kept === undefined ||
      rank(event) < rank(kept) ||
      (rank(event) === rank(kept) && event.attendees > kept.attendees)
    ) {
      byKey.set(key, event);
    }
  }
  return [...byKey.values()]
    .toSorted((a, b) => a.start.localeCompare(b.start))
    .map((event) => {
      const notes = decodeEntities(event.notes).trim();
      const title = event.title.trim();
      return {
        id: event.id,
        title,
        start: event.start,
        end: event.end,
        allDay: event.allDay,
        location: event.location,
        calendar: event.calendar,
        notes,
        joinUrl: [event.url, event.location, notes].join(" ").match(JOIN_URL)?.[0] ?? "",
        attendees: event.attendees,
        organizer:
          event.organizer.replace(/\s*[（(][^()（）]*[)）]\s*$/, "").trim() || event.organizer,
        canceled: event.canceled,
        myStatus: event.myStatus ?? null,
        tier: tiers[title] ?? "mid",
      };
    });
}

export interface ReminderSeen {
  readonly title: string;
  readonly due: string | null;
}

const pad = (value: number) => String(value).padStart(2, "0");

function reminderDue(reminder: MacReminder): VibeBossTodayDue | null {
  if (reminder.due === undefined) return null;
  const date = new Date(reminder.due);
  if (Number.isNaN(date.getTime())) return null;
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time:
      reminder.dueHasTime === true ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : "18:00",
  };
}

const dueKey = (due: VibeBossTodayDue | null) => (due === null ? null : `${due.date} ${due.time}`);

/**
 * Brings reminders into the to-do list. New open reminders become to-dos; changes made on the Mac
 * flow in; a reminder deleted on the Mac drops its open to-do.
 */
export function syncReminders(input: {
  readonly todos: ReadonlyArray<VibeBossTodayTodo>;
  readonly reminders: ReadonlyArray<MacReminder>;
  readonly seen: Readonly<Record<string, ReminderSeen>>;
  readonly now: string;
  readonly newId: () => string;
}): { todos: Array<VibeBossTodayTodo>; seen: Record<string, ReminderSeen>; changed: boolean } {
  const byId = new Map(input.reminders.map((reminder) => [reminder.id, reminder]));
  const seen: Record<string, ReminderSeen> = {};
  let changed = false;
  const todos: Array<VibeBossTodayTodo> = [];
  const linked = new Set<string>();
  for (const todo of input.todos) {
    if (todo.reminderId === undefined) {
      todos.push(todo);
      continue;
    }
    const reminder = byId.get(todo.reminderId);
    if (reminder === undefined) {
      // Deleted on the Mac, or completed long ago: keep only what was already done.
      if (todo.done) todos.push(todo);
      else changed = true;
      continue;
    }
    linked.add(reminder.id);
    const due = reminderDue(reminder);
    const before = input.seen[reminder.id];
    let next = todo;
    if (before === undefined || before.title !== reminder.title)
      next = { ...next, title: reminder.title };
    if (before === undefined || before.due !== dueKey(due)) next = { ...next, due };
    if (reminder.done !== todo.done) {
      next = reminder.done
        ? { ...next, done: true, doneAt: input.now }
        : { ...next, done: false, doneAt: undefined };
    }
    if (next !== todo) changed = true;
    todos.push(next);
    seen[reminder.id] = { title: reminder.title, due: dueKey(due) };
  }
  for (const reminder of input.reminders) {
    if (linked.has(reminder.id) || reminder.done || reminder.title.trim() === "") continue;
    const due = reminderDue(reminder);
    changed = true;
    seen[reminder.id] = { title: reminder.title, due: dueKey(due) };
    todos.push({
      id: input.newId(),
      title: reminder.title,
      project: reminder.list || "提醒事项",
      tier: "mid",
      due,
      people: [],
      done: false,
      createdAt: input.now,
      source: "reminders",
      reminderId: reminder.id,
      why: "",
      background: reminder.notes,
      asks: [],
      waiting: "",
      chat: "",
      messages: [],
    });
  }
  return { todos, seen, changed };
}
