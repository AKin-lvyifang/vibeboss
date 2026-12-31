import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  recordActionInput,
  taskCardPlaces,
} from "@t3tools/client-runtime/vibeboss-super-agent-chat";
import { taskCardErrorText } from "@t3tools/client-runtime/vibeboss-task-card-text";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { TaskCardRecord } from "@t3tools/contracts/vibebossTaskCards";
import { useNavigate } from "@tanstack/react-router";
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
import { useLiveTaskCards } from "~/components/vibeboss/taskCards/useLiveTaskCards";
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

/** The thread of a lead starts from a card. */
const selectStartsFromCard = (
  rows: ReadonlyArray<{ readonly item: { readonly type: string; readonly messageId?: unknown } }>,
) =>
  rows.some(
    ({ item }) => item.type === "user_message" && String(item.messageId).startsWith("card:"),
  );

interface LiveProps {
  readonly threadRef: ScopedThreadRef;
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
  const { threadRef, superAgent, workstationOpen } = props;
  const { environmentId } = threadRef;
  const navigate = useNavigate();
  const source = useLiveTaskCards(threadRef);
  const commands = useChatCommands(threadRef);
  const mayAct = useAtomValue(superAgentChatState.actOnRecord.permissionAtom(environmentId));
  // One string, so a streamed reply does not draw the cards again.
  const placesKey = JSON.stringify(taskCardPlaces(props.records));
  const chat: ChatTaskCards = {
    threadRef,
    superAgent,
    entries: source.entries,
    places: JSON.parse(placesKey) as ChatTaskCards["places"],
    detailAtom: ({ environmentId: at, id, revision }) =>
      vibeBossEnvironment.taskCards.detail({ environmentId: at, input: { id, revision } }),
    citationAtom: (id) => superAgentChatState.citation({ environmentId, input: { id } }),
    ...commands,
    mayAct,
    machineKind: (label) => source.machines.find((one) => one.label === label)?.kind ?? "laptop",
    openProfile: () => void navigate({ to: "/super-agent", search: { page: "profile" } }),
    openHostSettings: () => void navigate({ to: "/settings/super-agent" }),
    openIdeas: () => {
      useTaskCardStore.setState({ tab: "ideas" });
      useRightPanelStore.getState().open(threadRef, "super-workstation");
    },
  };
  return (
    <TaskCardScope source={workstationOpen ? { ...source, entries: [] } : source}>
      <Publish store={props.store} chat={chat} />
      {workstationOpen ? null : <TaskCardNoticeBar over='[data-workspace-area="composer"]' />}
    </TaskCardScope>
  );
}

/** Lets a conversation draw live task cards. One that has none only gets an empty store. */
export function ChatTaskCardScope(
  props: Omit<LiveProps, "threadRef"> & {
    readonly threadRef: ScopedThreadRef | null;
    /** The thread belongs to a task, whatever its messages say. */
    readonly aboutTask: boolean;
    readonly children: ReactNode;
  },
) {
  const { threadRef, aboutTask, children, ...live } = props;
  const [store] = useState<ChatTaskCardStore>(() => createStore(() => null));
  const records = useQuietThreadVisibleTurnItemsValue(threadRef, selectRecords);
  const startsFromCard = useQuietThreadVisibleTurnItemsValue(threadRef, selectStartsFromCard);
  const uses = live.superAgent || aboutTask || startsFromCard || records.length > 0;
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
