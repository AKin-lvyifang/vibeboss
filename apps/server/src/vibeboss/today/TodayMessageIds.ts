import type { Draft, FactMessage } from "./TodayLogic.ts";

/** Each successful model call owns its numbering, including a shortened retry. */
export function messageIds(rows: readonly FactMessage[]) {
  const ids = new Map(rows.map((row, i) => [`M${i + 1}`, row.id]));
  const resolve = (value: unknown) =>
    typeof value === "string" ? ids.get(value.trim()) : undefined;
  const resolveList = (value: unknown) => (Array.isArray(value) ? value.map(resolve) : undefined);
  return { resolve, resolveList };
}

export function restoreDrafts(drafts: readonly Draft[], rows: readonly FactMessage[]) {
  const { resolve, resolveList } = messageIds(rows);
  return drafts.map((draft) => ({
    ...draft,
    messageId: resolve(draft?.messageId),
    relatedMessageIds: resolveList(draft?.relatedMessageIds),
    requestIds: resolveList(draft?.requestIds),
    replyId: resolve(draft?.replyId),
  }));
}

export function restoreReport(reply: Record<string, unknown>, rows: readonly FactMessage[]) {
  const { resolveList } = messageIds(rows);
  const restore = (items: unknown) =>
    Array.isArray(items)
      ? items.map((item: unknown) =>
          item && typeof item === "object" && "messageIds" in item
            ? { ...item, messageIds: resolveList(item.messageIds) }
            : item,
        )
      : items;
  return { ...reply, replies: restore(reply.replies), updates: restore(reply.updates) };
}
