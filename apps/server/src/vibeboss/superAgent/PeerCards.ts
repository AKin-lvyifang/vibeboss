import {
  EnvironmentId,
  IsoDateTime,
  PositiveInt,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import {
  TaskCardError,
  TaskCardId,
  TaskCardOpenInput,
  TaskCardReadInput,
  TaskCardUpdateInput,
  TaskCardToolResult,
  TaskCardSummary,
  TaskCardUserMessageRef,
} from "@t3tools/contracts/vibebossTaskCards";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Memory from "../ProjectMemoryRead.ts";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as Struct from "effect/Struct";
import { PendingUploadOwners } from "../../assets/PendingUploadOwners.ts";
import { deletePendingAttachment } from "../../assets/AttachmentUpload.ts";
import { ServerConfig } from "../../config.ts";
import * as Claims from "../../orchestration-v2/AttachmentClaims.ts";
import type { ThreadHandoff } from "../../peer/handoff/ThreadHandoff.ts";
import { DocumentText } from "../../provider/DocumentText.ts";
import { json } from "../SyncStore.ts";
import { error, type Result, type Ports, type Actions } from "../taskCards/TaskCardActions.ts";
import * as Model from "../taskCards/TaskCardModel.ts";
import * as Tools from "../taskCards/TaskCardTools.ts";
import { projectId, threadId } from "./Identity.ts";
import * as AutoStart from "./AutoStart.ts";
import type * as Replica from "./Replica.ts";

const Command = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("open"), input: TaskCardOpenInput }),
  Schema.Struct({ kind: Schema.Literal("read"), input: TaskCardReadInput }),
  Schema.Struct({ kind: Schema.Literal("update"), input: TaskCardUpdateInput }),
]);
type Command = typeof Command.Type;
const envelope = {
  from: EnvironmentId,
  to: EnvironmentId,
  epoch: PositiveInt,
  key: TrimmedNonEmptyString,
  fingerprint: TrimmedNonEmptyString,
};
const decodeSummary = Schema.decodeUnknownEffect(AutoStart.Summary);
const decodeStarted = Schema.decodeUnknownEffect(Schema.Boolean);
const autoEnvelope = Struct.omit(envelope, ["fingerprint"]);
const MemoryRequest = Schema.Struct({
  action: Schema.Literal("memoryRead"),
  ...autoEnvelope,
  project: TrimmedNonEmptyString,
  input: Memory.ReadInput,
  proxy: Schema.Boolean,
});
const decodeMemory = Schema.decodeUnknownEffect(Schema.Union([Memory.ReadPage, TaskCardError]));
export const Request = Schema.Union([
  MemoryRequest,
  Schema.Struct({ action: Schema.Literal("cardAutoList"), ...autoEnvelope }),
  Schema.Struct({
    action: Schema.Literal("cardAuto"),
    ...autoEnvelope,
    id: TrimmedNonEmptyString,
    when: AutoStart.LocalMinute,
  }),
  Schema.Struct({ action: Schema.Literal("cardWithdraw"), ...autoEnvelope, id: TaskCardId }),
  Schema.Struct({ action: Schema.Literal("cardReceipt"), ...envelope }),
  Schema.Struct({
    action: Schema.Literal("cardRun"),
    ...envelope,
    command: Command,
    sources: Schema.Array(
      Schema.Struct({
        ...TaskCardUserMessageRef.fields,
        createdAt: Schema.optionalKey(IsoDateTime),
        text: Schema.String,
        attachments: Schema.Array(ChatAttachment),
      }),
    ),
  }),
]);
type Request = typeof Request.Type;
const PeerResult = Schema.Struct({
  ...TaskCardToolResult.fields,
  refs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        environmentId: EnvironmentId,
        ...Struct.pick(TaskCardSummary.fields, ["id", "number", "title", "kind", "size"]),
      }),
    ),
  ),
  dispatched: Schema.optionalKey(Schema.Literal(true)),
});
const storedResult = Schema.decodeEffect(Schema.fromJsonString(PeerResult));
const decode = Schema.decodeUnknownEffect(Schema.Union([Schema.Null, PeerResult, TaskCardError]));
type Summaries = NonNullable<TaskCardToolResult["summaries"]>;
const decodeWithdrawal = Schema.decodeUnknownEffect(
  Schema.Union([Schema.Literal(true), TaskCardError]),
);
export interface Bridge {
  record: NonNullable<Ports["remoteRecord"]>;
  run: (p: Tools.Caller, command: Command) => Result<TaskCardToolResult>;
  list: (
    p: Tools.Caller,
    i: TaskCardReadInput,
    local: TaskCardToolResult,
  ) => Result<TaskCardToolResult>;
  readMemory: (
    p: Tools.Caller,
    to: EnvironmentId,
    project: string,
    input: typeof Memory.ReadInput.Type,
    proxy: boolean,
  ) => Result<typeof Memory.ReadPage.Type>;
}
export type LocalTools = { io: Ports; executor: Actions };
type Upload = ThreadHandoff["Service"]["uploadCard"];
const unavailable = () => error("unavailable", "任务卡服务不可用。");
const refused = () => error("forbidden", "仅允许当前主机上的 Super Agent 操作关联电脑的任务卡。");
const failed = (e: unknown) => (Model.isError(e) ? e : error("failed", String(e)));
const uuid = Effect.flatMap(SecureRandom.SecureRandom, (r) => r.uuidV4()).pipe(
  Effect.provide(SecureRandom.layerWebCrypto),
);
const keyOf = (from: EnvironmentId, kind: Command["kind"], id: string) =>
  "peer:" + canonicalJsonDigest([from, kind, id]);
const caller: Tools.Caller = {
  threadId,
  projectId,
  role: "super",
  title: "Super Agent",
  remote: true,
};

export const make = Effect.fn("PeerCards.make")(function* (
  host: Replica.Local,
  tools: LocalTools | undefined,
  upload: Upload,
  copies: (id?: EnvironmentId) => Result<readonly Replica.Replica[]>,
  connect: (id: EnvironmentId) => Result<(request: Request) => Result<unknown>>,
  copy: Effect.Success<ReturnType<typeof Replica.make>>["copy"],
  linked: Result<readonly { environmentId: EnvironmentId; label: string }[]>,
) {
  const self = host.local.environmentId;
  const sql = yield* SqlClient.SqlClient;
  const owners = yield* Effect.serviceOption(PendingUploadOwners);
  const files = yield* Effect.context<
    ServerConfig | FileSystem.FileSystem | Path.Path | DocumentText
  >();
  const locks = KeyedLock.makeUnsafe<string>();
  const receipt = Effect.fn("PeerCards.receipt")(function* (key: string, fingerprint: string) {
    const [old] = yield* sql<{
      fingerprint: string;
      result: string;
    }>`SELECT fingerprint,result FROM vibeboss_task_card_log WHERE kind='peer' AND request_id=${key}`;
    if (!old) return null;
    if (old.fingerprint !== fingerprint)
      return yield* error("conflict", "同一请求编号的内容已变化。");
    return yield* storedResult(old.result);
  }, Effect.mapError(failed));
  const claim = Effect.fn("PeerCards.claim")(function* (
    sources: readonly Model.Source[],
    session: string,
  ) {
    const attachments = sources.flatMap((m) => m.attachments);
    if (!attachments.length) return { messages: sources, undo: Effect.void, commit: Effect.void };
    if (
      owners._tag === "None" ||
      attachments.some(
        (file) =>
          !Claims.attachmentIsPendingUpload(file) ||
          !owners.value.owns(file.id, "client:" + session),
      )
    )
      return yield* error("forbidden", "附件不属于此次关联，未派出任务。");
    const claimed = yield* Claims.claimPendingAttachments({ threadId, attachments });
    let index = 0;
    const messages = sources.map((m) => ({
      ...m,
      attachments: m.attachments.map(() => claimed.attachments[index++]!),
    }));
    return {
      messages,
      undo: Claims.releaseClaimedAttachments(claimed.claimedPaths),
      commit: Effect.forEach(
        attachments,
        (file) =>
          deletePendingAttachment(file.id).pipe(
            Effect.ignore,
            Effect.andThen(owners.value.forget(file.id)),
          ),
        { discard: true },
      ),
    };
  }, Effect.mapError(failed));
  const handle = Effect.fn("PeerCards.handle")(function* (r: Request, session: string) {
    if (!tools) return yield* unavailable();
    const state = yield* host.agent.state;
    if (
      state.host?.environmentId !== r.from ||
      state.host.epoch !== r.epoch ||
      state.handover?.phase === "preparing"
    )
      return yield* refused();
    if (r.action === "memoryRead") {
      const projects = (yield* host.visible).filter(
        (p) => p.id === r.project || p.title === r.project,
      );
      if (projects.length !== 1)
        return yield* error("not_found", "没有找到唯一的项目，请用 t3_project_list 查编号。");
      return yield* Memory.read(projects[0]!.workspaceRoot, r.input, r.proxy).pipe(
        Effect.mapError((e) => error("failed", e.detail)),
      );
    }
    if (r.action === "cardAutoList" || r.action === "cardAuto") {
      const snapshot = (yield* copy(r.from))?.snapshot;
      if (state.hostUncertain || !snapshot?.autoStart.enabled || snapshot.host.epoch !== r.epoch)
        return yield* refused();
      if (r.action === "cardAutoList") return AutoStart.summary(yield* host.store.list(undefined));
      if (r.key !== AutoStart.key(r.id, r.when)) return yield* refused();
      return yield* AutoStart.launch(host, tools.executor, snapshot.autoStart, r.id, r.when);
    }
    if (r.action === "cardWithdraw") {
      const original = yield* host.store.forwarded(r.key);
      if (
        !original ||
        original.id !== r.id ||
        original.source?.environmentId !== r.from ||
        original.source.threadId !== threadId
      )
        return yield* refused();
      const id = "withdraw:" + r.key;
      if (yield* host.store.receipt("apply:" + id)) yield* tools.executor.delivery(id);
      else
        yield* tools.executor.withdraw(
          yield* host.store.get(r.id),
          r.key,
          r.key,
          original,
          original.text,
          true,
        );
      return true;
    }
    const old = yield* receipt(r.key, r.fingerprint);
    if (old || r.action === "cardReceipt") return old;
    const { command, key, sources } = r;
    if (
      command.input.environmentId !== self ||
      canonicalJsonDigest(command) !== r.fingerprint ||
      sources.some((m) => m.environmentId !== r.from || m.threadId !== threadId)
    )
      return yield* refused();
    if (
      command.kind !== "read" &&
      (!command.input.clientRequestId ||
        key !== keyOf(r.from, command.kind, command.input.clientRequestId))
    )
      return yield* refused();
    if (command.kind === "update") {
      const { answer, card, tell } = command.input;
      if (!card || (tell && answer)) return yield* refused();
      const c =
        typeof card === "number" ? yield* host.store.byNumber(card) : yield* host.store.get(card);
      if (!c) return yield* error("not_found", "未找到这张任务卡。");
      if (answer) {
        if (
          !c.ask ||
          answer.askId !== c.ask.id ||
          (answer.option && !c.ask.options.some((o) => o.id === answer.option))
        )
          return yield* error("conflict", "问题或选项已失效，请重新查卡。");
        if (!answer.quote && ["merge", "ship", "approve"].includes(c.ask.gate))
          return yield* error("forbidden", "此操作需要用户本人明确同意。");
      }
    }
    const assets = yield* claim(sources, session);
    // The card and lead live here. The timeline belongs to the calling host.
    const remote = Tools.make(
      host.store,
      { ...tools.executor, show: () => Effect.void },
      { ...tools.io, origin: () => Effect.succeed({ messages: assets.messages }) },
    );
    const invoke = (): Result<TaskCardToolResult> => {
      switch (command.kind) {
        case "read":
          return remote.read(caller, Struct.omit(command.input, ["environmentId"]));
        case "open":
          return remote.open(caller, {
            ...Struct.omit(command.input, ["environmentId"]),
            clientRequestId: key,
          });
        case "update":
          return remote.update(caller, {
            ...Struct.omit(command.input, ["environmentId"]),
            clientRequestId: key,
          });
      }
    };
    const result = yield* invoke().pipe(
      Effect.tapError(() =>
        Effect.gen(function* () {
          const saved = yield* host.store.receipt(
            command.kind === "open" ? "open:" + threadId + ":" + key : "apply:forward:" + key,
          );
          if (!saved) yield* assets.undo;
        }),
      ),
    );
    if (result.similar) yield* assets.undo;
    yield* assets.commit;
    // A successful update can be just a forward. Only a dispatch receipt proves this request started work.
    const card = result.cards[0];
    const dispatched =
      command.kind === "update" &&
      command.input.send &&
      card?.leadThreadId &&
      (yield* sql`SELECT 1 FROM vibeboss_task_card_log WHERE kind='dispatch' AND request_id=${"apply:" + key} AND card_id=${card.id} AND state='done'`)
        .length &&
      !(yield* host.store.get(card.id)).undelivered;
    const label = yield* host.local.label;
    const output = {
      ...result,
      ...(result.summaries
        ? { summaries: result.summaries.map((item) => ({ ...item, label, environmentId: self })) }
        : {}),
      cards: result.cards.map((c) => ({ ...c, environmentId: self })),
      ...(dispatched ? { dispatched: true as const } : {}),
    };
    if (command.kind !== "read") {
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* sql`INSERT INTO vibeboss_task_card_log(kind,at,request_id,fingerprint,state,result,body) VALUES('peer',${at},${key},${r.fingerprint},'done',${json(output)},'{}')`;
    }
    return output;
  }, Effect.mapError(failed));
  const receive = (r: Request, session: string) =>
    locks
      .withLock(
        r.key,
        r.action === "cardAuto" ? host.admission(handle(r, session)) : handle(r, session),
      )
      .pipe(
        Effect.provide(files),
        Effect.catch((e) =>
          Effect.succeed({ _tag: "TaskCardError", code: e.code, detail: e.detail }),
        ),
      );
  const cached = Effect.fn("PeerCards.cached")(function* (
    i: TaskCardReadInput,
  ): Effect.fn.Return<Summaries, TaskCardError> {
    const ids = i.cards?.length ? i.cards : [i.card];
    return (yield* copies(i.environmentId)).flatMap((copy) =>
      copy.cards
        .filter((c) => ids.some((id) => id === c.id || id === c.number))
        .map(({ id, number, title, projectTitle, status, updatedAt }) => ({
          id,
          number,
          title,
          projectTitle,
          status,
          updatedAt,
          environmentId: copy.from,
          label: copy.label,
          receivedAt: copy.receivedAt ?? updatedAt,
        })),
    );
  });
  const runRequest = Effect.fn("PeerCards.run")(function* (
    p: Tools.Caller,
    input: Command,
    choice?: readonly Model.Source[],
  ) {
    if (!tools) return yield* unavailable();
    const state = yield* host.agent.state;
    const to = input.input.environmentId;
    if (
      p.role !== "super" ||
      p.threadId !== threadId ||
      state.host?.environmentId !== self ||
      state.threadId !== threadId ||
      state.handover?.phase === "preparing" ||
      !to ||
      to === self
    )
      return yield* refused();
    const id = input.kind === "read" ? yield* uuid : (input.input.clientRequestId ?? (yield* uuid));
    const command: Command =
      input.kind === "read"
        ? input
        : input.kind === "open"
          ? { kind: "open", input: { ...input.input, clientRequestId: id } }
          : { kind: "update", input: { ...input.input, clientRequestId: id } };
    const key = keyOf(self, command.kind, id);
    const base = {
      from: self,
      to,
      epoch: state.host.epoch,
      key,
      fingerprint: canonicalJsonDigest(command),
    };
    const request = Effect.gen(function* () {
      const post = yield* connect(to);
      const send = Effect.fn("PeerCards.send")(function* (body: Request) {
        const result = yield* post(body).pipe(
          Effect.flatMap(decode),
          Effect.mapError((e) =>
            error(
              "unreachable",
              body.action === "cardRun" && command.kind !== "read"
                ? "结果待确认，请用同一 clientRequestId 重试：" + id
                : String(e),
            ),
          ),
        );
        if (result && "_tag" in result) return yield* error(result.code, result.detail);
        return result;
      });
      if (command.kind !== "read") {
        const prior = yield* send({ ...base, action: "cardReceipt" });
        if (prior) return prior;
      }
      let messages: readonly Model.Source[] = [];
      if (command.kind !== "read") {
        const current =
          command.kind === "open"
            ? (yield* Tools.openSources(
                p,
                host.store,
                tools.io,
                yield* host.store.list(undefined, true),
              )).sources
            : (choice ?? (yield* tools.io.origin(threadId)).messages);
        const quoted = Tools.peerSources(current, command.input);
        if (!Array.isArray(quoted)) return yield* quoted;
        // An open may refer to a picture sent in an earlier turn.
        messages =
          command.kind === "open" || command.input.tell || command.input.answer ? current : quoted;
      }
      const attachments = messages.flatMap((m) => m.attachments);
      if (attachments.length && !upload)
        return yield* error("unavailable", "附件未能传输，未派出任务。");
      const staged =
        attachments.length && upload
          ? yield* upload(threadId, to, attachments).pipe(
              Effect.mapError((e) => error("undelivered", e.message)),
            )
          : null;
      let index = 0;
      const sources = staged
        ? messages.map((m) => ({
            ...m,
            attachments: m.attachments.map(() => staged.files[index++]!),
          }))
        : messages;
      const result = yield* send({ ...base, action: "cardRun", command, sources }).pipe(
        Effect.tapError((e) => (staged && e.code !== "unreachable" ? staged.discard : Effect.void)),
      );
      if (!result) return yield* unavailable();
      return result;
    });
    const result: typeof PeerResult.Type = yield* request.pipe(
      Effect.catch((e) =>
        Effect.gen(function* () {
          if (choice || command.kind !== "read" || e.code !== "unreachable") return yield* e;
          const summaries =
            command.input.card !== undefined || command.input.cards?.length
              ? yield* cached(command.input)
              : [];
          const first = summaries[0];
          return {
            cards: [],
            summaries,
            notice: first
              ? first.label + " 不在线，摘要接收时间 " + first.receivedAt
              : ((yield* copies(to))[0]?.label ?? to) + " 不在线，未查到该电脑的任务卡。",
          };
        }),
      ),
    );
    const refs =
      result.refs ??
      result.cards.map((c) => ({
        id: c.id,
        environmentId: to,
        number: c.number,
        title: c.title,
        size: c.size,
        kind: c.kind,
      }));
    if (refs.length) {
      if (command.kind === "open" && !result.similar) {
        yield* sql`INSERT OR IGNORE INTO vibeboss_task_card_log(kind,at,request_id,state,body)
          VALUES ('peerOpen',${result.cards[0]!.createdAt},${"opened:" + key},'done','{}')`;
      }
      if (command.kind === "open" || (command.kind === "read" && command.input.show)) {
        const body =
          command.kind === "read"
            ? yield* Tools.readRecordBody(command.input, refs, tools.io, threadId)
            : { kind: "cards" as const, cards: refs };
        yield* tools.executor.show(threadId, "peer:" + key, body);
      } else if (command.kind === "update" && command.input.tell) {
        yield* tools.executor.show(threadId, key, {
          kind: "forward",
          card: refs[0]!,
          state: "sent",
          text: command.input.tell,
        });
      }
      if (command.kind === "update" && command.input.send && result.dispatched) {
        yield* tools.executor.show(threadId, "peer:" + key, {
          kind: "cards",
          cards: refs,
          sent: "reply",
        });
      }
    }
    return { ...Struct.omit(result, ["dispatched", "refs"]), clientRequestId: id };
  }, Effect.mapError(failed));
  const run: Bridge["run"] = (p, command) => runRequest(p, command);
  const list: Bridge["list"] = Effect.fn("PeerCards.list")(function* (p, i, local) {
    const summaries = [...(local.summaries ?? [])];
    const notices = local.notice ? [local.notice] : [];
    for (const { environmentId, label } of yield* linked) {
      const page = yield* run(p, { kind: "read", input: { ...i, environmentId } }).pipe(
        Effect.result,
      );
      if (page._tag === "Failure") {
        notices.push(label + " 未查到任务卡，" + page.failure.detail);
        continue;
      }
      summaries.push(...(page.success.summaries ?? []));
      if (page.success.notice)
        notices.push(
          page.success.notice.startsWith(label + " ")
            ? page.success.notice
            : label + " " + page.success.notice,
        );
    }
    summaries.sort((a, b) =>
      (b.finishedAt ?? b.updatedAt).localeCompare(a.finishedAt ?? a.updatedAt),
    );
    return { ...local, summaries, ...(notices.length ? { notice: notices.join("\n") } : {}) };
  });
  const readMemory: Bridge["readMemory"] = Effect.fn("PeerCards.readMemory")(function* (
    p,
    to,
    project,
    input,
    proxy,
  ) {
    const state = yield* host.agent.state;
    if (
      p.role !== "super" ||
      p.threadId !== threadId ||
      state.threadId !== threadId ||
      state.host?.environmentId !== self ||
      state.handover?.phase === "preparing" ||
      to === self
    )
      return yield* refused();
    if (!project.trim()) return yield* Model.invalid("请指明另一台电脑上的项目。");
    const post = yield* connect(to);
    const result = yield* decodeMemory(
      yield* post({
        action: "memoryRead",
        from: self,
        to,
        epoch: state.host.epoch,
        key: yield* uuid,
        project,
        input,
        proxy,
      }),
    );
    if ("_tag" in result) return yield* error(result.code, result.detail);
    return result;
  }, Effect.mapError(failed));
  const record: Bridge["record"] = Effect.fn("PeerCards.record")(function* (op) {
    if (op.threadId !== threadId) return yield* refused();
    const { environmentId: to, id } = op.card;
    if (op.kind === "choose") {
      // Use the ordinary authenticated request, signed attachment upload and durable peer receipt.
      // The row, rather than a click UUID, identifies a retry after a lost response.
      const result = yield* runRequest(
        caller,
        op.tell
          ? {
              kind: "update",
              input: {
                environmentId: to,
                card: id,
                tell: op.tell,
                clientRequestId: "choice:" + op.recordId,
              },
            }
          : { kind: "read", input: { environmentId: to, card: id } },
        op.messages,
      );
      if (!result.cards.some((c) => c.id === id)) return yield* refused();
      return;
    }
    const state = yield* host.agent.state;
    if (
      state.host?.environmentId !== self ||
      state.threadId !== threadId ||
      state.handover?.phase === "preparing" ||
      to === self
    )
      return yield* refused();
    const post = yield* connect(to);
    const result = yield* decodeWithdrawal(
      yield* post({
        action: "cardWithdraw",
        from: self,
        to,
        epoch: state.host.epoch,
        key: op.recordId,
        id,
      }),
    );
    if (result !== true) return yield* error(result.code, result.detail);
  }, Effect.mapError(failed));
  // Only the hourly host check requests scheduling data. Ordinary card reads never launch tasks.
  const automatic = Effect.fn("PeerCards.automatic")(function* (to: EnvironmentId, epoch: number) {
    const post = yield* connect(to);
    const base = { from: self, to, epoch };
    const summary = yield* decodeSummary(
      yield* post({ ...base, action: "cardAutoList", key: "auto-list" }),
    );
    const launch = (id: string, when: string) =>
      post({ ...base, action: "cardAuto", key: AutoStart.key(id, when), id, when }).pipe(
        // A lost response can be retried on the same connection with the same durable key.
        Effect.retry({ times: 1, while: (e) => e.code === "unreachable" }),
        Effect.flatMap(decodeStarted),
        Effect.mapError(failed),
      );
    return { summary, launch } satisfies AutoStart.Owner;
  }, Effect.mapError(failed));
  return { run, record, list, readMemory, receive, automatic };
});
