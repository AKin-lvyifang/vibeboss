// VibeBoss: turns the Mac's calendar events into meetings and keeps reminders in step with the
// Today to-dos. The Mac stays the source of truth for a reminder's title, deadline and done state,
// except that a deadline the user changed in VibeBoss stays until the Mac's own value changes.
// oxlint-disable effecttsgo/global-date -- reminder deadlines are shown in the machine's local time.
import {
  type VibeBossTodayDue,
  type VibeBossTodayMeeting,
  type VibeBossTodayTier,
  type VibeBossTodayTodo,
  VibeBossTodayTodoContent,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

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

const shortName = (name: string) =>
  name.match(/[（(]([^()（）]+)[)）]/)?.[1]?.trim() ?? name.trim();

/**
 * Lark writes its own block into a synced event's notes: a sync notice, the time, the video link,
 * the meeting ID and the attendee list. Pull the attendees out and keep only the real description.
 */
function splitLarkNotes(notes: string): { people: Array<string>; description: string } {
  const lines = notes.split("\n");
  const people: Array<string> = [];
  const kept: Array<string> = [];
  let inAttendees = false;
  for (const raw of lines) {
    const line = raw.trim();
    const attendeeStart = line.match(/^(?:参与者|Attendees)\s*[•·]?\s*(.*)$/);
    if (attendeeStart) {
      inAttendees = true;
      const first = attendeeStart[1]?.replace(/^[•·]\s*/, "") ?? "";
      if (first !== "") people.push(shortName(first.replace(/\s*(组织者|Organizer)\s*$/, "")));
      continue;
    }
    if (inAttendees && /^[•·]/.test(line)) {
      people.push(shortName(line.replace(/^[•·]\s*/, "").replace(/\s*(组织者|Organizer)\s*$/, "")));
      continue;
    }
    inAttendees = false;
    if (
      /^此日程同步自飞书|^This event is synced from|^时间\s|^视频会议\s|^会议\s*ID\s|^重复性\s|^查看所有参与者信息|^View all attendees/.test(
        line,
      )
    ) {
      continue;
    }
    kept.push(raw);
  }
  return { people: [...new Set(people.filter(Boolean))], description: kept.join("\n").trim() };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
      const lark = splitLarkNotes(notes);
      return {
        id: event.id,
        title,
        start: event.start,
        end: event.end,
        allDay: event.allDay,
        location: event.location,
        calendar: event.calendar,
        notes: lark.description
          .replace(new RegExp(`^${escapeRegExp(title)}\\s*(\\n|$)`), "")
          .trim(),
        joinUrl: [event.url, event.location, notes].join(" ").match(JOIN_URL)?.[0] ?? "",
        attendees: Math.max(event.attendees, lark.people.length),
        people: lark.people,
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

const sameTodoContent = Schema.toEquivalence(VibeBossTodayTodoContent);

export function changedReminderIds(
  before: readonly VibeBossTodayTodo[],
  current: readonly VibeBossTodayTodo[],
): Set<string> {
  const remaining = new Map<string, VibeBossTodayTodo>();
  for (const todo of before) {
    if (todo.reminderId !== undefined) remaining.set(todo.reminderId, todo);
  }
  const changed = new Set<string>();
  for (const todo of current) {
    const id = todo.reminderId;
    if (id === undefined) continue;
    const original = remaining.get(id);
    if (!original || !sameTodoContent(original, todo)) changed.add(id);
    remaining.delete(id);
  }
  for (const removed of remaining.keys()) changed.add(removed);
  return changed;
}

/**
 * Brings reminders into the to-do list. New open reminders become to-dos; changes made on the Mac
 * flow in; a reminder deleted on the Mac drops its open to-do.
 */
export function syncReminders(input: {
  readonly todos: ReadonlyArray<VibeBossTodayTodo>;
  readonly reminders: ReadonlyArray<MacReminder>;
  readonly seen: Readonly<Record<string, ReminderSeen>>;
  readonly locallyChanged?: ReadonlySet<string> | undefined;
  readonly now: string;
  readonly newId: () => string;
}): { todos: Array<VibeBossTodayTodo>; seen: Record<string, ReminderSeen>; changed: boolean } {
  const byId = new Map(input.reminders.map((reminder) => [reminder.id, reminder]));
  const seen: Record<string, ReminderSeen> = {};
  let changed = false;
  const todos: Array<VibeBossTodayTodo> = [];
  const linked = new Set(input.locallyChanged);
  for (const todo of input.todos) {
    if (todo.reminderId === undefined) {
      todos.push(todo);
      continue;
    }
    if (input.locallyChanged?.has(todo.reminderId)) {
      const previous = input.seen[todo.reminderId];
      if (previous) seen[todo.reminderId] = previous;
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
