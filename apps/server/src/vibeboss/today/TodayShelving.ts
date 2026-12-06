// @effect-diagnostics globalDate:off - compare timestamps from the captured extraction window.
import type { VibeBossTodayTodo } from "@t3tools/contracts";
import type { Facts } from "./TodayLogic.ts";

const SHELF_AFTER_DAYS = 7;
export const DAY_MS = 86_400_000;

export function lastActivity(todo: VibeBossTodayTodo) {
  return Math.max(Date.parse(todo.createdAt), lastMessageTime(todo));
}

export function lastMessageTime(todo: VibeBossTodayTodo) {
  let last = Date.parse(todo.lastReplyAt ?? "") || -Infinity;
  for (const messages of [todo.messages, todo.replyRequests ?? []]) {
    for (const message of messages) {
      const at = Date.parse(message.at);
      if (at > last) last = at;
    }
  }
  return last;
}

export function shelveQuietTodos(
  todos: readonly VibeBossTodayTodo[],
  facts: Facts,
  excluded: readonly string[],
  end: string,
) {
  const cutoff = Date.parse(end) - SHELF_AFTER_DAYS * DAY_MS;
  const skipped = new Set([...excluded, ...(facts.skippedChatIds ?? [])]);
  const unread = facts.gaps.filter((gap) => gap.scope === "chat");
  const directSearchComplete =
    facts.chats !== undefined && !facts.gaps.some((gap) => gap.scope === "p2p");
  let shelved = 0;
  const next = todos.map((todo) => {
    if (
      todo.done ||
      todo.shelvedAt ||
      todo.shelfOff ||
      todo.source !== "lark" ||
      todo.reminderId ||
      todo.tier !== "mid" ||
      todo.due ||
      !(lastActivity(todo) <= cutoff)
    )
      return todo;
    // Old to-dos have only a display name. Require one unambiguous chat in the fetched roster.
    const matches =
      facts.chats?.filter((chat) =>
        todo.chatId ? chat.id === todo.chatId : todo.chat && chat.name === todo.chat,
      ) ?? [];
    const id = todo.chatId ?? (matches.length === 1 ? matches[0]!.id : undefined);
    if (
      !id ||
      skipped.has(id) ||
      unread.some((gap) => (gap.chatId ? gap.chatId === id : !gap.chat || gap.chat === todo.chat))
    )
      return todo;
    if (matches.length !== 1 && !(todo.directChat && directSearchComplete)) return todo;
    shelved++;
    return { ...todo, shelvedAt: end };
  });
  return { todos: next, shelved };
}
