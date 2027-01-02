import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  TASK_CARD_METHODS as M,
  TaskCardError,
  type TaskCard,
  type TaskCardRecord,
  type taskCardRpcs,
} from "@t3tools/contracts/vibebossTaskCards";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as Struct from "effect/Struct";
import * as SuperAgent from "../superAgent/SuperAgent.ts";
import * as Model from "./TaskCardModel.ts";
import * as Stats from "./TaskCardStats.ts";
import * as Store from "./TaskCardStore.ts";

const uuid = Effect.flatMap(SecureRandom.SecureRandom, (r) => r.uuidV4()).pipe(
  Effect.provide(SecureRandom.layerWebCrypto),
);
const unavailable = () =>
  new TaskCardError({ code: "unavailable", detail: "任务执行服务尚未接入，操作未执行。" });
type Access = {
  canMerge: boolean;
  lead: (
    threadId: ThreadId,
  ) => Effect.Effect<{ projectId: ProjectId; title: string }, TaskCardError>;
  projectTitle: (id: ProjectId) => Effect.Effect<string, TaskCardError>;
};
type Execute<T> = (op: Store.Operation) => Effect.Effect<T, TaskCardError>;
export interface Executor {
  card: Execute<TaskCard>;
  settlePending?: (c: Model.State) => Effect.Effect<Model.State, TaskCardError>;
  cancelMerge?: (c: Model.State) => Effect.Effect<void, TaskCardError>;
  /** Settles a lead's thread in the sidebar, or brings it back. */
  settleThread?: (threadId: ThreadId, settled: boolean) => Effect.Effect<void, TaskCardError>;
  choice?: (threadId: ThreadId, cardId?: string) => Effect.Effect<void, TaskCardError>;
  record: Execute<TaskCardRecord>;
  recover: (
    pending: Effect.Success<ReturnType<Store.Store["recover"]>>,
  ) => Effect.Effect<void, TaskCardError>;
}

// One store and one change feed per server, shared by every connected client.
export const make = Effect.fn("TaskCards.make")(function* (executor?: Executor) {
  const store = { ...(yield* Store.make), stats: yield* Stats.make };
  const agent = yield* SuperAgent.make(store);
  if (executor) yield* executor.recover(yield* store.recover());
  return { store, agent, executor };
});

type Payload<K extends keyof typeof M> = Rpc.Payload<
  Extract<(typeof taskCardRpcs)[number], { _tag: (typeof M)[K] }>
>;
type Request = { id: string; clientRequestId: string; expectedRevision: number };
export function connection(
  store: Store.Store & { stats?: Effect.Success<typeof Stats.make> },
  access: Access,
  executor?: Executor,
) {
  const change = <I extends { id: string }>(
    kind: string,
    input: I,
    apply: (card: Model.State, at: string) => Model.State | TaskCardError,
  ) => store.change({ kind, input, by: "user" }, apply).pipe(Effect.map(Model.toCard));
  const run = Effect.fn("TaskCards.run")(function* <A>(
    op: Store.Operation,
    execute: Execute<A> | undefined,
    revision?: number,
    validate?: Store.Validate,
  ) {
    const receipt = yield* store.begin(op, execute ? undefined : unavailable(), revision, validate);
    if (receipt.state === "done") return receipt.result as A;
    if (!execute || receipt.state !== "started") return yield* unavailable();
    const result = yield* execute(op).pipe(
      Effect.tapError((e) =>
        e.code === "unreachable" ? Effect.void : store.complete(op.requestId, null, e),
      ),
    );
    yield* store.complete(op.requestId, result);
    return result;
  });
  const external = <I extends Request>(kind: string, input: I, validate?: Store.Validate) =>
    run(
      { kind, input, cardId: input.id, requestId: input.clientRequestId },
      executor?.card,
      input.expectedRevision,
      validate,
    );
  return {
    [M.vibebossTaskCardsSubscribe]: store.subscribe,
    [M.vibebossTaskCardsGet]: ({ id }) => store.get(id).pipe(Effect.map(Model.toCard)),
    [M.vibebossTaskCardsThread]: ({ threadId }) => store.thread(threadId),
    [M.vibebossTaskCardsFinished]: ({ month, utcOffsetMinutes }) =>
      store.archive(month, utcOffsetMinutes),
    [M.vibebossTaskCardsStats]: store.stats ?? (() => Effect.fail(unavailable())),
    [M.vibebossTaskCardsSettings]: () => store.settings,
    [M.vibebossTaskCardsSaveSettings]: store.saveSettings,
    [M.vibebossTaskCardsFollow]: (input) =>
      change("follow", input, (c) => ({ ...c, followed: input.followed })),
    [M.vibebossTaskCardsMarkRead]: (input) =>
      change("markRead", input, (c) => ({ ...c, unread: false })).pipe(Effect.map(Model.summary)),
    [M.vibebossTaskCardsSettle]: Effect.fnUntraced(function* ({
      ids,
      settled,
    }: Payload<"vibebossTaskCardsSettle">) {
      const cards = yield* store.settle(ids, settled);
      for (const leadThreadId of new Set(cards.map((card) => card.leadThreadId))) {
        if (leadThreadId === null || !executor?.settleThread) continue;
        // The thread stays while another of its tasks is still listed.
        const others = settled ? yield* store.list(leadThreadId) : [];
        if (others.some((c) => c.leadThreadId === leadThreadId && c.settledAt === null)) continue;
        // The task is settled either way, for example when its thread was deleted.
        yield* executor.settleThread(leadThreadId, settled).pipe(Effect.ignore({ log: "Warn" }));
      }
      return cards;
    }),
    [M.vibebossTaskCardsSetAsk]: Effect.fnUntraced(function* (
      input: Payload<"vibebossTaskCardsSetAsk">,
    ) {
      const { target, ask } = input;
      const gateOf = (c: Model.State) =>
        "gate" in target
          ? target.gate
          : c.steps.flatMap((s) => [s, ...(s.children ?? [])]).find((s) => s.id === target.stepId)
              ?.gate;
      const next = (c: Model.State, at: string) => {
        const gate = gateOf(c);
        if (!access.canMerge && (gate === "merge" || gate === "ship"))
          return new TaskCardError({
            code: "forbidden",
            detail: "修改合并或发版确认需要仓库写入权限。",
          });
        return Model.setAsk(c, target, ask, at);
      };
      if (ask && executor?.cancelMerge) {
        // Off the host first: once the card asks, nothing looks for a merge still queued there.
        // A late or repeated click must not undo a merge approved since.
        const c = yield* store.get(input.id);
        if (
          c.revision === input.expectedRevision &&
          gateOf(c) === "merge" &&
          !Model.isError(next(c, c.updatedAt))
        )
          yield* executor.cancelMerge(c);
      }
      const updated = yield* store.change({ kind: "setAsk", input, by: "user" }, next);
      return Model.toCard(
        executor?.settlePending ? yield* executor.settlePending(updated) : updated,
      );
    }),
    [M.vibebossTaskCardsMove]: (input) =>
      executor && input.to !== "start"
        ? external(input.to, input)
        : input.to === "start"
          ? external("start", input, (c) =>
              c.stage === "waiting" ? undefined : Model.invalid("任务没有在等待。"),
            )
          : change("move", input, (c, at) => Model.move(c, input.to, at, input.reason)),
    [M.vibebossTaskCardsUndo]: (input) =>
      executor ? external("undo", input) : change("undo", input, Model.undo),
    [M.vibebossTaskCardsThreadChoice]: Effect.fn("TaskCards.ThreadChoice")(function* ({
      threadId,
      create,
    }: Payload<"vibebossTaskCardsThreadChoice">) {
      const { projectId, title } = yield* access.lead(threadId);
      const prev = yield* store.thread(threadId);
      const projectTitle = create ? yield* access.projectTitle(projectId) : "";
      const result = yield* store.choose(
        threadId,
        !create ? "declined" : Model.requested(yield* uuid, projectId, projectTitle, title),
      );
      if ((prev.choice === "asking" || prev.choice === "declined") && executor?.choice)
        yield* executor.choice(threadId, result.cardIds[0]);
      return result;
    }),
    [M.vibebossTaskCardsSaveIdea]: Effect.fn("TaskCards.SaveIdea")(function* (
      input: Payload<"vibebossTaskCardsSaveIdea">,
    ) {
      const settings = yield* store.settings;
      const title = input.projectId ? yield* access.projectTitle(input.projectId) : "";
      return yield* change("saveIdea", input, (c, at) => {
        if (c.stage !== "idea" || !c.idea) return Model.invalid("只能编辑未派出的想法。");
        const projectId = input.projectId === undefined ? c.projectId : input.projectId;
        const resized = Model.resize(c, input.size ?? c.size, settings, at, projectId);
        return {
          ...resized,
          title: input.title ?? c.title,
          kind: input.kind ?? c.kind,
          projectTitle: input.projectId === undefined ? c.projectTitle : title,
          idea: input.priority
            ? { ...c.idea, priority: input.priority, priorityPinned: true }
            : c.idea,
        };
      });
    }),
    [M.vibebossTaskCardsRemoveIdea]: (input) =>
      change("removeIdea", input, (c) =>
        c.stage === "idea" ? { ...c, removed: true } : Model.invalid("只能移除想法。"),
      ),
    [M.vibebossTaskCardsRestoreIdea]: (input) =>
      change("restoreIdea", input, (c) =>
        c.stage === "idea" && c.removed
          ? Struct.omit(c, ["removed"])
          : Model.invalid("想法未被移除。"),
      ),
    [M.vibebossTaskCardsDispatch]: (input) => external("dispatch", input),
    [M.vibebossTaskCardsAnswer]: (input) =>
      external("answer", input, (card) => {
        if (card.ask?.id !== input.askId)
          return new TaskCardError({ code: "conflict", detail: "原问题已经失效。" });
        const confirmMerge = card.ask.gate === "merge" && input.optionId !== "hold";
        const retryMerge = card.ask.cause?.kind === "mergeFailed" && input.optionId === "retry";
        if ((confirmMerge || retryMerge) && !access.canMerge)
          return new TaskCardError({
            code: "forbidden",
            detail: "合并需要代码仓库写入权限。",
          });
        return undefined;
      }),
    [M.vibebossTaskCardsComment]: (input) => external("comment", input),
    [M.vibebossTaskCardsRework]: (input) => external("rework", input),
    [M.vibebossTaskCardsPullRequest]: (input) =>
      external("pullRequest", input, () =>
        !access.canMerge && input.action !== "hold"
          ? new TaskCardError({ code: "forbidden", detail: "需要代码仓库写入权限。" })
          : undefined,
      ),
    [M.vibebossTaskCardsActOnRecord]: (input) =>
      run(
        { kind: "record", cardId: null, requestId: input.clientRequestId, input },
        executor?.record,
      ),
  } satisfies RpcGroup.HandlersFrom<(typeof taskCardRpcs)[number]>;
}
