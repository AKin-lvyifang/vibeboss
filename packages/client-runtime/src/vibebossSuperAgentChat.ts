import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import type {
  TaskCardRecord,
  TaskCardRecordCard,
  TaskCardRole,
  TaskCardSummary,
} from "@t3tools/contracts/vibebossTaskCards";
import * as Schema from "effect/Schema";

import { type TaskCardEntry, taskCardKey, taskCardNeedsUser } from "./vibebossTaskCards.ts";

const isDispatchCommandError = Schema.is(OrchestrationV2DispatchCommandError);

/** The Super Agent is moving to another computer. The same message is taken once that is over. */
export const isHandoverRefusal = (error: unknown): boolean =>
  isDispatchCommandError(error) && error.code === "super_agent_handover";

interface ChatDay {
  readonly id: string;
  /** The midnight it began at. */
  readonly day: number;
}

/** Rows that begin a new day. None while everything is from today. */
export function chatDayStarts(rows: ReadonlyArray<ChatDay>, today: number): ReadonlyArray<ChatDay> {
  const starts: ChatDay[] = [];
  for (const row of rows) {
    if (row.day > (starts.at(-1)?.day ?? -Infinity)) starts.push(row);
  }
  return starts.length === 1 && starts[0]!.day === today ? [] : starts;
}

interface ChatItem {
  readonly type: string;
  readonly createdBy?: string | undefined;
  readonly toolName?: string | null;
}

/** False for what the server tells it, and for the prompt that Codex logs as a tool call. */
export const superAgentShows = (item: ChatItem): boolean =>
  item.type === "user_message"
    ? item.createdBy !== "system"
    : item.type !== "dynamic_tool" || item.toolName !== "userMessage";

export const superAgentChatRows = <Row extends { readonly item: ChatItem }>(
  rows: ReadonlyArray<Row>,
): Row[] => rows.filter(({ item }) => superAgentShows(item));

/** What a message that came through a task card reads as in its thread. */
export type TaskThreadMessage =
  /** The thread starts from this card: draw the card instead of its text. */
  | { readonly kind: "card"; readonly cardId: string }
  | { readonly kind: "said"; readonly text: string }
  /** The Super Agent answered instead of asking the user. */
  | { readonly kind: "answeredForUser"; readonly text: string }
  | { readonly kind: "withdrawn"; readonly text: string };

const CARD_NUMBER = /^#\d+\s+/u;
const REWORK = /^返工：/u;
/** What was clicked, before the pull request and the instructions that follow it. */
const PULL_REQUEST_REQUEST = /^请?([^，]+)，/u;
const WITHDRAWN = /^刚才那句作废：/u;

/** Null for any message that did not come through a task card. The server sets these ids. */
export function taskThreadMessage(
  messageId: string,
  text: string,
  createdBy: string = "user",
): TaskThreadMessage | null {
  const card = /^card:(.+):\d+$/u.exec(messageId);
  if (card !== null) return { kind: "card", cardId: card[1]! };
  // These carry the user's words as they were.
  if (/^(?:forward|choice|move):/u.test(messageId)) return { kind: "said", text };
  if (messageId.startsWith("withdraw:")) {
    return { kind: "withdrawn", text: text.replace(WITHDRAWN, "") };
  }
  const own = text.replace(CARD_NUMBER, "");
  if (messageId.startsWith("rework:")) return { kind: "said", text: own.replace(REWORK, "") };
  if (messageId.startsWith("answer:")) {
    return { kind: createdBy === "agent" ? "answeredForUser" : "said", text: own };
  }
  if (messageId.startsWith("comment:")) return { kind: "said", text: own };
  if (messageId.startsWith("pr:")) {
    return { kind: "said", text: PULL_REQUEST_REQUEST.exec(own)?.[1] ?? own };
  }
  return null;
}

/** The passage a `[words](memory:id)` link of the Super Agent points at. */
export function memoryCitationId(href: string | undefined): string | null {
  const id = /^memory:(.+)$/u.exec(href ?? "")?.[1];
  if (id === undefined) return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return null;
  }
}

const recordCardKey = (card: TaskCardRecordCard) => taskCardKey(card.environmentId, card.id);

export interface TaskCardPlaces {
  /** The last row that shows each card, by card key. Only that row draws the card itself. */
  readonly last: Readonly<Record<string, string>>;
  /** By row, its cards that a later row says were sent out, each with the version that was sent. */
  readonly sent: Readonly<Record<string, Readonly<Record<string, number | null>>>>;
}

export function taskCardPlaces(records: ReadonlyArray<TaskCardRecord>): TaskCardPlaces {
  const last: Record<string, string> = {};
  const sent: Record<string, Record<string, number | null>> = {};
  const sentLater = new Map<string, number | null>();
  for (const { recordId, body } of [...records].reverse()) {
    if (body.kind !== "cards") continue;
    const keys = body.cards.map(recordCardKey);
    for (const key of keys) {
      last[key] ??= recordId;
      const version = sentLater.get(key);
      if (version !== undefined) (sent[recordId] ??= {})[key] = version;
    }
    if (body.sent === undefined) continue;
    for (const key of keys) sentLater.set(key, body.planVersion ?? null);
  }
  return { last, sent };
}

export type CardRecordPart =
  | {
      readonly kind: "card";
      readonly card: TaskCardRecordCard;
      /** Null until its computer sent it, or while that cannot be reached. */
      readonly entry: TaskCardEntry | null;
      /** One of several drafts: only the last one has the button, for all of them. */
      readonly draft: "waits" | "sendsAll" | null;
    }
  | {
      readonly kind: "folded";
      readonly card: TaskCardRecordCard;
      readonly entry: TaskCardEntry | null;
    }
  | {
      readonly kind: "replaced";
      readonly card: TaskCardRecordCard;
      readonly planVersion: number;
    }
  | { readonly kind: "sent"; readonly cards: ReadonlyArray<TaskCardRecordCard> };

/** What a `cards` row shows now, given where its cards were shown and sent out later. */
export function cardRecordParts(
  record: TaskCardRecord,
  places: TaskCardPlaces,
  find: (card: TaskCardRecordCard) => TaskCardEntry | null,
): ReadonlyArray<CardRecordPart> {
  const { body, recordId } = record;
  if (body.kind !== "cards") return [];
  const { planVersion } = body;
  const sentLater = places.sent[recordId] ?? {};
  const rows = body.cards.map((card) => {
    const entry = find(card);
    const key = recordCardKey(card);
    const sentVersion = sentLater[key];
    // A plan can change again after it was sent out, which does not replace what was sent.
    const version = sentVersion ?? entry?.card.planVersion;
    const replacedBy =
      version !== undefined && planVersion !== undefined && version > planVersion ? version : null;
    return {
      card,
      entry,
      isHere: (places.last[key] ?? recordId) === recordId,
      wasSent: sentVersion !== undefined && replacedBy === null,
      replacedBy,
    };
  });
  const sent = rows.filter(({ wasSent }) => wasSent).map(({ card }) => card);
  const rest = rows.filter(({ wasSent }) => !wasSent);
  const drafts = rest.filter(({ isHere, entry }) => isHere && entry?.card.status === "draft");
  return [
    ...(sent.length > 0 ? [{ kind: "sent" as const, cards: sent }] : []),
    ...rest.map(({ card, entry, isHere, replacedBy }): CardRecordPart => {
      if (!isHere) {
        return entry !== null && replacedBy !== null
          ? { kind: "replaced", card, planVersion: replacedBy }
          : { kind: "folded", card, entry };
      }
      const draft =
        drafts.length < 2 || entry?.card.status !== "draft"
          ? null
          : drafts.at(-1)?.card === card
            ? "sendsAll"
            : "waits";
      return { kind: "card", card, entry, draft };
    }),
  ];
}

/** Where a forwarded sentence could have been meant for: tasks under way, never the one it is in. */
export const forwardTargets = (
  entries: ReadonlyArray<TaskCardEntry>,
  current: TaskCardRecordCard,
): ReadonlyArray<TaskCardEntry> =>
  entries
    .filter(
      ({ key, card }) =>
        key !== recordCardKey(current) && (card.status === "running" || taskCardNeedsUser(card)),
    )
    .slice(0, 4);

export type RecordAction =
  | {
      readonly kind: "choose";
      readonly card: Pick<TaskCardRecordCard, "environmentId" | "id"> | null;
    }
  | {
      readonly kind: "move";
      readonly card: Pick<TaskCardRecordCard, "environmentId" | "id">;
    }
  | {
      readonly kind: "sent";
      readonly cards: ReadonlyArray<Pick<TaskCardRecordCard, "environmentId" | "id">>;
    }
  | { readonly kind: "withdraw" | "resend" };

const cardRef = ({ environmentId, id }: Pick<TaskCardRecordCard, "environmentId" | "id">) => ({
  environmentId,
  id,
});

/** The request for a click on a row that is not about a card itself. */
export function recordActionInput(
  { threadId, recordId }: Pick<TaskCardRecord, "threadId" | "recordId">,
  action: RecordAction,
  clientRequestId: string,
) {
  return {
    threadId,
    recordId,
    clientRequestId,
    action:
      action.kind === "choose"
        ? { kind: action.kind, card: action.card === null ? null : cardRef(action.card) }
        : action.kind === "move"
          ? { kind: action.kind, card: cardRef(action.card) }
          : action.kind === "sent"
            ? { kind: action.kind, cards: action.cards.map(cardRef) }
            : { kind: action.kind },
  };
}

/** The thread that sent this one out, when it is a member's. */
export interface TaskThreadParent extends ScopedThreadRef {
  /** Number of the card on the parent's computer, when the server named it. */
  readonly taskCard?: number | null | undefined;
}

/**
 * The tasks a thread belongs to: the one that asks first, then the one under way. A lead's thread
 * is named on its cards, a member's belongs to the cards of the thread that sent it.
 */
export function taskThreadCards(
  entries: ReadonlyArray<TaskCardEntry>,
  thread: ScopedThreadRef,
  parent: TaskThreadParent | null,
): ReadonlyArray<TaskCardEntry> {
  const rank = ({ card }: TaskCardEntry) =>
    taskCardNeedsUser(card) ? 0 : card.status === "running" ? 1 : 2;
  const at = parent ?? thread;
  const number = parent?.taskCard ?? null;
  return entries
    .filter(
      ({ environmentId, card }) =>
        environmentId === at.environmentId &&
        (number === null ? card.leadThreadId === at.threadId : card.number === number),
    )
    .sort((a, b) => rank(a) - rank(b) || b.card.updatedAt.localeCompare(a.card.updatedAt));
}

export type TaskThreadEnd =
  | { readonly kind: "asks" | "running" | "finished" }
  | { readonly kind: "memberRunning"; readonly done: number; readonly total: number }
  | { readonly kind: "memberDone" | "memberStopped" | "memberReplaced" | "memberWaits" }
  | null;

/** The task goes on without them, so what they were doing was dropped. */
export const stoppedForNewApproach = ({ status }: Pick<TaskCardSummary, "status">) =>
  status !== "waiting" && status !== "dropped";

/** What stands below the last message. Waiting has nothing: the last words of the lead say it. */
export function taskThreadEnd(input: {
  readonly card: TaskCardSummary;
  readonly role: TaskCardRole | null;
  readonly member: boolean;
  /** This thread is at work itself, which the timeline already shows. */
  readonly working: boolean;
  /** An agent of this thread asks for approval, with its own buttons. */
  readonly awaitsApproval: boolean;
}): TaskThreadEnd {
  const { card, role, member, working, awaitsApproval } = input;
  if (!member) {
    if (taskCardNeedsUser(card)) return awaitsApproval ? null : { kind: "asks" };
    if (card.status === "done") return { kind: "finished" };
    return card.status === "running" && !working ? { kind: "running" } : null;
  }
  if (role === null) return null;
  if (awaitsApproval) return { kind: "memberWaits" };
  switch (role.state) {
    case "running": {
      const { planDone, planTotal } = role;
      if (planDone !== undefined && planTotal !== undefined && planTotal > 0) {
        return { kind: "memberRunning", done: planDone, total: planTotal };
      }
      return working ? null : { kind: "running" };
    }
    case "done":
      return { kind: "memberDone" };
    case "stopped":
      return { kind: stoppedForNewApproach(card) ? "memberReplaced" : "memberStopped" };
    case "failed":
      return null;
  }
}
