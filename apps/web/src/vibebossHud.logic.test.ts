import { type MemoryProposal, memoryProposalExamples } from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHudSnapshot,
  hudDoneKey,
  hudUsageKey,
  hudMemoryItemKey,
  hudMemoryMark,
  hudMemoryRefresh,
  type HudSnapshotInput,
  type HudThread,
} from "./vibebossHud.logic";

function thread(id: string, overrides: Partial<HudThread> = {}): HudThread {
  return {
    thread: {
      environmentId: "env",
      id,
      title: id,
      providerInstanceId: "claudeAgent",
      lineage: null,
      delegatedFrom: null,
      runtime: { providerName: "Claude", status: "idle", lastError: null },
      latestRun: { completedAt: "2026-11-28T08:00:00.000Z" },
    } as unknown as HudThread["thread"],
    status: "ready",
    unseenCompletion: false,
    shownUnderParent: false,
    ownsPendingRequest: false,
    requests: null,
    steps: null,
    ...overrides,
  };
}

function snapshot(threads: HudThread[], overrides: Partial<HudSnapshotInput> = {}) {
  return buildHudSnapshot({
    threads,
    watchedThreadKey: null,
    dismissedDoneKeys: new Set(),
    usage: [],
    appearance: { enabled: true, doNotDisturb: false, avatar: null, avatarShape: "square" },
    resolve: mSource,
    ...overrides,
  });
}

const rows = (result: ReturnType<typeof snapshot>, kind: string) =>
  result.groups.find((group) => group.kind === kind)?.rows ?? [];

describe("buildHudSnapshot", () => {
  it("puts a waiting thread ahead of failures and work in the closed bar", () => {
    const result = snapshot([
      thread("asks", { status: "approval", ownsPendingRequest: true }),
      thread("broken", { status: "failed" }),
      thread("busy", { status: "working" }),
    ]);
    expect(result.collapsed).toEqual({
      tone: "attention",
      text: "Claude needs approval",
    });
  });

  it("offers approve only while the provider can still take the answer", () => {
    const approval = (responseCapability: string) =>
      thread("asks", {
        status: "approval",
        ownsPendingRequest: true,
        requests: {
          approvals: [
            {
              requestId: "r1",
              requestKind: "command",
              detail: "pnpm db:migrate",
              responseCapability,
            },
          ],
          userInputs: [],
        } as unknown as HudThread["requests"],
      });
    expect(rows(snapshot([approval("live")]), "attention")[0]).toMatchObject({
      code: "pnpm db:migrate",
      approvalRequestId: "r1",
    });
    expect(rows(snapshot([approval("not_resumable")]), "attention")[0]).not.toHaveProperty(
      "approvalRequestId",
    );
  });

  it("leaves a question with many choices to be answered in the thread", () => {
    const question = (count: number) =>
      thread("asks", {
        status: "input",
        ownsPendingRequest: true,
        requests: {
          approvals: [],
          userInputs: [
            {
              requestId: "r1",
              responseCapability: "live",
              questions: [
                {
                  id: "q1",
                  question: "Discount yearly plans?",
                  multiSelect: false,
                  options: Array.from({ length: count }, (_, index) => ({
                    label: `Option ${index}`,
                  })),
                },
              ],
            },
          ],
        } as unknown as HudThread["requests"],
      });
    expect(rows(snapshot([question(2)]), "attention")[0]?.question?.options).toHaveLength(2);
    expect(rows(snapshot([question(5)]), "attention")[0]).not.toHaveProperty("question");
  });

  it("does not remind about the thread the user is looking at", () => {
    const result = snapshot(
      [
        thread("asks", { status: "approval", ownsPendingRequest: true }),
        thread("busy", { status: "working" }),
      ],
      { watchedThreadKey: "env:asks" },
    );
    expect(rows(result, "attention")).toEqual([]);
    expect(result.collapsed?.tone).toBe("working");
  });

  it("shows a child's request once, on the child", () => {
    const parent = thread("parent", { status: "approval" });
    const child = thread("child", {
      status: "approval",
      ownsPendingRequest: true,
      shownUnderParent: true,
      thread: {
        ...thread("child").thread,
        lineage: { parentThreadId: "parent" },
      } as unknown as HudThread["thread"],
    });
    expect(rows(snapshot([parent, child]), "attention").map((row) => row.threadId)).toEqual([
      "child",
    ]);
  });

  it("lists running children under their working parent", () => {
    const child = thread("child", {
      status: "working",
      shownUnderParent: true,
      thread: {
        ...thread("child").thread,
        lineage: { parentThreadId: "parent" },
      } as unknown as HudThread["thread"],
    });
    const result = snapshot([
      thread("parent", { status: "working", steps: { done: 3, total: 5, current: "Run tests" } }),
      child,
    ]);
    expect(rows(result, "working")).toEqual([
      expect.objectContaining({
        threadId: "parent",
        detail: "Run tests",
        progress: { done: 3, total: 5 },
        children: [{ title: "child", detail: "Claude" }],
      }),
    ]);
  });

  it("drops finished threads the user cleared, until they finish again", () => {
    const finished = thread("done", { unseenCompletion: true });
    expect(rows(snapshot([finished]), "done")).toHaveLength(1);
    expect(
      rows(snapshot([finished], { dismissedDoneKeys: new Set([hudDoneKey(finished)]) }), "done"),
    ).toEqual([]);
  });

  it("warns when an account is nearly out and nothing else needs the user", () => {
    const result = snapshot([], {
      usage: [
        {
          key: "claude",
          driver: "claudeAgent",
          name: "Claude",
          plan: "Max",
          windows: [{ label: "5 hours", remainingPercent: 8, resets: "resets in 2h" }],
        },
      ],
    });
    expect(result.collapsed).toEqual({
      tone: "warning",
      text: "Claude has 8% left",
    });
    expect(result.usage[0]?.windows[0]?.remaining).toBe("8% left");
  });

  it("folds a quota warning already shown off the closed bar but keeps it in the panel", () => {
    const account = {
      key: "claude",
      driver: "claudeAgent",
      name: "Claude",
      plan: "Max",
      windows: [{ label: "5 hours", remainingPercent: 8, resets: "resets in 2h" }],
    };
    const quiet = snapshot([], {
      usage: [account],
      quietUsageKeys: new Set([hudUsageKey(account, 8)]),
    });
    expect(quiet.collapsed).toBeNull();
    expect(quiet.usage[0]?.windows[0]?.remaining).toBe("8% left");
    const lower = { ...account, windows: [{ ...account.windows[0]!, remainingPercent: 5 }] };
    expect(
      snapshot([], { usage: [lower], quietUsageKeys: new Set([hudUsageKey(account, 8)]) }).collapsed
        ?.text,
    ).toBe("Claude has 5% left");
  });

  it("says nothing when every thread is idle", () => {
    expect(snapshot([thread("quiet")]).collapsed).toBeNull();
  });

  it("lists the do-now to-dos with their reasons and snooze button", () => {
    const result = snapshot([], {
      now: new Date("2026-12-07T10:15:00"),
      todos: {
        environmentId: "env",
        items: [
          {
            todoId: "a",
            title: "回复酒店行程",
            project: "商服",
            reasons: [
              { kind: "overdue", days: 3 },
              { kind: "awaitingReply", who: "施雨纯", count: 1, since: "" },
            ],
            snooze: "tomorrow",
          },
        ],
      },
      todoNotice: { environmentId: "env", todoId: "a", at: "2026-12-07T10:15:00.000Z" },
    });
    expect(result.todos).toEqual([
      {
        todoId: "a",
        environmentId: "env",
        title: "回复酒店行程",
        reason: "Overdue by 3 days, 施雨纯 is waiting",
        snooze: "tomorrow",
        snoozeLabel: "Remind me tomorrow",
      },
    ]);
    expect(result.todoNotice?.todoId).toBe("a");
    expect(result.labels.noTodos).toBe("No reminders");
  });

  it("sends no to-dos when there is no list", () => {
    expect(snapshot([]).todos).toEqual([]);
  });
});

describe("memory cards in the HUD", () => {
  const card = memoryProposalExamples.standards;
  const approval = thread("merge", {
    status: "approval",
    ownsPendingRequest: true,
    requests: {
      approvals: [
        {
          requestId: "r1",
          requestKind: "command",
          detail: "git merge",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    } as unknown as HudThread["requests"],
  });
  const asking = thread("example-main", { pendingMemory: 3 });
  const answer = (proposal: MemoryProposal, count: number): MemoryProposal => ({
    ...proposal,
    revision: proposal.revision + count,
    items: proposal.items.map((item, index) =>
      index < count ? { ...item, state: "saved", allowedActions: ["undo"] } : item,
    ),
  });
  const withCards = (proposal: MemoryProposal, overrides: Partial<HudSnapshotInput> = {}) =>
    snapshot([approval, asking], {
      memoryCards: new Map([["env:example-main", [proposal]]]),
      memoryScope: (destination) => (destination.scope === "global" ? "All projects" : "VibeBoss"),
      ...overrides,
    });

  it("lists memory after approvals and counts one approval and three items as 4", () => {
    const result = withCards(card);
    const attention = rows(result, "attention");
    expect(attention.map((row) => row.key)).toEqual(["env:merge", "env:example-main:memory"]);
    expect(attention[1]).toMatchObject({ detail: "3 to confirm", title: "example-main" });
    expect(attention[1]?.memoryItems).toHaveLength(3);
    expect(attention[1]?.memoryItems?.[0]).toMatchObject({
      proposalId: "standards",
      proposalRevision: 1,
      itemId: "undo",
      itemRevision: 1,
      destination: "项目评审要点",
      scope: "VibeBoss",
      state: "pending",
    });
    expect(result.attentionCount).toBe(4);
  });

  it("counts down 4, 3, 2, 1 as items are answered and keeps the answered ones to undo", () => {
    expect([0, 1, 2, 3].map((count) => withCards(answer(card, count)).attentionCount)).toEqual([
      4, 3, 2, 1,
    ]);
    const handled = rows(withCards(answer(card, 3)), "attention")[1];
    expect(handled?.detail).toBe("Handled");
    expect(handled?.memoryItems?.map((item) => item.state)).toEqual(["saved", "saved", "saved"]);
  });

  it("counts from the thread list before its cards are read", () => {
    const result = snapshot([asking], { memoryCards: new Map() });
    expect(result.attentionCount).toBe(3);
    expect(rows(result, "attention")[0]).toMatchObject({ detail: "3 to confirm", memoryItems: [] });
    expect(result.collapsed).toEqual({ tone: "attention", text: "Claude has memory to confirm" });
  });

  it("leaves out the thread the user is looking at", () => {
    const result = withCards(card, { watchedThreadKey: "env:example-main" });
    expect(rows(result, "attention").map((row) => row.key)).toEqual(["env:merge"]);
    expect(result.attentionCount).toBe(1);
  });

  it("ignores automatic writes, which ask nothing", () => {
    const result = snapshot([thread("example-main")], {
      memoryCards: new Map([["env:example-main", [memoryProposalExamples.pitfall]]]),
    });
    expect(rows(result, "attention")).toEqual([]);
    expect(result.attentionCount).toBe(0);
  });

  it("never offers undo for a draft replaced by a newer one", () => {
    const retired: MemoryProposal = {
      ...card,
      items: card.items.map((item) => ({ ...item, state: "declined", allowedActions: [] })),
    };
    const result = withCards(card, {
      memoryCards: new Map([["env:example-main", [retired, card]]]),
    });
    expect(rows(result, "attention")[1]?.memoryItems).toHaveLength(card.items.length);
  });

  it("marks the changed words of a rule change and words its button", () => {
    const rule = memoryProposalExamples.rules;
    const item = rule.items[0]!;
    const result = snapshot([thread("example-main", { pendingMemory: 1 })], {
      memoryCards: new Map([["env:example-main", [rule]]]),
      memoryChanges: new Map([
        [
          hudMemoryItemKey("env", rule, item.itemId, item.revision),
          { before: "交 @backend 跑", after: "交 @QA 跑" },
        ],
      ]),
    });
    expect(rows(result, "attention")[0]?.memoryItems?.[0]).toMatchObject({
      acceptLabel: "Change rule",
      diff: {
        before: [
          { text: "交 @", changed: false },
          { text: "backend", changed: true },
          { text: " 跑", changed: false },
        ],
        after: [
          { text: "交 @", changed: false },
          { text: "QA", changed: true },
          { text: " 跑", changed: false },
        ],
      },
    });
  });
});

describe("hudMemoryRefresh", () => {
  it("refreshes a replacement even though one item is still pending", () => {
    const input = {
      pending: 1,
      cached: true,
      watched: false,
      readAt: hudMemoryMark(1, "original"),
    };
    expect(hudMemoryRefresh({ ...input, proposalId: "original" })).toBe("none");
    expect(hudMemoryRefresh({ ...input, proposalId: "replacement" })).toBe("read");
  });
  it("reads the cards again whenever the thread list's count changes, down to 0", () => {
    expect(hudMemoryRefresh({ pending: 1, cached: false, watched: false, readAt: undefined })).toBe(
      "read",
    );
    expect(hudMemoryRefresh({ pending: 1, cached: true, watched: false, readAt: "1" })).toBe(
      "none",
    );
    // Another client answered: the count fell to 0 and the cached card must be replaced.
    expect(hudMemoryRefresh({ pending: 0, cached: true, watched: false, readAt: "1" })).toBe(
      "read",
    );
    expect(hudMemoryRefresh({ pending: 0, cached: true, watched: false, readAt: "0" })).toBe(
      "none",
    );
  });

  it("lets a thread's answered cards go once the user opens it", () => {
    expect(hudMemoryRefresh({ pending: 0, cached: true, watched: true, readAt: "0" })).toBe("drop");
    expect(hudMemoryRefresh({ pending: 0, cached: false, watched: true, readAt: undefined })).toBe(
      "none",
    );
    expect(hudMemoryRefresh({ pending: 0, cached: false, watched: false, readAt: undefined })).toBe(
      "none",
    );
  });
});

describe("memory item details in the HUD", () => {
  it("names each destination's kind and holds a rule change until it can be shown", () => {
    const card: MemoryProposal = {
      ...memoryProposalExamples.standards,
      items: [...memoryProposalExamples.standards.items, memoryProposalExamples.rules.items[0]!],
    };
    const items = rows(
      snapshot([thread("example-main", { pendingMemory: 4 })], {
        memoryCards: new Map([["env:example-main", [card]]]),
      }),
      "attention",
    )[0]?.memoryItems;
    expect(items?.map((item) => item.destinationKind)).toEqual([
      "file",
      "file",
      "skill",
      "lead_rules",
    ]);
    expect(items?.map((item) => item.unseenChange ?? false)).toEqual([false, false, false, true]);
  });
});
