import type { VibeBossHudRow, VibeBossHudSnapshot } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  hudClientRequestId,
  hudEarCounts,
  hudMemoryCards,
  hudMemoryItemId,
  hudMemoryPending,
} from "./hudMemory.ts";

type Item = NonNullable<VibeBossHudRow["memoryItems"]>[number];
const item = (
  proposalId: string,
  itemId: string,
  state: Item["state"],
  revision = 1,
  extra: Partial<Item> = {},
): Item => ({
  proposalId,
  proposalRevision: revision,
  itemId,
  itemRevision: 1,
  text: itemId,
  destination: "项目评审要点",
  scope: "VibeBoss",
  state,
  ...extra,
});

afterEach(() => vi.unstubAllGlobals());

describe("HUD click ids", () => {
  it("works in the HUD page, a data: URL without crypto.randomUUID", () => {
    // What the sandboxed data: page offers: getRandomValues, and no randomUUID.
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(7),
    });
    expect("randomUUID" in globalThis.crypto).toBe(false);
    const first = hudClientRequestId();
    const second = hudClientRequestId();
    expect(first).toMatch(/^hud-[0-9a-z]+-[0-9a-z]+-(07){12}$/u);
    expect(second).not.toBe(first);
  });

  it("still makes unique ids with no crypto at all", () => {
    vi.stubGlobal("crypto", undefined);
    const ids = new Set(Array.from({ length: 50 }, () => hudClientRequestId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id.length).toBeLessThanOrEqual(128);
  });
});

describe("HUD memory rows", () => {
  const row = {
    key: "env:thread:memory",
    memoryItems: [
      item("a", "1", "pending", 3),
      item("a", "2", "saved", 3),
      item("a", "3", "pending", 3),
      item("b", "1", "pending", 7),
      item("c", "1", "declined", 2),
    ],
  };

  it("counts only the items still waiting", () => {
    expect(hudMemoryPending(row)).toBe(3);
    expect(hudMemoryPending({})).toBe(0);
  });

  it("keeps each card apart, so Save all answers only its own card", () => {
    const cards = hudMemoryCards(row);
    expect(cards.map((card) => [card.proposalId, card.revision, card.canSaveAll])).toEqual([
      ["a", 3, true],
      ["b", 7, false],
      ["c", 2, false],
    ]);
    expect(cards[0]?.items.map((entry) => entry.itemId)).toEqual(["1", "2", "3"]);
  });

  it("offers no Save all for two cards of one item each", () => {
    const cards = hudMemoryCards({
      memoryItems: [item("a", "1", "pending"), item("b", "1", "pending")],
    });
    expect(cards.map((card) => card.canSaveAll)).toEqual([false, false]);
  });

  it("holds Save all back while a change in the card cannot be shown", () => {
    const [card] = hudMemoryCards({
      memoryItems: [
        item("a", "1", "pending"),
        item("a", "2", "pending", 1, { unseenChange: true }),
      ],
    });
    expect(card?.canSaveAll).toBe(false);
  });

  it("keeps items of different cards apart when expanding their text", () => {
    expect(hudMemoryItemId(row, item("a", "1", "pending"))).not.toBe(
      hudMemoryItemId(row, item("b", "1", "pending")),
    );
  });
});

describe("right ear", () => {
  const group = (rows: VibeBossHudRow[]) =>
    ({ kind: "attention", label: "", rows }) as VibeBossHudSnapshot["groups"][number];
  const approval = {
    key: "env:t",
    environmentId: "env",
    threadId: "t",
    title: "t",
    agent: "Codex",
  };

  it("keeps a lone approval's full status instead of counting it", () => {
    expect(hudEarCounts({ groups: [group([approval])], todos: [] })).toBe(false);
  });

  it("counts once memory waits or reminders sit beside it", () => {
    const memory = { ...approval, key: "env:m", memoryItems: [item("a", "1", "pending")] };
    expect(hudEarCounts({ groups: [group([approval, memory])], todos: [] })).toBe(true);
    const todo = {
      todoId: "x",
      environmentId: "env",
      title: "x",
      reason: "",
      snooze: "later" as const,
      snoozeLabel: "",
    };
    expect(hudEarCounts({ groups: [group([approval])], todos: [todo] })).toBe(true);
  });
});
