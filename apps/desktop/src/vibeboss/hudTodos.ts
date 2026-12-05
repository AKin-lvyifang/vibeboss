import type { VibeBossHudSnapshot } from "@t3tools/contracts";

export type HudTab = "threads" | "todos" | "usage";

type HudTodo = NonNullable<VibeBossHudSnapshot["todos"]>[number];
type HudNotice = NonNullable<VibeBossHudSnapshot["todoNotice"]>;

export const hudTodoKey = (todo: Pick<HudTodo, "environmentId" | "todoId">) =>
  `${todo.environmentId}:${todo.todoId}`;
const hudNoticeKey = (notice: HudNotice) => `${hudTodoKey(notice)}:${notice.at}`;

/** Opening from a reminder lands on to-dos; any other opening keeps the tab used last. */
export function tabOnOpen(last: HudTab, fromReminder: boolean, hasTodoTab: boolean): HudTab {
  if (fromReminder && hasTodoTab) return "todos";
  return last === "todos" && !hasTodoTab ? "threads" : last;
}

/** A reminder whose row never arrives stops waiting after this long. */
export const NOTICE_WAIT_MS = 10 * 60_000;

/**
 * The reminder waiting to peek, with its row, or null. A reminder stays pending until it has
 * actually been drawn (`shown` holds those), its row is in the list, and it is under ten
 * minutes old; a to-do that was done or snoozed meanwhile has left the list and never peeks.
 */
export function pendingTodoPeek(
  snapshot: Pick<VibeBossHudSnapshot, "todoNotice" | "todos">,
  shown: ReadonlySet<string>,
  now: number,
): { readonly noticeKey: string; readonly todo: HudTodo } | null {
  const notice = snapshot.todoNotice;
  if (!notice) return null;
  const noticeKey = hudNoticeKey(notice);
  if (shown.has(noticeKey) || now - Date.parse(notice.at) >= NOTICE_WAIT_MS) return null;
  const todo = snapshot.todos?.find((row) => hudTodoKey(row) === hudTodoKey(notice));
  return todo ? { noticeKey, todo } : null;
}
