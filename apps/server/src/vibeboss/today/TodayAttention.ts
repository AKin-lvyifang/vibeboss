// @effect-diagnostics globalDate:off - deadlines and notification dates use the host's local calendar.
import type {
  VibeBossTodayAttentionReason,
  VibeBossTodayAttentionTodo,
  VibeBossTodaySnooze,
  VibeBossTodayTodo,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as MacCalendar from "./MacCalendar.ts";
import type { MacEvent } from "./MacCalendar.ts";
import { localDate } from "./TodayLogic.ts";
import { DAY_MS, lastActivity } from "./TodayShelving.ts";

const ATTENTION_LIMIT = 7;
export const NOTIFICATION_INTERVAL_MS = 30 * 60_000;

export function attentionTodos(
  todos: readonly VibeBossTodayTodo[],
  now: Date,
  enabled = true,
): VibeBossTodayAttentionTodo[] {
  if (!enabled) return [];
  const today = localDate(now);
  const sunday = new Date(now);
  sunday.setDate(now.getDate() + ((7 - now.getDay()) % 7));
  const rows = [];
  for (const todo of todos) {
    if (
      todo.done ||
      todo.shelvedAt ||
      todo.tier !== "hi" ||
      Date.parse(todo.snoozedUntil ?? "") > now.getTime()
    )
      continue;
    const reasons: VibeBossTodayAttentionReason[] = [];
    const due = todo.due;
    const deadline = due ? Date.parse(`${due.date}T${due.time}:00`) : Infinity;
    const overdue = deadline < now.getTime();
    if (due && overdue) {
      reasons.push({ kind: "overdue", days: (Date.parse(today) - Date.parse(due.date)) / DAY_MS });
    } else if (due?.date === today) {
      reasons.push({ kind: "dueToday", time: due.time });
    }
    const requests = todo.replyRequests ?? [];
    const who = requests.at(-1)?.sender;
    const bySender = requests.filter((request) => request.sender === who);
    const since = bySender[0]?.at;
    if (who && since) reasons.push({ kind: "awaitingReply", who, count: bySender.length, since });
    const quietDays = Math.floor((now.getTime() - lastActivity(todo)) / DAY_MS);
    if (due && due.date > today && due.date <= localDate(sunday) && quietDays >= 3)
      reasons.push({ kind: "dueThisWeek", date: due.date, quietDays });
    if (reasons.length)
      rows.push({
        overdue,
        deadline,
        waiting: since ? Date.parse(since) : Infinity,
        entry: {
          todoId: todo.id,
          title: todo.title,
          project: todo.project,
          reasons,
          snooze: due?.date === today ? ("later" as const) : ("tomorrow" as const),
        },
      });
  }
  return rows
    .sort(
      (a, b) =>
        Number(b.overdue) - Number(a.overdue) ||
        a.deadline - b.deadline ||
        a.waiting - b.waiting ||
        a.entry.todoId.localeCompare(b.entry.todoId),
    )
    .slice(0, ATTENTION_LIMIT)
    .map((row) => row.entry);
}

export function snoozeUntil(mode: VibeBossTodaySnooze, now: Date) {
  if (mode === "tomorrow") {
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    return tomorrow.toISOString();
  }
  return new Date(now.getTime() + 2 * 3_600_000).toISOString();
}

function afterMeetings(start: number, meetings: readonly MacEvent[]) {
  let resume = start;
  for (const event of meetings.toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    if (
      !event.canceled &&
      !event.allDay &&
      event.myStatus !== "declined" &&
      Date.parse(event.start) <= resume &&
      resume < Date.parse(event.end)
    )
      resume = Date.parse(event.end);
  }
  return resume;
}

// Keep a resolved snooze from re-reading its old meetings on every lightweight refresh.
const resumedLater = new Map<string, string>();
export const attentionView = Effect.fn("Today.attentionView")(function* (
  stored: readonly VibeBossTodayTodo[],
  now: Date,
  enabled: boolean,
) {
  const initial = attentionTodos(stored, now, enabled);
  const later = stored.filter((t) => t.snoozeMode === "later" && t.snoozedUntil);
  const active = new Set(later.map((t) => t.id));
  for (const id of resumedLater.keys()) if (!active.has(id)) resumedLater.delete(id);
  const expired = initial.length
    ? later.filter(
        (t) =>
          t.tier === "hi" &&
          !t.done &&
          !t.shelvedAt &&
          Date.parse(t.snoozedUntil!) <= now.getTime() &&
          resumedLater.get(t.id) !== t.snoozedUntil,
      )
    : [];
  const extensions = new Map<string, string>();
  if (expired.length) {
    const from = Math.min(...expired.map((t) => Date.parse(t.snoozedUntil!)));
    const events = yield* Effect.promise(() =>
      MacCalendar.events(
        DateTime.formatIso(DateTime.makeUnsafe(from)),
        DateTime.formatIso(DateTime.makeUnsafe(now.getTime() + 1000)),
      ),
    );
    for (const t of expired) {
      const until = t.snoozedUntil!;
      const end = afterMeetings(Date.parse(until), events.status === "ok" ? events.value : []);
      if (end > now.getTime()) extensions.set(t.id, DateTime.formatIso(DateTime.makeUnsafe(end)));
      else resumedLater.set(t.id, until);
    }
  }
  const todos = extensions.size
    ? stored.map((t) => (extensions.has(t.id) ? { ...t, snoozedUntil: extensions.get(t.id) } : t))
    : stored;
  const wake = enabled
    ? todos.reduce((next, t) => {
        const until = Date.parse(t.snoozedUntil ?? "");
        return !t.done && !t.shelvedAt && t.tier === "hi" && until > now.getTime()
          ? Math.min(next, until)
          : next;
      }, Infinity)
    : Infinity;
  return {
    todos,
    attentionTodos: extensions.size ? attentionTodos(todos, now, enabled) : initial,
    nextSnoozeAt: Number.isFinite(wake) ? DateTime.formatIso(DateTime.makeUnsafe(wake)) : null,
  };
});
