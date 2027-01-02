import {
  MessageId,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import {
  TaskCardError,
  type TaskCardRecord,
  type TaskCardDemoVersion,
  type TaskCardRef,
  type TaskCard,
} from "@t3tools/contracts/vibebossTaskCards";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Struct from "effect/Struct";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Model from "./TaskCardModel.ts";
import type * as Store from "./TaskCardStore.ts";
import { COMPLETION_REMINDER, LEAD_CARD_RULES } from "../superAgent/SuperAgentText.ts";
function firstMessage(c: Model.State) {
  const messages = c.meta?.sources ?? [];
  const findings = c.idea?.findings ?? [];
  return [
    "#" + c.number + " " + c.title,
    c.description,
    LEAD_CARD_RULES,
    ...(messages.length
      ? [
          "用户原话（要引用时照抄，不改字）：\n" +
            messages.map((m) => "[" + m.messageId + "] " + m.text).join("\n"),
        ]
      : []),
    ...(c.idea
      ? [
          "用户已经同意现在开始。原话里「先记着」「先别做」这类话不再适用，其他限制（比如做完先别合并）仍然有效。",
        ]
      : []),
    ...(findings.length ? ["已经查到的：\n" + findings.join("\n")] : []),
  ].join("\n\n");
}

export type Result<T> = Effect.Effect<T, TaskCardError>;
export type Message = {
  id: string;
  threadId: ThreadId;
  text: string;
  attachments?: Model.Source["attachments"];
  user?: boolean;
  system?: boolean;
  releaseQueue?: boolean;
  autoNight?: string;
  runtime?: Model.Meta["runtime"];
  decision?: string;
};
export function messageDelivery(m: Message, pending: boolean) {
  if (m.system)
    return {
      mode: pending ? "queue" : "auto",
      createdBy: "system",
      creationSource: "server",
    } as const;
  return {
    mode: "auto",
    createdBy: m.user ? "user" : "agent",
    creationSource: m.user ? (m.releaseQueue ? "web" : "server") : "mcp",
  } as const;
}
type Stop = {
  card: Model.State;
  tasks: string[];
  interrupt: boolean;
  runId?: RunId;
  message?: Message;
};
type Prepared =
  | {
      threadId: ThreadId;
      create: Result<void>;
      lead?: Model.State["lead"];
      usageLimits?: ServerProviderUsageLimits | undefined;
    }
  | { quota: string; alternatives: readonly { id: string; label: string }[] };
type Origin = {
  decided?: Model.Decisions | undefined;
  recordId?: string;
  source?: Model.Source | undefined;
  messages?: readonly Model.Source[] | undefined;
  grants?: Model.State["grants"] | undefined;
  /** The user's own sentence, when the reply reaches the lead in other words. */
  quote?: string | undefined;
};
type Selection = Origin & { by?: Store.Actor };
type RemoteRecord = {
  threadId: ThreadId;
  recordId: string;
  card: TaskCardRef;
} & ({ kind: "withdraw" } | { kind: "choose"; tell?: string; messages: readonly Model.Source[] });
export interface Ports {
  environmentId: EnvironmentId;
  projects: Result<readonly { id: ProjectId; title: string }[]>;
  superThread: Result<ThreadId | null>;
  notifyLinked?: Effect.Effect<boolean>;
  prepare: (
    card: Model.State,
    id: string,
    provider?: string,
    refreshUsage?: boolean,
  ) => Result<Prepared>;
  adopt?: (
    input: import("@t3tools/contracts/vibebossDemo").VibeBossDemoAdoptInput,
    context: Selection,
  ) => Result<void>;
  checkFile?: (thread: ThreadId, file: string) => Result<void>;
  origin: (
    id: ThreadId,
    recent?: boolean | readonly MessageId[],
    since?: string,
  ) => Result<{ messages: readonly Model.Source[] }>;
  send: (m: Message) => Result<void>;
  record: (r: TaskCardRecord) => Result<void>;
  remoteRecord?: (action: RemoteRecord) => Result<void>;
  readRecord?: (thread: ThreadId, id: string) => Result<TaskCardRecord>;
  running?: (threadId: ThreadId) => Result<RunId | null>;
  activity?: (
    threadId: ThreadId,
    taskIds: readonly string[],
  ) => Result<{
    running: boolean;
    workers: ReadonlyMap<string, Model.State["roles"][number]["state"]>;
  }>;
  stop: (
    card: Model.State,
    tasks: readonly string[],
    interrupt: boolean,
    id: string,
    runId?: RunId,
  ) => Result<void>;
  versions?: (
    threadId: ThreadId,
    cardId: string,
    excludeAuthor?: string,
  ) => Result<readonly TaskCardDemoVersion[]>;
  cancelMerge?: (card: Model.State) => Result<void>;
  settleThread?: (threadId: ThreadId, settled: boolean) => Result<void>;
  settlePending?: (card: Model.State) => Result<Model.State>;
  recoverFile?: (id: string) => Result<unknown>;
  refresh?: (threadId: ThreadId) => Result<void>;
  pr?: (card: Model.State, op: Store.Operation) => Result<TaskCard>;
}
export const error = (code: TaskCardError["code"], detail: string) =>
  new TaskCardError({ code, detail });
export const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
const ref = (c: Model.State, environmentId: EnvironmentId) => ({
  environmentId,
  id: c.id,
  number: c.number,
  title: c.title,
  size: c.size,
  kind: c.kind,
});
const addSeconds = (at: string, seconds: number) =>
  DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(at), { seconds }));

const reply: Readonly<Record<string, string>> = {
  accept: "验收通过",
  approve: "批准",
  reject: "不批准，先停下",
  retry: "再试一次",
  stop: "先停下",
  ship: "可以上线",
  useReturned: "只用已交回的稿子，请发起选稿",
  merge: "合并",
  hold: "暂不合并",
  resolve: "解决冲突",
  viewPr: "查看 PR",
  rework: "返工",
  viewResult: "查看结果",
  viewDrafts: "查看稿件",
};
type Designer = { authorId: string | null; taskId?: string };
type Input = Origin & {
  expectedRevision?: number;
  selected?: Designer;
  rejected?: readonly Designer[];
  to?: Model.Move;
  reason?: string;
  text?: string;
  optionId?: string;
  versionId?: string;
  askId?: string;
  chosen?: string;
};
type Automatic = { time: string; night: string; keepQuotaPercent: number };
function failedStart(c: Model.State, night: string, e: TaskCardError): Model.State {
  const note = e.detail.slice(0, 300).trim() || e.code;
  return {
    ...c,
    stage: "waiting",
    waiting: { reason: "user", autoStart: true, note },
    unread: true,
    lead: c.lead ? { ...c.lead, running: false } : null,
    meta: { ...Struct.omit(c.meta ?? {}, ["automatic"]), failedNight: night },
  };
}
export const make = Effect.fn("TaskCardActions.make")(function* (store: Store.Store, io: Ports) {
  const scope = yield* Effect.scope;
  const locks = yield* KeyedLock.make<string>();
  const stop = Effect.fn("TaskCardActions.stop")(function* (id: string, body: Stop) {
    yield* io.stop(body.card, body.tasks, body.interrupt, id, body.runId);
    if (body.message) yield* io.send(body.message);
  });
  /** The lead's current turn, and whether it may be stopped without hitting its other cards. */
  const leadRun = Effect.fn("TaskCardActions.leadRun")(function* (c: Model.State) {
    const siblings = c.leadThreadId
      ? (yield* store.list(c.leadThreadId)).filter((s) => s.id !== c.id && s.stage === "active")
      : [];
    const runId = c.leadThreadId && io.running ? yield* io.running(c.leadThreadId) : undefined;
    const owned =
      !siblings.length ||
      (!!runId && c.meta?.lastRun === runId && !siblings.some((s) => s.meta?.lastRun === runId));
    return { runId, owned };
  });
  const delivery = (id: string) =>
    locks.withLock(
      id,
      Effect.gen(function* () {
        const row = yield* store.take(id);
        if (!row) return;
        const send =
          row.target === "stop"
            ? stop(row.id, row.body as Stop)
            : row.target === "record"
              ? io.record(row.body as TaskCardRecord)
              : io.send(row.body as Message);
        if (row.target === "notice") {
          yield* send.pipe(Effect.catch(Effect.logWarning));
          return yield* store.ack(id);
        }
        yield* send.pipe(
          Effect.tapError((e) =>
            Effect.gen(function* () {
              const night = row.target === "message" && (row.body as Message).autoNight;
              if (night && row.cardId) {
                yield* store.change({ kind: "dispatchFailure", input: { id: row.cardId } }, (c) =>
                  c.autoStarted && c.stage === "active" ? failedStart(c, night, e) : c,
                );
                return yield* store.ack(id);
              }
              if (row.cardId)
                yield* store.change({ kind: "delivery", input: { id: row.cardId } }, (c) => ({
                  ...c,
                  unread: true,
                  undelivered: e.detail.slice(0, 300).trim() || e.code,
                }));
              if (e.code !== "unreachable") yield* store.ack(id);
            }),
          ),
        );
        yield* store.ack(id);
      }),
    );
  const schedule = Effect.fn("TaskCardActions.schedule")(function* (d: Store.Delivery) {
    const ms = d.notBefore
      ? DateTime.toEpochMillis(DateTime.makeUnsafe(d.notBefore)) -
        DateTime.toEpochMillis(yield* DateTime.now)
      : 0;
    if (ms <= 0) return yield* delivery(d.id);
    yield* delivery(d.id).pipe(
      Effect.delay(ms),
      Effect.catchCause(Effect.logWarning),
      Effect.forkIn(scope),
    );
  });
  const publish = Effect.fn("TaskCardActions.publish")(function* (r: TaskCardRecord, cardId = "") {
    const id = "row:" + r.recordId + ":" + r.revision;
    yield* store.queue(cardId, { id, target: "record", body: r });
    yield* delivery(id);
  });
  const recordCard = (c: Model.State) => ref(c, io.environmentId);
  const show = (threadId: ThreadId, recordId: string, body: TaskCardRecord["body"], cardId = "") =>
    publish({ threadId, recordId, body, revision: 1 }, cardId);
  const queueNotice = (cardId: string, message: Message) =>
    store.queue(cardId, { id: message.id, target: "notice", body: { ...message, system: true } });
  const notify = Effect.fn("TaskCardActions.notify")(function* (c: Model.State) {
    const { status } = Model.toCard(c);
    if (
      !c.followed ||
      !["confirm", "check", "approve", "error", "conflict", "done"].includes(status)
    )
      return;
    if (io.notifyLinked && (yield* io.notifyLinked)) return;
    const threadId = yield* io.superThread;
    if (!threadId || threadId === c.leadThreadId) return;
    const owner = (yield* io.origin(threadId, true)).messages.at(-1)?.messageId ?? "initial";
    const reply = yield* store.lastButtonReply;
    const id = "notify:" + threadId + ":" + owner + (reply ? ":button:" + reply : "");
    const op = {
      kind: "notify",
      requestId: id,
      cardId: null,
      input: { threadId, owner },
      by: "server" as const,
    };
    const receipt = yield* store.begin(op);
    if (receipt.state !== "started") return;
    const label = {
      confirm: "等用户确认",
      check: "等用户验收",
      approve: "等用户批准",
      error: "有异常",
      conflict: "有冲突",
      done: "已完成" + COMPLETION_REMINDER,
    }[status as "confirm" | "check" | "approve" | "error" | "conflict" | "done"];
    const message: Message = {
      id,
      threadId,
      text: "任务有变化：#" + c.number + " " + label,
    };
    yield* queueNotice(c.id, message);
    yield* store.complete(id, true);
    yield* delivery(id);
  }, Effect.catch(Effect.logWarning));
  const nativeQuestion = Effect.fn("TaskCardActions.nativeQuestion")(function* (
    c: Model.State,
    threadId: ThreadId,
    item: Extract<
      import("@t3tools/contracts/orchestrationV2").OrchestrationV2TurnItem,
      { type: "user_input_request" | "approval_request" }
    >,
  ) {
    const question = item.type === "user_input_request" ? item.questions[0] : undefined;
    const multiple =
      item.type === "user_input_request" && item.questions.length > 1 ? item.questions.length : 0;
    const changed = yield* store.change(
      { kind: "nativeQuestion", input: { id: c.id } },
      (s, at) => ({
        ...s,
        meta: {
          ...s.meta,
          runtime: {
            threadId,
            requestId: item.requestId,
            ...(multiple ? { multiple: true } : question ? { questionId: question.id } : {}),
          },
        },
        ask: {
          id: item.requestId,
          askedAt: at,
          gate: question ? "question" : "approve",
          question: multiple
            ? "主控有 " + multiple + " 个问题，请到会话里回答"
            : (question?.question.slice(0, 300) ?? null),
          ...(item.type === "approval_request" && item.prompt
            ? {
                code: (item.requestKind === "mcp-elicitation"
                  ? item.prompt.replace(/\bthe t3-code(?:-direct)? MCP server\b/u, "VibeBoss")
                  : item.prompt
                ).slice(0, 6000),
              }
            : {}),
          // Tells a second request for the same command from the first.
          ...(item.type === "approval_request" && item.reason?.trim()
            ? { detail: item.reason.slice(0, 6000) }
            : {}),
          options: multiple
            ? []
            : question
              ? question.options.slice(0, 12).map((o, n) => ({
                  id: "o" + n,
                  label: o.label.slice(0, 40),
                  role: "secondary" as const,
                }))
              : [
                  { id: "approve", role: "primary" },
                  { id: "reject", role: "secondary" },
                ],
        },
        unread: true,
      }),
    );
    yield* notify(changed);
  });
  const reveal = Effect.fn("TaskCardActions.reveal")(function* (c: Model.State) {
    const changed = yield* store.change(
      { kind: "reveal", input: { id: c.id, expectedRevision: c.revision } },
      (s, at) => {
        if (s.waiting?.reason !== "time" || !s.meta?.scheduledAsk)
          return Model.invalid("已不再等待定时确认。");
        return {
          ...s,
          stage: "active",
          waiting: null,
          ask: { ...s.meta.scheduledAsk, askedAt: at },
          meta: Struct.omit(s.meta, ["scheduledAsk"]),
          unread: true,
        };
      },
    );
    yield* notify(changed);
    return Model.toCard(changed);
  });
  const scheduled = new Set<string>();
  const scheduleAsk = Effect.fn("TaskCardActions.scheduleAsk")(function* (c: Model.State) {
    if (c.waiting?.reason !== "time" || !c.meta?.scheduledAsk || scheduled.has(c.id)) return;
    scheduled.add(c.id);
    yield* Effect.gen(function* () {
      while (true) {
        const s = yield* store.get(c.id);
        if (s.waiting?.reason !== "time" || !s.waiting.until || !s.meta?.scheduledAsk) return;
        if (Date.parse(s.waiting.until) <= Date.parse(yield* now)) {
          yield* reveal(s);
          return;
        }
        yield* Effect.sleep("5 minutes");
      }
    }).pipe(
      Effect.catchCause(Effect.logWarning),
      Effect.ensuring(
        Effect.sync(() => {
          scheduled.delete(c.id);
        }),
      ),
      Effect.forkIn(scope),
    );
  });
  const dispatch = Effect.fn("TaskCardActions.dispatch")(function* (
    c: Model.State,
    key: string,
    provider?: string,
    auto?: Automatic,
  ) {
    const replay = yield* store.receipt("apply:" + key);
    // A replay of an hourly check must count the current state (the card may have been paused).
    if (replay) return auto ? c : replay;
    if (!["draft", "idea", "waiting"].includes(c.stage) && c.ask?.cause?.kind !== "quota")
      return yield* Model.invalid("任务已经派出。");
    const count = (c.meta?.dispatches ?? 0) + 1;
    const id = "card:" + c.id + ":" + count;
    const failure = (e: TaskCardError) =>
      store.change(
        {
          kind: "dispatchFailure",
          input: { id: c.id, ...(auto ? { expectedRevision: c.revision } : {}) },
        },
        (s) =>
          auto
            ? failedStart(s, auto.night, e)
            : {
                ...s,
                stage: "waiting",
                waiting: { reason: "blocked", autoStart: false },
                unread: true,
                undelivered: e.detail.slice(0, 300),
              },
      );
    if (
      auto &&
      (!c.waiting?.autoStart || c.stage !== "waiting" || c.meta?.failedNight === auto.night)
    )
      return c;
    if (auto && c.leadThreadId && !c.lead?.providerInstanceId) return c;
    const target: Prepared =
      c.leadThreadId && !auto
        ? { threadId: c.leadThreadId, create: Effect.void, lead: c.lead }
        : yield* io
            .prepare(c, id, c.leadThreadId ? c.lead?.providerInstanceId : provider, !!auto)
            .pipe(Effect.tapError(failure));
    if (auto) {
      if ("quota" in target) return c;
      const limits = target.usageLimits;
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      if (
        !limits?.windows.length ||
        // A failed probe can leave a previous snapshot. Providers may cache a probe for five minutes.
        !(Date.parse(limits.checkedAt) >= now - 5 * 60_000) ||
        limits.needsUsageAccess ||
        limits.unavailable ||
        !limits.windows.every(
          (w) =>
            w.usedPercent <= 100 - auto.keepQuotaPercent &&
            (!w.resetsAt || Date.parse(w.resetsAt) > now),
        )
      )
        return c;
    }
    if ("quota" in target) {
      yield* store.change({ kind: "quota", input: { id: c.id } }, (s, at) => ({
        ...s,
        stage: "active",
        unread: true,
        waiting: null,
        ask: {
          id: key,
          gate: "question",
          question: null,
          cause: { kind: "quota", who: target.quota },
          options: target.alternatives
            .slice(0, 12)
            .map((v) => ({ ...v, role: "secondary" as const })),
          askedAt: at,
        },
      }));
      return yield* error(
        "needs_answer",
        "Provider quota exhausted. Choose another available provider.",
      );
    }
    if (!c.leadThreadId) yield* target.create.pipe(Effect.tapError(failure));
    const message: Message = {
      id,
      threadId: c.leadThreadId ?? target.threadId,
      text: firstMessage(c) + (auto ? "\n\n" + auto.time + " 自动开始，之前确认过要做。" : ""),
      ...(auto ? { autoNight: auto.night } : {}),
      attachments: c.meta?.sources?.flatMap((m) => m.attachments) ?? [],
    };
    const updated = yield* store.change(
      {
        kind: "dispatch",
        by: "server",
        input: { id: c.id, expectedRevision: c.revision, clientRequestId: "apply:" + key },
        delivery: { id, target: "message", body: message },
      },
      (s, at) =>
        Model.consume(
          {
            ...Struct.omit(s, ["undelivered", "undo"]),
            stage: "active",
            ...(auto ? { autoStarted: true } : {}),
            leadThreadId: message.threadId,
            lead: target.lead ?? s.lead,
            startedAt: s.startedAt ?? at,
            waiting: null,
            ask: null,
            settledAt: null,
            meta: { ...s.meta, dispatches: count, ...(auto ? { automatic: true } : {}) },
          },
          at,
          ["dispatch"],
        ),
    );
    yield* delivery(id);
    return updated;
  });
  const prepareRework = Effect.fn("TaskCardActions.prepareRework")(function* (c: Model.State) {
    if (c.leadThreadId && io.running) yield* io.running(c.leadThreadId);
    if (io.cancelMerge) yield* io.cancelMerge(c);
  });
  const forward = Effect.fn("TaskCardActions.forward")(function* (
    c: Model.State,
    id: string,
    text: string,
    {
      source,
      messages = source ? [source] : [],
      rework,
      decided,
      recordId,
      user = !!source,
    }: Origin & { rework?: boolean | undefined; user?: boolean } = {},
  ) {
    if (!c.leadThreadId) return yield* Model.invalid("任务尚未派出。");
    const reopen = rework && c.stage === "done";
    // A repeated call must not undo a merge approved since.
    if (rework && (c.stage === "active" || reopen) && !(yield* store.receipt("apply:" + id)))
      yield* prepareRework(c);
    const body: Message = {
      id,
      threadId: c.leadThreadId,
      text:
        "#" +
        c.number +
        " " +
        (user ? "" : "Super Agent：") +
        text +
        (c.stage === "done" && !reopen ? "\n这张卡已完成，要改就先重列步骤" : ""),
      attachments: messages.flatMap((m) => m.attachments),
      ...(user ? { user: true } : {}),
    };
    const updated = yield* store.change(
      {
        kind: "forward",
        by: user ? "user" : "agent",
        input: {
          id: c.id,
          clientRequestId: "apply:" + id,
          rework,
          ...(decided ? { decided } : {}),
          text,
          ...(source ? { source } : {}),
          messages,
        },
        delivery: { id, target: "message", body },
      },
      (s, at) => {
        const fresh = messages.filter(
          (m) => !s.meta?.sources?.some((old) => old.messageId === m.messageId),
        );
        // A question from the agent may have no matching user quote.
        if (!decided && !rework && !s.undelivered && (!source || !fresh.length)) return s;
        const next =
          rework && (s.stage === "active" || reopen)
            ? Model.rework(s, at, s.stage === "active")
            : s;
        const sent = {
          ...Struct.omit(next, ["undelivered"]),
          meta: { ...next.meta, sources: Model.sources(next.meta?.sources, fresh) },
        };
        return decided ? Model.decide(sent, decided, at, recordId) : sent;
      },
    );
    yield* delivery(id);
    return updated;
  });
  const settlePending = (c: Model.State) => io.settlePending?.(c) ?? Effect.succeed(c);
  const execute = Effect.fn("TaskCardActions.execute")(function* (op: Store.Operation) {
    const { cardId, kind, requestId: key } = op;
    if (!cardId) return yield* Model.invalid("Missing card");
    const input = op.input as Input;
    const c = yield* store.get(cardId);
    const id = "apply:" + key;
    const prior = yield* store.receipt(id);
    if (prior) return Model.toCard(prior);
    const by = op.by ?? "user";
    if (kind === "answer") {
      if (input.versionId && (yield* store.receipt("apply:demo:" + key))) return Model.toCard(c);
      if (!c.ask || c.ask.id !== input.askId) return yield* error("conflict", "原问题已失效。");
      if (c.meta?.runtime?.requestId === input.askId && c.meta?.runtime?.multiple)
        return yield* Model.invalid("请到主控会话逐项回答。");
      if (c.ask?.gate === "approve" && (!input.optionId || by !== "user"))
        return yield* Model.invalid("需要用户选择批准或拒绝。");
    }
    if (
      kind === "answer" &&
      c.ask?.cause?.kind === "quota" &&
      !c.ask.options.some((x) => x.id === input.optionId)
    )
      return yield* Model.invalid("请选择可用的智能体。");
    if (
      kind === "dispatch" ||
      (kind === "start" && !c.leadThreadId) ||
      (kind === "answer" && c.ask?.cause?.kind === "quota")
    )
      return Model.toCard(yield* dispatch(c, key, input.optionId));
    const retryMerge = c.ask?.cause?.kind === "mergeFailed" && input.optionId === "retry";
    if (kind === "pullRequest" || (kind === "answer" && (c.ask?.gate === "merge" || retryMerge))) {
      if (!io.pr) return yield* error("unavailable", "Pull request service unavailable");
      return yield* io.pr(c, op);
    }
    const at = yield* now;
    const edit = {
      id: c.id,
      clientRequestId: id,
      expectedRevision: kind === "rework" ? (input.expectedRevision ?? c.revision) : c.revision,
    };
    const to = kind === "start" && c.leadThreadId ? "resume" : (input.to ?? (kind as Model.Move));
    const stop = to === "later" || to === "recall" || to === "drop";
    if (stop) {
      const move = Model.move(c, to, at, input.reason);
      if (Model.isError(move)) return yield* move;
      if (io.cancelMerge) yield* io.cancelMerge(c);
      const tasks = c.roles.flatMap((r) => (r.state === "running" && r.taskId ? [r.taskId] : []));
      const { runId, owned } = yield* leadRun(c);
      const interrupt =
        !!c.leadThreadId && to !== "drop" && c.stage === "active" && runId !== null && owned;
      const text =
        to === "drop" && c.leadThreadId ? "#" + c.number + " 已取消，停止这件任务。" : undefined;
      const updated = yield* store.change(
        {
          kind: "stop",
          by,
          input: edit,
          delivery: {
            id,
            target: "stop",
            body: {
              card: c,
              tasks,
              interrupt,
              ...(runId ? { runId } : {}),
              ...(text && c.leadThreadId
                ? { message: { id, threadId: c.leadThreadId, text, user: true } }
                : {}),
            } satisfies Stop,
          },
        },
        () => ({
          ...move,
          lead: c.lead ? { ...c.lead, running: false } : null,
          roles: c.roles.map((r) =>
            r.state === "running" ? { ...r, state: "stopped" as const } : r,
          ),
        }),
      );
      yield* delivery(id);
      return Model.toCard(updated);
    }
    const undo = kind === "undo";
    const answer = kind === "answer";
    const rework =
      kind === "rework" || (answer && c.ask?.gate === "check" && input.optionId === "rework");

    if (undo || to === "resume" || to === "restore") {
      if (to === "resume" && c.waiting?.reason === "time" && c.meta?.scheduledAsk)
        return yield* reveal(c);
      const shipping = to === "resume" && c.waiting?.reason === "hold" && c.waiting.gate === "ship";
      const next = undo ? Model.undo(c, at) : Model.move(c, to, at);
      if (Model.isError(next)) return yield* next;
      const resume =
        next.stage === "active" &&
        c.leadThreadId &&
        (!undo || ["waiting", "idea", "dropped"].includes(c.stage));
      const updated = yield* store.change(
        {
          kind: undo ? "undo" : "resume",
          input: edit,
          by,
          ...(resume
            ? {
                delivery: {
                  id,
                  target: "message",
                  body: {
                    id,
                    threadId: c.leadThreadId,
                    text: "#" + c.number + (shipping ? " 可以上线了，接着做" : " 接着做"),
                    user: true,
                    releaseQueue: true,
                  },
                },
              }
            : {}),
        },
        () =>
          shipping
            ? {
                ...next,
                grants: [
                  ...next.grants.filter((g) => g.gate !== "ship"),
                  {
                    gate: "ship",
                    scope: "once",
                    quote: "上线",
                    heads: Model.currentHeads(next),
                    at,
                  },
                ],
              }
            : next,
      );
      if (resume) yield* delivery(id);
      return Model.toCard(updated);
    }
    if (!c.leadThreadId) return yield* Model.invalid("任务还没有主控会话。");
    if (rework) yield* prepareRework(c);
    if (!answer && !rework && kind !== "comment" && kind !== "adopt")
      return yield* Model.invalid("Unsupported action");
    const option = c.ask?.options.find((o) => o.id === input.optionId);
    const version = c.ask?.demoVersions?.find((v) => v.versionId === input.versionId);
    if (answer && ((input.optionId && !option) || (input.versionId && !version)))
      return yield* Model.invalid("Invalid answer");
    if (answer && version && c.ask?.gate === "pick") {
      if (!io.adopt) return yield* error("unavailable", "暂时无法采用稿件。");
      const latest = io.versions
        ? (yield* io.versions(c.leadThreadId, c.id)).find(
            (v) =>
              v.versionId === version.versionId ||
              (version.draftNumber !== undefined && v.draftNumber === version.draftNumber),
          )
        : version;
      if (!latest) return yield* Model.invalid("这份稿件已移出面板。");
      yield* io.adopt(
        {
          threadId: c.leadThreadId,
          requestId: key,
          versionId: latest.versionId,
          ...(input.text ? { text: input.text } : {}),
        },
        { by, source: input.source, messages: input.messages, grants: input.grants },
      );
      return Model.toCard(yield* store.get(c.id));
    }
    const text =
      input.text ??
      version?.label ??
      option?.label ??
      (input.optionId === "hold" && c.ask?.gate === "ship"
        ? "先不上线"
        : input.optionId
          ? reply[input.optionId]
          : undefined);
    if (!text) return yield* Model.invalid("Missing reply");
    const stopMembers: string[] = [];
    const halts = answer && (input.optionId === "stop" || input.optionId === "reject");
    const roles = halts
      ? c.roles.map((role) => {
          if (role.state !== "running") return role;
          if (role.taskId) stopMembers.push(role.taskId);
          return { ...role, state: "stopped" as const };
        })
      : kind === "adopt"
        ? c.roles.map((role) => {
            const matches = (author: Designer) =>
              (!!author.taskId && author.taskId === role.taskId) ||
              (!!author.authorId && author.authorId === role.threadId);
            if (input.selected && matches(input.selected)) return Struct.omit(role, ["notPicked"]);
            if (!input.rejected?.some(matches)) return role;
            const stop = role.state === "running" && role.taskId;
            if (stop) stopMembers.push(stop);
            return {
              ...role,
              notPicked: true as const,
              state: stop ? ("stopped" as const) : role.state,
            };
          })
        : undefined;
    const source =
      input.source ??
      (answer && by === "user"
        ? {
            environmentId: io.environmentId,
            threadId: c.leadThreadId,
            messageId: MessageId.make("answer:" + key),
            createdAt: at,
            text,
            attachments: [],
          }
        : undefined);
    const messages = input.messages ?? (source ? [source] : []);
    const delay = rework && (c.stage === "done" || c.ask?.gate === "check");
    const body: Message = {
      id: kind + ":" + key,
      user: by === "user",
      threadId: c.leadThreadId,
      text:
        "#" +
        c.number +
        " " +
        (by === "agent" ? "Super Agent 代答：" : rework ? "返工：" : "") +
        text +
        (input.quote ? "\n用户原话：「" + input.quote + "」" : ""),
      ...(answer && c.meta?.runtime && c.meta.runtime.requestId === input.askId
        ? {
            text: by === "agent" ? "#" + c.number + " Super Agent 代答：" + text : text,
            runtime: c.meta.runtime,
            ...(input.optionId ? { decision: input.optionId } : {}),
          }
        : {}),
      ...(messages.length ? { attachments: messages.flatMap((m) => m.attachments) } : {}),
    };
    const d = { id, target: "message", body, ...(delay ? { notBefore: addSeconds(at, 15) } : {}) };
    const updated = yield* store.change(
      { kind: "apply-" + kind, by, applying: key, input: edit, delivery: d },
      (s) => {
        const repick = kind === "adopt" && s.ask?.gate !== "pick";
        const picks =
          version || kind === "adopt"
            ? [
                ...s.picks,
                {
                  question: repick ? s.title : (s.ask?.question ?? s.title),
                  chosen: version?.label ?? input.chosen ?? text.slice(0, 60),
                  ...(input.versionId ? { versionId: input.versionId } : {}),
                  versions: s.ask?.demoVersions ?? [],
                  at,
                },
              ]
            : s.picks;
        // An adoption only answers a pick. It grants no other pending approval.
        if (repick) return { ...s, roles: roles ?? s.roles, picks };
        const cleared = Struct.omit(s, ["undelivered", "reason"]);
        const change: Model.State = {
          ...cleared,
          ...(roles ? { roles } : {}),
          picks,
          ...(messages.length
            ? { meta: { ...s.meta, sources: Model.sources(s.meta?.sources, messages) } }
            : {}),
        };
        if (answer && s.ask?.gate === "error" && input.optionId === "retry") {
          const retry =
            change.meta?.retry?.filter((r) => "failure:" + r.eventId !== s.ask?.id) ?? [];
          return {
            ...change,
            ask: null,
            meta: { ...Struct.omit(change.meta ?? {}, ["wake"]), retry },
          };
        }
        if (rework) {
          const next = Model.rework(change, at);
          return delay ? Model.withUndo(s, next, at, id) : next;
        }
        if (answer || kind === "adopt") {
          // Of two options the lead worded itself, the one that is not consent is a no.
          const refused =
            !!option &&
            !!s.ask?.agree &&
            s.ask.options.length === 2 &&
            input.optionId !== s.ask.agree;
          if (
            (s.ask?.gate === "ship" && (input.optionId === "hold" || refused)) ||
            (input.optionId === "reject" &&
              s.ask?.gate === "approve" &&
              Model.currentStep(s.steps)?.gate === "ship")
          )
            return Model.holdShip(change, at);
          if (input.optionId === "reject" || input.optionId === "stop")
            return {
              ...change,
              ask: null,
              stage: "waiting",
              waiting: { reason: "paused", autoStart: false },
            };
          const approved = s.ask?.gate;
          const gate =
            approved === "plan" ||
            approved === "pick" ||
            approved === "check" ||
            approved === "ship"
              ? approved
              : undefined;
          const agrees =
            kind === "adopt" ||
            !!version ||
            (approved === "pick" && !!option) ||
            input.optionId === "accept" ||
            input.optionId === "ship" ||
            !!(s.ask?.agree && input.optionId === s.ask.agree);
          const resolved: Model.State = {
            ...change,
            stage: "active",
            waiting: null,
            ask: null,
            unread: false,
            qa:
              gate === "check" && s.qa?.verdict === "needsUser"
                ? agrees && by === "user"
                  ? { ...s.qa, verdict: "passed" }
                  : null
                : change.qa,
          };
          if (gate && !agrees && by === "user" && !input.grants?.some((g) => g.gate === gate)) {
            // Earlier consent ends here. The lead judges this message and may still quote it.
            const said = source?.messageId.startsWith("answer:") ? undefined : source?.createdAt;
            const cutoff = said && said < at ? addSeconds(said, -0.001) : at;
            return Model.setAsk(resolved, { gate }, true, cutoff, true);
          }
          const grants =
            gate &&
            agrees &&
            by === "user" &&
            !s.grants.some((g) => g.gate === gate && g.scope === "standing")
              ? [
                  ...s.grants.filter((g) => g.gate !== gate),
                  {
                    gate,
                    quote: source?.text.slice(0, 6000) || text,
                    ...(source
                      ? { source: Struct.omit(source, ["attachments", "text", "createdAt"]) }
                      : {}),
                    scope: "once" as const,
                    heads: Model.currentHeads(s),
                    at,
                  },
                ]
              : s.grants;
          return { ...resolved, grants };
        }
        return change;
      },
    );
    yield* schedule(d);
    // Turned down on the card, the lead would go on and ask for the next thing out of sight.
    const turnedDown =
      input.optionId === "reject" && !!body.runtime && updated.waiting?.reason === "paused";
    const turn = turnedDown ? yield* leadRun(c) : undefined;
    const interrupt = !!turn && turn.runId !== null && turn.owned;
    if (stopMembers.length || interrupt)
      yield* io
        .stop(updated, stopMembers, interrupt, id, turn?.runId ?? undefined)
        .pipe(
          Effect.catch((cause) => Effect.logWarning("Could not stop task card members", cause)),
        );
    return Model.toCard(yield* settlePending(updated));
  });

  const withdraw = Effect.fn("TaskCardActions.withdraw")(function* (
    c: Model.State,
    recordId: string,
    requestId: string,
    original: Origin | undefined,
    text: string,
    sent: boolean,
  ) {
    const ids = new Set(
      (original?.messages ?? (original?.source ? [original.source] : [])).map((m) => m.messageId),
    );
    if (ids.size || Object.values(c.meta?.decisionRecords ?? {}).includes(recordId)) {
      const from = (g: Model.State["grants"][number]) => g.source && ids.has(g.source.messageId);
      const revoked = c.grants.filter(from).map((g) => g.gate);
      if (revoked.includes("merge") && io.cancelMerge) yield* io.cancelMerge(c);
      yield* store.change(
        { kind: "withdraw", input: { id: c.id, expectedRevision: c.revision } },
        (s, at) => {
          let next: Model.State = {
            ...s,
            meta: {
              ...s.meta,
              sources: (s.meta?.sources ?? []).filter((m) => !ids.has(m.messageId)),
            },
          };
          for (const gate of revoked) {
            const pinned = Model.setAsk(next, { gate }, true, at, true);
            if (Model.isError(pinned)) return pinned;
            next = pinned;
          }
          return Model.retractDecisions(next, recordId);
        },
      );
    }
    if (!(yield* store.cancel("forward:" + recordId)) && sent)
      yield* forward(c, "withdraw:" + requestId, "刚才那句作废：" + text, {
        user: true,
      });
  });
  const record = Effect.fn("TaskCardActions.record")(function* (op: Store.Operation) {
    const { threadId, recordId, action } = op.input as {
      threadId: ThreadId;
      recordId: string;
      action:
        | { kind: "sent"; cards: readonly TaskCardRef[] }
        | { kind: "choose" | "withdraw" | "resend" | "move"; card?: TaskCardRef | null };
    };
    if (!io.readRecord) return yield* Model.invalid("Missing timeline record");
    const row = yield* io.readRecord(threadId, recordId);
    if (row.threadId !== threadId) return yield* error("forbidden", "Wrong thread");
    const body = row.body;
    if (action.kind === "sent") {
      const matches = (ref: TaskCardRef) => (c: TaskCardRef) =>
        c.id === ref.id && c.environmentId === ref.environmentId;
      if (
        body.kind !== "cards" ||
        !action.cards.length ||
        !action.cards.every((ref) => body.cards.some(matches(ref)))
      )
        return yield* Model.invalid("请只选择原条目中已派出的任务卡。");
      const cards = body.cards.filter((c) => action.cards.some(matches(c)));
      const sent: TaskCardRecord = {
        threadId,
        recordId: "sent:" + canonicalJsonDigest(op.requestId),
        revision: 1,
        body: { kind: "cards", cards, sent: "click" },
      };
      yield* publish(sent);
      return sent;
    }
    const next = { ...Struct.omit(row, ["deliveryError"]), revision: row.revision + 1 };
    const remote = (request: RemoteRecord) =>
      (
        io.remoteRecord?.(request) ?? Effect.fail(error("unavailable", "Remote card unavailable"))
      ).pipe(
        Effect.catch((e) =>
          Effect.gen(function* () {
            if (e.code !== "unreachable" && e.code !== "unavailable" && e.code !== "undelivered")
              return yield* e;
            yield* publish({ ...next, deliveryError: request.kind });
            // Leave retries to the button instead of replaying this click on the next server start.
            return yield* error("undelivered", e.detail);
          }),
        ),
      );
    if (body.kind === "forward" && body.state === "withdrawn" && action.kind === "withdraw")
      return row;
    if (body.kind === "choose" && action.kind === "choose" && !body.picked) {
      const selected = body.cards.find(
        (c) => c.id === action.card?.id && c.environmentId === action.card.environmentId,
      );
      if ((action.card && !selected) || (!action.card && !body.allowNew))
        return yield* Model.invalid("Invalid choice");
      const pick = action.card?.id ?? "new";
      const messages = body.messageIds?.length
        ? (yield* io.origin(threadId, body.messageIds)).messages
        : [];
      const source = body.tell ? Model.tellSource(messages, body.tell) : undefined;
      if (Model.isError(source)) return yield* source;
      const onPeer = selected && selected.environmentId !== io.environmentId;
      if (onPeer)
        yield* remote({
          kind: "choose",
          threadId,
          recordId,
          card: selected,
          messages,
          ...(body.tell ? { tell: body.tell } : {}),
        });
      const key = "choice:" + op.requestId;
      if (selected && body.tell) {
        // The row says whether the words arrived and offers to send them again.
        if (!onPeer)
          yield* passOn(
            { forward, show, recordCard },
            threadId,
            key,
            yield* store.get(pick),
            body.tell,
            { source, messages },
          );
      } else
        yield* io.send({
          id: key,
          threadId,
          text: selected
            ? "用户选了 #" + selected.number
            : "用户选了「新的一件」。请按这句建卡，说不清就先记成想法：" +
              (body.tell ?? body.question),
          system: true,
        });
      next.body = { ...body, picked: pick };
    } else if (body.kind === "forward" && action.kind !== "choose") {
      if (body.card.environmentId !== io.environmentId) {
        if (action.kind !== "withdraw")
          return yield* error("unreachable", "Remote card unavailable");
        yield* remote({ kind: "withdraw", threadId, recordId, card: body.card });
        next.body = { ...body, state: "withdrawn" };
        yield* publish(next);
        return next;
      }
      if (action.card && action.card.environmentId !== io.environmentId)
        return yield* error("unreachable", "Remote card unavailable");
      const c = yield* store.get(body.card.id);
      const original = yield* store.forwarded(recordId);
      const target = action.card ? yield* store.get(action.card.id) : c;
      if (action.kind !== "withdraw") {
        if (!target.leadThreadId) return yield* Model.invalid("目标任务尚未派出。");
        // The transfer log expires. Move what is still on the source card, without its local ids.
        const attached = c.decisions?.filter((d) => c.meta?.decisionRecords?.[d.id] === recordId);
        const decided =
          target.id !== c.id
            ? (attached?.length ? attached : original?.decided)?.map(({ text }) => ({ text }))
            : body.state === "withdrawn"
              ? original?.decided
              : undefined;
        yield* forward(target, "move:" + op.requestId, body.text, {
          ...original,
          recordId,
          decided,
        });
      }
      if (body.state === "undelivered") yield* store.ack("forward:" + recordId);
      if (action.kind !== "resend" && (action.kind === "withdraw" || target.id !== c.id)) {
        yield* withdraw(c, recordId, op.requestId, original, body.text, body.state === "sent");
      }
      next.body =
        action.kind === "withdraw"
          ? { ...body, state: "withdrawn" }
          : { ...body, state: "sent", card: recordCard(target) };
    } else return yield* Model.invalid("Record action expired");
    yield* publish(next);
    return next;
  });
  const adopt = Effect.fn("TaskCardActions.adopt")(
    function* ({
      taskCardId,
      threadId,
      adoption,
      message,
      draftNumber,
      selected,
      rejected,
      by,
      source,
      messages,
      grants,
    }: Selection & {
      draftNumber?: number;
      selected?: Designer;
      rejected?: readonly Designer[];
      taskCardId: string;
      threadId: ThreadId;
      adoption: { requestId: string; versionId: string; slot: number };
      message: string;
    }) {
      const c = yield* store.get(taskCardId);
      if (c.leadThreadId !== threadId)
        return yield* Model.invalid("这份稿件不属于该任务卡的主控会话。");
      yield* execute({
        kind: "adopt",
        by: by ?? "user",
        requestId: "demo:" + adoption.requestId,
        cardId: c.id,
        input: {
          source,
          messages,
          grants,
          text: c.ask?.gate === "pick" ? message : message.replace(/^采用第 /, "改为采用第 "),
          versionId: adoption.versionId,
          chosen: draftNumber ? `第 ${draftNumber} 稿` : String(adoption.slot),
          selected,
          rejected,
        },
      });
    },
    Effect.mapError((e) => new VibeBossError({ detail: e.detail })),
  );
  const choice = Effect.fn("TaskCardActions.choice")(function* (
    threadId: ThreadId,
    cardId?: string,
  ) {
    const card = cardId ? yield* store.get(cardId) : undefined;
    yield* publish(
      {
        threadId,
        recordId: "want:" + threadId,
        // A card can still be made after declining one.
        revision: card ? 3 : 2,
        body: {
          kind: "wantCard",
          state: card ? "carded" : "declined",
          ...(card ? { card: recordCard(card) } : {}),
        },
      },
      cardId,
    );
  });
  const reconcile = Effect.fn("TaskCardActions.reconcile")(function* (c: Model.State) {
    if (c.stage !== "active" && c.stage !== "waiting") return;
    yield* scheduleAsk(c);
    if (!io.activity || !c.leadThreadId) return;
    const ids = c.roles.flatMap((r) => (r.taskId && r.state === "running" ? [r.taskId] : []));
    const { running, workers } = yield* io.activity(c.leadThreadId, ids);
    const roles = c.roles.map((r) => {
      if (!r.taskId || r.state !== "running") return r;
      const state = workers.get(r.taskId) ?? "stopped";
      return state === r.state ? r : { ...r, state };
    });
    if (c.lead?.running === running && roles.every((r, i) => r === c.roles[i])) return;
    const updated = yield* store.change(
      { kind: "role", input: { id: c.id, expectedRevision: c.revision } },
      (s, at) => Model.completeIfReady({ ...s, lead: { ...s.lead, running }, roles }, at),
    );
    if (updated.stage === "done") yield* notify(updated);
  });
  const recover = Effect.fn("TaskCardActions.recover")(function* (
    pending: Effect.Success<ReturnType<Store.Store["recover"]>>,
  ) {
    for (const d of pending.deliveries) {
      if (d.target === "file") {
        if (io.recoverFile) yield* io.recoverFile(d.id).pipe(Effect.catchCause(Effect.logWarning));
        continue;
      }
      yield* schedule(d).pipe(Effect.catchCause(Effect.logWarning));
    }
    for (const op of pending.operations) {
      if (op.kind === "notify") {
        yield* store.complete(op.requestId, true);
        continue;
      }
      const work: Result<unknown> = op.kind === "record" ? record(op) : execute(op);
      yield* work.pipe(
        Effect.flatMap((result) => store.complete(op.requestId, result)),
        Effect.catch((e) =>
          e.code === "unreachable" ? Effect.void : store.complete(op.requestId, null, e),
        ),
        Effect.catchCause(Effect.logWarning),
      );
    }
    for (const card of yield* store.list(undefined))
      yield* settlePending(card).pipe(
        Effect.flatMap(reconcile),
        Effect.catchCause(Effect.logWarning),
      );
  });
  return {
    nativeQuestion,
    settlePending,
    versions: io.versions,
    cancelMerge: (c: Model.State) => io.cancelMerge?.(c) ?? Effect.void,
    settleThread: (threadId: ThreadId, settled: boolean) =>
      io.settleThread?.(threadId, settled) ?? Effect.void,
    scheduleAsk,
    card: execute,
    choice,
    record,
    withdraw,
    recover,
    dispatch,
    forward,
    notify,
    notice: (cardId: string, message: Message) =>
      queueNotice(cardId, message).pipe(Effect.andThen(delivery(message.id))),
    show,
    recordCard,
    adopt,
    delivery,
  };
});
export type Actions = Effect.Success<ReturnType<typeof make>>;

type Rows = {
  forward: (
    c: Model.State,
    id: string,
    text: string,
    original: Origin & { rework?: boolean | undefined },
  ) => Result<Model.State>;
  show: (
    threadId: ThreadId,
    recordId: string,
    body: TaskCardRecord["body"],
    cardId: string,
  ) => Result<void>;
  recordCard: (c: Model.State) => Extract<TaskCardRecord["body"], { kind: "forward" }>["card"];
};
/** Forwards words and leaves a row that can take them back. The row's id is their key. */
export const passOn = Effect.fn("TaskCardActions.passOn")(function* (
  { forward, show, recordCard }: Rows,
  threadId: ThreadId,
  key: string,
  c: Model.State,
  text: string,
  original: Origin & { rework?: boolean | undefined },
) {
  const result = yield* Effect.result(
    forward(c, "forward:" + key, text, { ...original, recordId: key }),
  );
  const state = result._tag === "Success" ? "sent" : "undelivered";
  yield* show(threadId, key, { kind: "forward", card: recordCard(c), text, state }, c.id);
  return result;
});
