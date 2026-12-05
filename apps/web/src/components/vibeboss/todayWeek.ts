import { todayTodoDate, type VibeBossTodayDue, type VibeBossTodayTodo } from "@t3tools/contracts";

const DAY = 86_400_000;
export const DEFAULT_DUE_TIME = "18:00";

const pad = (value: number) => String(value).padStart(2, "0");
export const isoDate = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const parseDate = (value: string) => new Date(`${value}T00:00:00`);

/** Monday of the week `offset` weeks from the one holding `now`. */
export function weekStart(now: Date, offset: number): Date {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7) + offset * 7);
  return day;
}

export interface WeekView {
  readonly groups: ReadonlyArray<{
    readonly project: string;
    readonly todos: ReadonlyArray<VibeBossTodayTodo>;
  }>;
  readonly skipped: ReadonlyArray<VibeBossTodayTodo>;
  /** Quiet ones put aside by extraction; they leave the groups until something new arrives. */
  readonly shelved: ReadonlyArray<VibeBossTodayTodo>;
  /** Auto-completed ones first, so a check after extraction starts with them. */
  readonly done: ReadonlyArray<VibeBossTodayTodo>;
}

const TIER_ORDER = { hi: 0, mid: 1, lo: 2 } as const;
const dueKey = (todo: VibeBossTodayTodo) =>
  todo.due === null ? "9999" : `${todo.due.date} ${todo.due.time}`;

/**
 * The to-dos one week shows. The current week also holds open to-dos without a deadline and those
 * whose deadline passed, so nothing unfinished drops out of sight. Done to-dos without a deadline
 * sit in the week they were done.
 */
export function weekView(
  todos: ReadonlyArray<VibeBossTodayTodo>,
  projects: ReadonlyArray<string>,
  start: Date,
  now: Date,
): WeekView {
  const from = isoDate(start);
  const to = isoDate(new Date(start.getTime() + 7 * DAY));
  const current = isoDate(weekStart(now, 0)) === from;
  const inWeek = (todo: VibeBossTodayTodo) => {
    const date = todayTodoDate(todo);
    if ((todo.done || todo.due !== null) && date >= from && date < to) return true;
    return current && !todo.done && (todo.due === null || todo.due.date < from);
  };
  const shown = todos.filter(inWeek);
  const open = shown
    .filter((todo) => !todo.done && todo.shelvedAt === undefined)
    .toSorted(
      (a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || dueKey(a).localeCompare(dueKey(b)),
    );
  const active = open.filter((todo) => todo.tier !== "lo");
  const order = [...projects, ...active.map((todo) => todo.project)];
  const names = [...new Set(order)].filter((name) => active.some((todo) => todo.project === name));
  return {
    groups: names.map((project) => ({
      project,
      todos: active.filter((todo) => todo.project === project),
    })),
    skipped: open.filter((todo) => todo.tier === "lo"),
    shelved: shown.filter((todo) => !todo.done && todo.shelvedAt !== undefined),
    done: shown
      .filter((todo) => todo.done)
      .toSorted((a, b) => Number(b.doneBy === "auto") - Number(a.doneBy === "auto")),
  };
}

/** Whether an open to-do's deadline fell before this week, so it rolled over. */
export const rolledOver = (todo: VibeBossTodayTodo, now: Date) =>
  !todo.done && todo.due !== null && todo.due.date < isoDate(weekStart(now, 0));

/** "周一 15:00" inside the current week, "12-08 18:00" outside it. */
export function dueLabel(due: VibeBossTodayDue, now: Date, weekdays: ReadonlyArray<string>) {
  const date = parseDate(due.date);
  const diff = Math.round((date.getTime() - weekStart(now, 0).getTime()) / DAY);
  const day =
    diff >= 0 && diff < 7
      ? (weekdays[(date.getDay() + 6) % 7] ?? "")
      : `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${due.time}`;
}

/** The first paragraph of the first section: the card at the top of the list. */
export function currentFocus(goals: string): string {
  const body = goals.split(/^## .*$/m)[1] ?? "";
  return (
    body
      .trim()
      .split(/\n\s*\n/)[0]
      ?.trim() ?? ""
  );
}

export interface GoalSection {
  readonly title: string;
  readonly body: string;
}

export const splitGoals = (goals: string): Array<GoalSection> =>
  goals
    .split(/^## /m)
    .slice(1)
    .map((chunk) => {
      const [title = "", ...rest] = chunk.split("\n");
      return { title: title.trim(), body: rest.join("\n").trim() };
    });

export const joinGoals = (sections: ReadonlyArray<GoalSection>) =>
  sections.map((section) => `## ${section.title}\n${section.body.trim()}\n`).join("\n");
