// oxlint-disable effecttsgo/global-date -- deadlines and notification dates use the host's local calendar.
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

type SnoozeResolution = { readonly base: string; readonly extendedUntil: string | null };
export type SnoozeResolutions = Map<string, SnoozeResolution>;

export function cachedAttentionView(
  stored: readonly VibeBossTodayTodo[],
  now: Date,
  enabled: boolean,
  resolutions?: ReadonlyMap<string, SnoozeResolution>,
) {
  const todos = resolutions?.size
    ? stored.map((todo) => {
        const cached = resolutions.get(todo.id);
        return cached?.extendedUntil &&
          todo.snoozeMode === "later" &&
          cached.base === todo.snoozedUntil &&
          Date.parse(cached.extendedUntil) > now.getTime()
          ? { ...todo, snoozedUntil: cached.extendedUntil }
          : todo;
      })
    : stored;
  const wake = enabled
    ? todos.reduce((next, todo) => {
        const until = Date.parse(todo.snoozedUntil ?? "");
        return !todo.done && !todo.shelvedAt && todo.tier === "hi" && until > now.getTime()
          ? Math.min(next, until)
          : next;
      }, Infinity)
    : Infinity;
  return {
    todos,
    attentionTodos: attentionTodos(todos, now, enabled),
    nextSnoozeAt: Number.isFinite(wake) ? DateTime.formatIso(DateTime.makeUnsafe(wake)) : null,
  };
}

export const attentionView = Effect.fn("Today.attentionView")(function* (
  stored: readonly VibeBossTodayTodo[],
  now: Date,
  enabled: boolean,
  resolutions: SnoozeResolutions,
) {
  const later = stored.filter((todo) => todo.snoozeMode === "later" && todo.snoozedUntil);
  const active = new Set(later.map((todo) => todo.id));
  for (const id of resolutions.keys()) if (!active.has(id)) resolutions.delete(id);
  const expired = later.filter((todo) => {
    const cached = resolutions.get(todo.id);
    // A resumed item stays visible even if a different meeting begins later in the day.
    const resumed = cached?.base === todo.snoozedUntil && cached?.extendedUntil === null;
    return (
      !resumed &&
      todo.tier === "hi" &&
      !todo.done &&
      !todo.shelvedAt &&
      Date.parse(todo.snoozedUntil!) <= now.getTime()
    );
  });
  if (expired.length && enabled && attentionTodos(stored, now).length) {
    const from = Math.min(...expired.map((todo) => Date.parse(todo.snoozedUntil!)));
    const events = yield* Effect.promise(() =>
      MacCalendar.events(
        DateTime.formatIso(DateTime.makeUnsafe(from)),
        DateTime.formatIso(DateTime.makeUnsafe(now.getTime() + 1000)),
      ),
    );
    for (const todo of expired) {
      const base = todo.snoozedUntil!;
      const end = afterMeetings(Date.parse(base), events.status === "ok" ? events.value : []);
      resolutions.set(todo.id, {
        base,
        extendedUntil: end > now.getTime() ? DateTime.formatIso(DateTime.makeUnsafe(end)) : null,
      });
    }
  }
  return cachedAttentionView(stored, now, enabled, resolutions);
});
