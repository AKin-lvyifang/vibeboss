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

/**
 * The to-do a fresh reminder should peek at. Every snapshot repeats the latest notice, so it
 * counts once by its key; the first snapshot only records what was already there.
 */
export function freshNotice(
  snapshot: Pick<VibeBossHudSnapshot, "todoNotice" | "todos">,
  knownKey: string | null | undefined,
): { readonly key: string | null; readonly peek: string | null } {
  const notice = snapshot.todoNotice;
  const key = notice ? hudNoticeKey(notice) : null;
  if (!notice || knownKey === undefined || key === knownKey) return { key, peek: null };
  const listed = snapshot.todos?.some((todo) => hudTodoKey(todo) === hudTodoKey(notice));
  return { key, peek: listed ? hudTodoKey(notice) : null };
}
