// oxlint-disable effecttsgo/global-random, effecttsgo/global-date -- Runs in the sandboxed HUD preload, which has no Effect runtime.
import type { VibeBossHudRow, VibeBossHudSnapshot } from "@t3tools/contracts";

type MemoryItem = NonNullable<VibeBossHudRow["memoryItems"]>[number];

export const hudMemoryItemId = (row: Pick<VibeBossHudRow, "key">, item: MemoryItem) =>
  `${row.key}:${item.proposalId}:${item.itemId}`;

export const hudMemoryPending = (row: Pick<VibeBossHudRow, "memoryItems">) =>
  (row.memoryItems ?? []).filter((item) => item.state === "pending").length;

export interface HudMemoryCard {
  readonly proposalId: string;
  readonly revision: number;
  readonly items: ReadonlyArray<MemoryItem>;
  /** "Save all" is offered for this card alone, and only when nothing in it is still unseen. */
  readonly canSaveAll: boolean;
}

/** A row's items by the card they belong to, in order: each card is answered on its own. */
export function hudMemoryCards(row: Pick<VibeBossHudRow, "memoryItems">): HudMemoryCard[] {
  const cards = new Map<string, { revision: number; items: MemoryItem[] }>();
  for (const item of row.memoryItems ?? []) {
    const card = cards.get(item.proposalId) ?? { revision: item.proposalRevision, items: [] };
    card.items.push(item);
    cards.set(item.proposalId, card);
  }
  return [...cards].map(([proposalId, card]) => {
    const pending = card.items.filter((item) => item.state === "pending");
    return {
      proposalId,
      revision: card.revision,
      items: card.items,
      canSaveAll: pending.length > 1 && !pending.some((item) => item.unseenChange === true),
    };
  });
}

/**
 * The right ear counts only when there is something to count beside something else: memory to
 * confirm or reminders. A lone approval keeps the full "who needs approval" status there.
 */
export function hudEarCounts(snapshot: Pick<VibeBossHudSnapshot, "groups" | "todos">): boolean {
  if ((snapshot.todos?.length ?? 0) > 0) return true;
  return snapshot.groups.some((group) => group.rows.some((row) => hudMemoryPending(row) > 0));
}

let counter = 0;
/**
 * One per click, so the server answers a resent click once. The HUD page is a data: URL, not a
 * secure context, so crypto.randomUUID is missing there; getRandomValues is not.
 */
export function hudClientRequestId(
  random: Pick<Crypto, "getRandomValues"> | undefined = globalThis.crypto,
) {
  const bytes = new Uint8Array(12);
  if (typeof random?.getRandomValues === "function") {
    random.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index++)
      bytes[index] = Math.floor(Math.random() * 256);
  }
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `hud-${Date.now().toString(36)}-${(counter++).toString(36)}-${hex}`;
}
