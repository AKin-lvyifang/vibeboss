import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  recordActionInput,
  taskCardPlaces,
  taskThreadCards,
  type TaskThreadParent,
} from "@t3tools/client-runtime/vibeboss-super-agent-chat";
import { mergeTaskCards, type TaskCardEntry } from "@t3tools/client-runtime/vibeboss-task-cards";
import { taskCardErrorText } from "@t3tools/client-runtime/vibeboss-task-card-text";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { TaskCardRecord } from "@t3tools/contracts/vibebossTaskCards";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { createStore } from "zustand";

import { toastManager } from "~/components/ui/toast";
import { TaskCardNoticeBar, TaskCardScope } from "~/components/vibeboss/taskCards/TaskCards";
import {
  TaskCardHostProvider,
  useTaskCardHost,
} from "~/components/vibeboss/taskCards/taskCardHost";
import { useTaskCardStore } from "~/components/vibeboss/taskCards/taskCardStore";
import {
  useLiveTaskCards,
  useTaskCardDetails,
} from "~/components/vibeboss/taskCards/useLiveTaskCards";
import { randomUUID } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadVisibleTurnItemsValue } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import { vibeBossEnvironment } from "~/state/vibeboss";

import { useSuperAgentFailure } from "../superAgentState";
import {
  type ChatTaskCards,
  ChatTaskCardsProvider,
  type ChatTaskCardStore,
  ChatTaskCardStoreProvider,
  useLiveChatTaskCards,
} from "./chatTaskCards";
import { superAgentChatState } from "./superAgentChatState";

const QUIET = { reportFailure: false } as const;

function useChatCommands(threadRef: ScopedThreadRef) {
  const m = useMessages();
  const superAgentFailure = useSuperAgentFailure();
  const { environmentId, threadId } = threadRef;
  const act = useAtomCommand(superAgentChatState.actOnRecord, QUIET);
  const choose = useAtomCommand(superAgentChatState.threadChoice, QUIET);
  const profile = useAtomCommand(superAgentChatState.profile, QUIET);
  const undo = useAtomCommand(superAgentChatState.undoPassage, QUIET);
  const worked = (result: Awaited<ReturnType<typeof act> | ReturnType<typeof choose>>) => {
    if (result._tag === "Success") return true;
    toastManager.add({
      type: "error",
      title: taskCardErrorText(squashAtomCommandFailure(result), m),
    });
    return false;
  };
  const remember = async (changeId: string, keep: boolean) => {
    const now = await profile({ environmentId, input: {} });
    const result =
      now._tag === "Success"
        ? await undo({
            environmentId,
            input: { changeId, expectedRevision: now.value.revision, restore: keep },
          })
        : now;
    const title = superAgentFailure(result);
    if (title !== undefined) toastManager.add({ type: "error", title });
    return result._tag === "Success";
  };
  return {
    act: async (record: TaskCardRecord, action: Parameters<ChatTaskCards["act"]>[1]) =>
      worked(await act({ environmentId, input: recordActionInput(record, action, randomUUID()) })),
    chooseCard: async (create: boolean) =>
      worked(await choose({ environmentId, input: { threadId, create } })),
    remember,
  };
}

interface TurnItemRow {
  readonly item: { readonly type: string };
}
const isTaskCardRow = (
  row: TurnItemRow,
): row is { readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "task_card" }> } =>
  row.item.type === "task_card";

const selectRecords = (rows: ReadonlyArray<TurnItemRow>): ReadonlyArray<TaskCardRecord> =>
  rows.filter(isTaskCardRow).map(({ item }) => item.record);

/** Cards of the thread `[environment, thread]` that a parent may have sent out. */
const threadCardsAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const [thread, parent] = JSON.parse(key) as [ScopedThreadRef, TaskThreadParent | null];
    const { environmentId } = parent ?? thread;
    const feed = AsyncResult.getOrElse(
      get(vibeBossEnvironment.taskCards.feed({ environmentId, input: null })),
      () => null,
    );
    return taskThreadCards(mergeTaskCards([{ environmentId, online: true, feed }]), thread, parent)
      .length;
  }).pipe(Atom.withLabel("web-thread-task-cards")),
);
const NO_CARDS = Atom.make(0);

interface LiveProps {
  readonly threadRef: ScopedThreadRef;
  /** The thread that sent this one out. */
  readonly parent: TaskThreadParent | null;
  readonly superAgent: boolean;
  /** The Super Workstation beside it draws the details and the notices itself. */
  readonly workstationOpen: boolean;
}

function Publish(props: { readonly store: ChatTaskCardStore; readonly chat: ChatTaskCards }) {
  const { store, chat } = props;
  const host = useTaskCardHost();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the live cards to rows far down the timeline without mounting the conversation again
  useLayoutEffect(() => {
    store.setState({ host, chat }, true);
  }, [store, host, chat]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a thread without tasks must not keep the cards of the one before it
  useLayoutEffect(() => () => store.setState(null, true), [store]);
  return null;
}

function LiveCards(
  props: LiveProps & {
    readonly records: ReadonlyArray<TaskCardRecord>;
    readonly store: ChatTaskCardStore;
  },
) {
  const { threadRef, parent, superAgent, workstationOpen } = props;
  const { environmentId } = threadRef;
  const navigate = useNavigate();
  const source = useLiveTaskCards(threadRef);
  const commands = useChatCommands(threadRef);
  const mayAct = useAtomValue(superAgentChatState.actOnRecord.permissionAtom(environmentId));
  // One string, so a streamed reply does not draw the cards again.
  const placesKey = JSON.stringify(taskCardPlaces(props.records));
  const own = superAgent ? [] : taskThreadCards(source.entries, threadRef, parent);
  const details = useTaskCardDetails(own);
  const roleIn = ({ key }: TaskCardEntry) =>
    details.get(key)?.roles.find((role) => role.threadId === threadRef.threadId) ?? null;
  const entry = (parent === null ? undefined : own.find(roleIn)) ?? own[0];
  const chat: ChatTaskCards = {
    threadRef,
    superAgent,
    ready: source.status !== "loading",
    task:
      entry === undefined
        ? null
        : {
            entry,
            detail: details.get(entry.key) ?? null,
            role: parent === null ? null : roleIn(entry),
            member: parent !== null,
          },
    entries: source.entries,
    places: JSON.parse(placesKey) as ChatTaskCards["places"],
    detailAtom: ({ environmentId: at, id, revision }) =>
      vibeBossEnvironment.taskCards.detail({ environmentId: at, input: { id, revision } }),
    citationAtom: (id) => superAgentChatState.citation({ environmentId, input: { id } }),
    ...commands,
    mayAct,
    machineKind: (label) => source.machines.find((one) => one.label === label)?.kind ?? "laptop",
    openProfile: () => void navigate({ to: "/super-agent", search: { page: "profile" } }),
    openHostSettings: () =>
      void navigate({ to: "/settings/connections", hash: "super-agent-host" }),
    openIdea: ({ key }) => {
      useTaskCardStore.getState().showIdea(key);
      useRightPanelStore.getState().open(threadRef, "super-workstation");
    },
  };
  // Without the list beside it, its input has to be brought in, or the lead's conversation opened.
  const writeToLead = (one: TaskCardEntry) => {
    if (source.writeToLead(one)) return true;
    const { leadThreadId } = one.card;
    if (!superAgent && leadThreadId !== null) {
      source.openThread(one, leadThreadId);
      return true;
    }
    useRightPanelStore.getState().open(threadRef, "super-workstation");
    return false;
  };
  return (
    <TaskCardScope
      source={workstationOpen ? { ...source, entries: [] } : { ...source, writeToLead }}
    >
      <Publish store={props.store} chat={chat} />
      {workstationOpen ? null : <TaskCardNoticeBar over='[data-workspace-area="composer"]' />}
    </TaskCardScope>
  );
}

/** Lets a conversation draw live task cards. One that has none only gets an empty store. */
export function ChatTaskCardScope(
  props: Omit<LiveProps, "threadRef"> & {
    readonly threadRef: ScopedThreadRef | null;
    readonly children: ReactNode;
  },
) {
  const { threadRef, children, ...live } = props;
  const [store] = useState<ChatTaskCardStore>(() => createStore(() => null));
  const records = useQuietThreadVisibleTurnItemsValue(threadRef, selectRecords);
  const cards = useAtomValue(
    threadRef === null || live.superAgent
      ? NO_CARDS
      : threadCardsAtom(JSON.stringify([threadRef, live.parent])),
  );
  const uses = live.superAgent || cards > 0 || records.length > 0;
  return (
    <ChatTaskCardStoreProvider value={store}>
      {children}
      {uses && threadRef !== null && (
        <LiveCards {...live} threadRef={threadRef} records={records} store={store} />
      )}
    </ChatTaskCardStoreProvider>
  );
}

/** Around everything about task cards in a conversation. */
export function WithChatTaskCards(props: {
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
}) {
  const live = useLiveChatTaskCards();
  return live === null ? (
    props.fallback
  ) : (
    <TaskCardHostProvider value={live.host}>
      <ChatTaskCardsProvider value={live.chat}>{props.children}</ChatTaskCardsProvider>
    </TaskCardHostProvider>
  );
}
