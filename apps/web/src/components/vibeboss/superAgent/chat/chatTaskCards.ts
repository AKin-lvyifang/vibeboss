import type { RecordAction } from "@t3tools/client-runtime/vibeboss-super-agent-chat";
import type { TaskCardEntry } from "@t3tools/client-runtime/vibeboss-task-cards";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { SuperAgentCitation } from "@t3tools/contracts/vibebossSuperAgent";
import type { TaskCard, TaskCardRecord, TaskCardRole } from "@t3tools/contracts/vibebossTaskCards";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { createContext, use } from "react";
import { createStore, type StoreApi, useStore } from "zustand";

import type { TaskCardHost } from "~/components/vibeboss/taskCards/taskCardHost";

export interface ThreadTask {
  readonly entry: TaskCardEntry;
  readonly detail: TaskCard | null;
  /** Who works in this thread. Null in the lead's own. */
  readonly role: TaskCardRole | null;
  readonly member: boolean;
}

/** What the task card rows of one conversation draw from and act through. */
export interface ChatTaskCards {
  readonly threadRef: ScopedThreadRef;
  readonly superAgent: boolean;
  /** False until the first list of cards is in. */
  readonly ready: boolean;
  /** The task this thread works on, as its lead or as a member. */
  readonly task: ThreadTask | null;
  readonly entries: ReadonlyArray<TaskCardEntry>;
  /** The last row that shows each card, by card key. */
  readonly places: Readonly<Record<string, string>>;
  /** The full card. A card its computer no longer sends on its own is read once, by id alone. */
  readonly detailAtom: (card: {
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly revision: number;
  }) => Atom.Atom<AsyncResult.AsyncResult<TaskCard, unknown>>;
  readonly citationAtom: (
    id: string,
  ) => Atom.Atom<AsyncResult.AsyncResult<SuperAgentCitation, unknown>>;
  /** These resolve to false when it did not work, and then say so themselves. */
  readonly act: (record: TaskCardRecord, action: RecordAction) => Promise<boolean>;
  readonly chooseCard: (create: boolean) => Promise<boolean>;
  readonly remember: (changeId: string, keep: boolean) => Promise<boolean>;
  readonly mayAct: boolean;
  /** A computer as a row names it. It may be gone by now. */
  readonly machineKind: (label: string) => EnvironmentMachineKind;
  readonly openProfile: () => void;
  readonly openHostSettings: () => void;
  readonly openIdeas: (entry: TaskCardEntry) => void;
}

/** The cards and the clicks on them, once the conversation has something to do with tasks. */
export interface LiveChatTaskCards {
  readonly host: TaskCardHost;
  readonly chat: ChatTaskCards;
}
export type ChatTaskCardStore = StoreApi<LiveChatTaskCards | null>;

// A store, so a conversation that gets its first card does not mount again around it.
const NOTHING: ChatTaskCardStore = createStore(() => null);
const StoreContext = createContext(NOTHING);
export const ChatTaskCardStoreProvider = StoreContext.Provider;

/** Null in a conversation that has nothing to do with tasks. */
export const useLiveChatTaskCards = () => useStore(use(StoreContext));

/** The task of the conversation this is drawn in. Null in one without a task. */
export const useThreadTask = (): ThreadTask | null =>
  useStore(use(StoreContext), (live) => live?.chat.task ?? null);

const Context = createContext<ChatTaskCards | null>(null);
export const ChatTaskCardsProvider = Context.Provider;

/** For what is drawn inside `WithChatTaskCards`. */
export function useChatTaskCards(): ChatTaskCards {
  const chat = use(Context);
  if (chat === null) throw new Error("Rows about task cards belong inside WithChatTaskCards");
  return chat;
}
