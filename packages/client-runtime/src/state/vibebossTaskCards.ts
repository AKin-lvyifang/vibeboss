import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { request, subscribe } from "../rpc/client.ts";
import { reduceTaskCardFeed, type TaskCardFeed } from "../vibebossTaskCards.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";

export function createTaskCardAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    feed: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "vibeboss:taskCards.subscribe",
      subscribe: (_input: null) =>
        subscribe(WS_METHODS.vibebossTaskCardsSubscribe, {}).pipe(
          Stream.mapAccum(
            () => null as TaskCardFeed | null,
            (feed, event) => {
              const next = reduceTaskCardFeed(feed, event);
              return [next, [next]] as const;
            },
          ),
        ),
    }),
    /** Cached per revision: a card is only read again once it changed. */
    detail: createEnvironmentQueryAtomFamily(runtime, {
      label: "vibeboss:taskCards.get",
      staleTimeMs: Number.POSITIVE_INFINITY,
      execute: (input: { readonly id: string; readonly revision: number }) =>
        request(WS_METHODS.vibebossTaskCardsGet, { id: input.id }),
    }),
    /** One month of finished cards. Read it again whenever the feed changes. */
    finished: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:taskCards.finished",
      tag: WS_METHODS.vibebossTaskCardsFinished,
      staleTimeMs: 0,
    }),
    /** The server computes them again every five minutes. */
    stats: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:taskCards.stats",
      tag: WS_METHODS.vibebossTaskCardsStats,
      staleTimeMs: 5 * 60_000,
      refreshIntervalMs: 5 * 60_000,
    }),
    saveIdea: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.saveIdea",
      tag: WS_METHODS.vibebossTaskCardsSaveIdea,
    }),
    removeIdea: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.removeIdea",
      tag: WS_METHODS.vibebossTaskCardsRemoveIdea,
    }),
    restoreIdea: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.restoreIdea",
      tag: WS_METHODS.vibebossTaskCardsRestoreIdea,
    }),
    dispatch: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.dispatch",
      tag: WS_METHODS.vibebossTaskCardsDispatch,
    }),
    answer: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.answer",
      tag: WS_METHODS.vibebossTaskCardsAnswer,
    }),
    rework: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.rework",
      tag: WS_METHODS.vibebossTaskCardsRework,
    }),
    move: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.move",
      tag: WS_METHODS.vibebossTaskCardsMove,
    }),
    settle: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.settle",
      tag: WS_METHODS.vibebossTaskCardsSettle,
    }),
    setAsk: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.setAsk",
      tag: WS_METHODS.vibebossTaskCardsSetAsk,
    }),
    pullRequest: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.pullRequest",
      tag: WS_METHODS.vibebossTaskCardsPullRequest,
    }),
    follow: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.follow",
      tag: WS_METHODS.vibebossTaskCardsFollow,
    }),
    markRead: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.markRead",
      tag: WS_METHODS.vibebossTaskCardsMarkRead,
    }),
    undo: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taskCards.undo",
      tag: WS_METHODS.vibebossTaskCardsUndo,
    }),
  };
}
