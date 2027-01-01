import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VibeBossHudRow, VibeBossHudSnapshot } from "@t3tools/contracts/vibebossHud";
import type { MemoryProposal } from "@t3tools/contracts/vibebossMemoryProposal";
import type { VibeBossTodayAttentionTodo } from "@t3tools/contracts/vibebossToday";
import { msg } from "gt-react";

import {
  destinationIcon,
  diffInline,
  isRuleItem,
  showsChange,
} from "./components/vibeboss/memoryProposal.logic";

import { reasonsLine, snoozeLabel } from "./components/vibeboss/todayAttention";

import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { MessageResolver } from "./i18n/messages";

const MAX_TEXT = 160;
const MAX_DONE_ROWS = 5;
const MAX_USAGE_WINDOWS = 4;
const LOW_USAGE_PERCENT = 10;
/** More choices than this do not fit beside a row, so the user answers in the thread. */
const MAX_INLINE_OPTIONS = 3;

const clip = (text: string) =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}…` : text;

export interface HudThread {
  readonly thread: Pick<
    EnvironmentThreadShell,
    | "environmentId"
    | "id"
    | "title"
    | "lineage"
    | "delegatedFrom"
    | "runtime"
    | "latestRun"
    | "pendingMemoryProposalId"
  > & { readonly providerInstanceId: string };
  readonly status: ThreadListStatus;
  readonly unseenCompletion: boolean;
  /** Subagents and delegated tasks have no sidebar row; they show under their parent. */
  readonly shownUnderParent: boolean;
  readonly ownsPendingRequest: boolean;
  readonly requests: PendingThreadRequests | null;
  /** Memory items still waiting for the user, as the thread list counts them. */
  readonly pendingMemory?: number;
  readonly steps: {
    readonly done: number;
    readonly total: number;
    readonly current: string | null;
  } | null;
}

export interface HudUsageAccount {
  readonly key: string;
  readonly driver: string;
  readonly name: string;
  readonly plan: string;
  readonly windows: ReadonlyArray<{
    readonly label: string;
    readonly remainingPercent: number;
    readonly resets: string;
  }>;
}

export interface HudSnapshotInput {
  readonly threads: ReadonlyArray<HudThread>;
  /** The thread the user is looking at right now; it needs no reminder. */
  readonly watchedThreadKey: string | null;
  readonly dismissedDoneKeys: ReadonlySet<string>;
  readonly usage: ReadonlyArray<HudUsageAccount>;
  /** Low-quota warnings already shown for a moment; they stay in the panel, off the closed bar. */
  readonly quietUsageKeys?: ReadonlySet<string>;
  /** The "do now" list, the same one Today pins and notifications draw from. */
  readonly todos?: {
    readonly environmentId: string;
    readonly items: ReadonlyArray<VibeBossTodayAttentionTodo>;
  } | null;
  /** The reminder this window just claimed; the HUD peeks at it once. */
  readonly todoNotice?: {
    readonly environmentId: string;
    readonly todoId: string;
    readonly at: string;
  } | null;
  /**
   * Memory cards read for a thread, by `hudThreadKey`. A thread keeps its cards after the last
   * item is answered so the HUD can still undo them, until the user opens the thread.
   */
  readonly memoryCards?: ReadonlyMap<string, ReadonlyArray<MemoryProposal>>;
  /** Before and after of pending changes to existing words, by `hudMemoryItemKey`. */
  readonly memoryChanges?: ReadonlyMap<string, { readonly before: string; readonly after: string }>;
  /** Scope words for a destination, already translated. */
  readonly memoryScope?: (
    destination: MemoryProposal["items"][number]["destination"],
    environmentId: EnvironmentId,
  ) => string;
  readonly now?: Date;
  readonly appearance: {
    readonly enabled: boolean;
    readonly doNotDisturb: boolean;
    readonly avatar: string | null;
    readonly avatarShape: "square" | "circle";
  };
  readonly resolve: MessageResolver;
}

export const hudThreadKey = (thread: { environmentId: string; id: string }) =>
  `${thread.environmentId}:${thread.id}`;

export const hudMemoryItemKey = (
  environmentId: string,
  proposal: Pick<MemoryProposal, "threadId" | "proposalId">,
  itemId: string,
  revision: number,
) => `${environmentId}:${proposal.threadId}:${proposal.proposalId}:${itemId}:${revision}`;

// Replacing a draft changes the latest pending card without changing the count.
export const hudMemoryMark = (pending: number, proposalId?: string) =>
  proposalId ? `${pending}:${proposalId}` : String(pending);

export function hudMemoryRefresh(input: {
  readonly pending: number;
  readonly proposalId?: string | undefined;
  readonly cached: boolean;
  readonly watched: boolean;
  readonly readAt: string | undefined;
}): "drop" | "read" | "none" {
  if (input.watched && input.pending === 0) return input.cached ? "drop" : "none";
  if (input.pending === 0 && !input.cached) return "none";
  return input.readAt === hudMemoryMark(input.pending, input.proposalId) ? "none" : "read";
}

const MAX_MEMORY_TEXT = 600;
const clipMemory = (text: string) =>
  text.length > MAX_MEMORY_TEXT ? `${text.slice(0, MAX_MEMORY_TEXT - 1).trimEnd()}…` : text;

/** A retired draft stays in history but has no action, including undo. */
const askingCards = (cards: ReadonlyArray<MemoryProposal> | undefined) =>
  (cards ?? []).filter(
    (card) => card.origin === "manual" && card.items.some((item) => item.allowedActions.length > 0),
  );

const hudPendingMemory = (cards: ReadonlyArray<MemoryProposal> | undefined) =>
  askingCards(cards).reduce(
    (sum, card) => sum + card.items.filter((item) => item.state === "pending").length,
    0,
  );

/** A finished run is one reminder; a later run of the same thread is a new one. */
export const hudDoneKey = (entry: HudThread) =>
  `${hudThreadKey(entry.thread)}:${entry.thread.latestRun?.completedAt ?? ""}`;

function parentKey(entry: HudThread): string | null {
  const { thread } = entry;
  if (thread.delegatedFrom) {
    return `${thread.delegatedFrom.environmentId}:${thread.delegatedFrom.threadId}`;
  }
  const parentThreadId = thread.lineage?.parentThreadId;
  return parentThreadId ? `${thread.environmentId}:${parentThreadId}` : null;
}

const agentName = (entry: HudThread) =>
  entry.thread.runtime?.providerName ?? entry.thread.providerInstanceId;

const isWorking = (entry: HudThread) =>
  entry.status === "working" ||
  entry.status === "preparing" ||
  (entry.status === "waiting" && entry.thread.runtime?.status === "running");

function baseRow(entry: HudThread): VibeBossHudRow {
  return {
    key: hudThreadKey(entry.thread),
    environmentId: entry.thread.environmentId,
    threadId: entry.thread.id,
    title: clip(entry.thread.title),
    agent: clip(agentName(entry)),
  };
}

function attentionRow(entry: HudThread): VibeBossHudRow {
  const row = baseRow(entry);
  const approval = entry.requests?.approvals[0];
  if (approval) {
    return {
      ...row,
      code: clip(approval.detail || approval.requestKind),
      ...(approval.responseCapability === "live" ? { approvalRequestId: approval.requestId } : {}),
    };
  }
  const userInput = entry.requests?.userInputs[0];
  const question = userInput?.questions[0];
  if (!userInput || !question) return row;
  const answerable =
    userInput.responseCapability === "live" &&
    userInput.questions.length === 1 &&
    !question.multiSelect &&
    question.options.length > 0 &&
    question.options.length <= MAX_INLINE_OPTIONS;
  return {
    ...row,
    detail: clip(question.question),
    ...(answerable
      ? {
          question: {
            requestId: userInput.requestId,
            questionId: question.id,
            options: question.options.map((option) => ({
              label: clip(option.label),
              value: option.value ?? option.label,
            })),
          },
        }
      : {}),
  };
}

/** One warning per account and percentage, so a further drop shows again. */
export function hudUsageKey(account: HudUsageAccount, remainingPercent: number): string {
  return `${account.key}:${remainingPercent}`;
}

/** The lowest quota window under the warning line, skipping warnings already shown. */
export function hudLowUsage(
  usage: ReadonlyArray<HudUsageAccount>,
  quiet: ReadonlySet<string> = new Set(),
) {
  return usage
    .flatMap((account) => account.windows.map((window) => ({ account, window })))
    .filter(
      ({ account, window }) =>
        window.remainingPercent <= LOW_USAGE_PERCENT &&
        !quiet.has(hudUsageKey(account, window.remainingPercent)),
    )
    .toSorted((left, right) => left.window.remainingPercent - right.window.remainingPercent)[0];
}

export function buildHudSnapshot(input: HudSnapshotInput): VibeBossHudSnapshot {
  const { resolve, appearance } = input;
  const reminded = (entry: HudThread) => hudThreadKey(entry.thread) !== input.watchedThreadKey;

  const childAsks = new Set(
    input.threads.filter((entry) => entry.ownsPendingRequest).map(parentKey),
  );
  const attention = input.threads.filter(
    (entry) =>
      (entry.status === "approval" || entry.status === "input") &&
      reminded(entry) &&
      // A parent that only relays its child's request would repeat the child's row.
      (entry.ownsPendingRequest || !childAsks.has(hudThreadKey(entry.thread))),
  );
  // Approvals hold an agent up, so they come first; memory waits on the user without blocking.
  const memoryThreads = input.threads.filter((entry) => {
    if (!reminded(entry)) return false;
    const cards = askingCards(input.memoryCards?.get(hudThreadKey(entry.thread)));
    return cards.length > 0 || (entry.pendingMemory ?? 0) > 0;
  });
  const memoryRows = memoryThreads.map((entry) => memoryRow(entry, input));
  const listed = input.threads.filter((entry) => !entry.shownUnderParent);
  const errors = listed.filter(
    (entry) => (entry.status === "failed" || entry.status === "limited") && reminded(entry),
  );
  const working = listed.filter(isWorking);
  const workingKeys = new Set(working.map((entry) => hudThreadKey(entry.thread)));
  const children = input.threads.filter((entry) => entry.shownUnderParent && isWorking(entry));
  const done = listed
    .filter(
      (entry) =>
        entry.status === "ready" &&
        entry.unseenCompletion &&
        reminded(entry) &&
        !input.dismissedDoneKeys.has(hudDoneKey(entry)),
    )
    .toSorted((left, right) =>
      (right.thread.latestRun?.completedAt ?? "").localeCompare(
        left.thread.latestRun?.completedAt ?? "",
      ),
    )
    .slice(0, MAX_DONE_ROWS);

  const workingRows = [
    ...working.map((entry): VibeBossHudRow => {
      const own = hudThreadKey(entry.thread);
      const under = children.filter((child) => parentKey(child) === own);
      return {
        ...baseRow(entry),
        ...(entry.steps?.current ? { detail: clip(entry.steps.current) } : {}),
        ...(entry.steps ? { progress: { done: entry.steps.done, total: entry.steps.total } } : {}),
        ...(under.length > 0
          ? {
              children: under.map((child) => ({
                title: clip(child.thread.title),
                detail: clip(agentName(child)),
              })),
            }
          : {}),
      };
    }),
    // A child whose parent is idle still counts as work in progress.
    ...children
      .filter((child) => !workingKeys.has(parentKey(child) ?? ""))
      .map((child) => baseRow(child)),
  ];

  const lowUsage = hudLowUsage(input.usage, input.quietUsageKeys);

  const workingCount = workingRows.length;
  // The closed bar says one thing: the most urgent. Counts, steps and reset times live in the panel.
  let collapsed: VibeBossHudSnapshot["collapsed"] = null;
  const firstAttention = attention[0];
  const firstError = errors[0];
  const firstMemory = memoryThreads.find((entry) => memoryPending(entry, input) > 0);
  if (firstAttention) {
    const agent = agentName(firstAttention);
    collapsed = {
      tone: "attention",
      text: clip(
        firstAttention.status === "approval"
          ? resolve(msg`${{ agent }} needs approval`)
          : resolve(msg`${{ agent }} has a question`),
      ),
    };
  } else if (firstMemory) {
    collapsed = {
      tone: "attention",
      text: clip(resolve(msg`${{ agent: agentName(firstMemory) }} has memory to confirm`)),
    };
  } else if (firstError) {
    collapsed = {
      tone: "error",
      text: clip(resolve(msg`${{ agent: agentName(firstError) }} went wrong`)),
    };
  } else if (lowUsage) {
    collapsed = {
      tone: "warning",
      text: clip(
        resolve(
          msg`${{ name: lowUsage.account.name }} has ${{ percent: lowUsage.window.remainingPercent }}% left`,
        ),
      ),
    };
  } else if (workingCount > 0) {
    collapsed = { tone: "working", text: resolve(msg`${{ count: workingCount }} at work`) };
  }

  const now = input.now ?? new Date();
  const todos = input.todos
    ? input.todos.items.map((todo) => ({
        todoId: todo.todoId,
        environmentId: input.todos?.environmentId ?? "",
        title: clip(todo.title),
        reason: clip(reasonsLine(todo, now, resolve)),
        snooze: todo.snooze,
        snoozeLabel: snoozeLabel(todo.snooze, resolve),
      }))
    : [];

  // One number for the ear and the Threads tab: each approval or question, plus each memory item.
  const attentionCount =
    attention.length + memoryThreads.reduce((sum, entry) => sum + memoryPending(entry, input), 0);

  return {
    enabled: appearance.enabled,
    attentionCount,
    doNotDisturb: appearance.doNotDisturb,
    avatar: appearance.avatar,
    avatarShape: appearance.avatarShape,
    collapsed,
    todos,
    ...(input.todoNotice ? { todoNotice: input.todoNotice } : {}),
    groups: [
      {
        kind: "attention",
        label: resolve(msg`Waiting for you`),
        rows: [...attention.map(attentionRow), ...memoryRows],
      },
      {
        kind: "error",
        label: resolve(msg`Went wrong`),
        rows: errors.map((entry) => ({
          ...baseRow(entry),
          detail: clip(
            entry.status === "limited"
              ? resolve(msg`Usage limit reached`)
              : (entry.thread.runtime?.lastError ?? ""),
          ),
        })),
      },
      { kind: "working", label: resolve(msg`At work`), rows: workingRows },
      { kind: "done", label: resolve(msg`Finished`), rows: done.map(baseRow) },
    ],
    usage: input.usage.map((account) => ({
      ...account,
      name: clip(account.name),
      plan: clip(account.plan),
      windows: account.windows.slice(0, MAX_USAGE_WINDOWS).map((window) => ({
        ...window,
        remaining: resolve(msg`${{ percent: window.remainingPercent }}% left`),
      })),
    })),
    labels: {
      customize: resolve(msg("Customize")),
      todos: resolve(msg`To-dos`),
      todoDone: resolve(msg({ context: "button, marks a to-do done" })`Done`),
      todoDoneAll: resolve(msg`Complete all`),
      noTodos: resolve(msg`No reminders`),
      todoNow: resolve(msg`Do now`),
      threads: resolve(msg`Threads`),
      usage: resolve(msg`Quota left`),
      approve: resolve(msg`Approve`),
      decline: resolve(msg`Decline`),
      clear: resolve(msg`Clear`),
      idle: resolve(msg`Nothing needs you right now`),
      finished: resolve(msg`Finished`),
      asks: resolve(msg`Asks: `),
      noUsage: resolve(msg`No usage limits reported yet`),
      memorySave: resolve(msg`Save it`),
      memorySkip: resolve(msg({ context: "memory proposal: do not write this item" })`Skip`),
      memorySaveAll: resolve(msg`Save all`),
      memoryUndo: resolve(msg({ context: "take back a memory decision" })`Undo`),
      memorySaved: resolve(msg`Written`),
      memoryNotSaved: resolve(msg({ context: "memory proposal item the user skipped" })`Not saved`),
    },
  };
}

/** Read cards are newer than the thread list's count; before they arrive, the count stands in. */
function memoryPending(entry: HudThread, input: HudSnapshotInput): number {
  const cards = askingCards(input.memoryCards?.get(hudThreadKey(entry.thread)));
  return cards.length > 0 ? hudPendingMemory(cards) : (entry.pendingMemory ?? 0);
}

/** A thread's memory cards in the HUD: each item to answer in place, and those already answered. */
function memoryRow(entry: HudThread, input: HudSnapshotInput): VibeBossHudRow {
  const { resolve } = input;
  const cards = askingCards(input.memoryCards?.get(hudThreadKey(entry.thread)));
  const pending = memoryPending(entry, input);
  return {
    ...baseRow(entry),
    key: `${hudThreadKey(entry.thread)}:memory`,
    detail:
      pending > 0
        ? resolve(msg`${{ count: pending }} to confirm`)
        : resolve(msg({ context: "memory proposal card: every item answered" })`Handled`),
    memoryItems: cards.flatMap((card) =>
      card.items
        .filter((item) => item.state !== "undone")
        .map((item) => {
          const change = input.memoryChanges?.get(
            hudMemoryItemKey(entry.thread.environmentId, card, item.itemId, item.revision),
          );
          const diff = change === undefined ? undefined : diffInline(change.before, change.after);
          return {
            proposalId: card.proposalId,
            proposalRevision: card.revision,
            itemId: item.itemId,
            itemRevision: item.revision,
            text: clipMemory(item.text),
            destination: clip(item.destination.label),
            destinationKind: destinationIcon(item.destination),
            scope: clip(input.memoryScope?.(item.destination, entry.thread.environmentId) ?? ""),
            state: item.state,
            ...(isRuleItem(item) ? { acceptLabel: resolve(msg`Change rule`) } : {}),
            ...(item.state === "pending" && showsChange(item) && diff === undefined
              ? { unseenChange: true }
              : {}),
            ...(diff === undefined || item.state !== "pending"
              ? {}
              : {
                  diff: {
                    before: diff.before.map((part) => ({ ...part, text: clipMemory(part.text) })),
                    after: diff.after.map((part) => ({ ...part, text: clipMemory(part.text) })),
                  },
                }),
          };
        }),
    ),
  };
}
