import type { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import {
  DEFAULT_TASK_CARD_SETTINGS,
  TaskCardError,
  type TaskCardEvent,
  type TaskCardSettings,
  type TaskCardSettingsPatch,
  type TaskCardThreadState,
  type TaskCardSize,
} from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import * as SqlClient from "effect/sql/SqlClient";
import * as Prefs from "./TaskCardPreferences.ts";
import * as Model from "./TaskCardModel.ts";

type Body = { body: string };
type Seed = Omit<Model.Seed, "at" | "number">;
type Input = { id: string; clientRequestId?: string; expectedRevision?: number };
export type Delivery = { id: string; target: string; body: unknown; notBefore?: string };
export type Actor = "user" | "agent" | "server";
type Change<I extends Input> = {
  applying?: string;
  by?: Actor;
  verifiedQuote?: string;
  replanned?: boolean;
  kind: string;
  input: I;
  delivery?: Delivery;
  pending?: boolean;
};
export type Validate = (card: Model.State) => TaskCardError | undefined;
export type Operation = {
  by?: Actor;
  kind: string;
  requestId: string;
  cardId: string | null;
  input: unknown;
};
type Notification = {
  ids?: readonly string[];
  threadId?: ThreadId;
  level?: boolean;
  agent?: boolean;
};
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const parse = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const state = (r: Body) => parse(r.body) as Model.State;
const failure = (error: unknown) =>
  Model.isError(error) ? error : new TaskCardError({ code: "failed", detail: "任务卡读写失败。" });
const revisionChanged = "任务卡已更新，请刷新后重试。";
const conflict = () => new TaskCardError({ code: "conflict", detail: revisionChanged });
export const isRevisionConflict = (e: TaskCardError) =>
  e.code === "conflict" && e.detail === revisionChanged;
const missing = () => new TaskCardError({ code: "not_found", detail: "找不到任务卡。" });
const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
const toSummary = (s: Model.State) => Model.summary(Model.toCard(s));
// File, PR and worker refreshes can advance the revision during the undo window.
const matchesRevision = (card: Model.State, kind: string, revision: number) =>
  card.revision === revision ||
  (kind === "undo" && card.undo && card.undo.previous.revision + 1 === revision);
// An agent's own approval comes and goes inside the very call that carries the plan.
const planBasis = (s: Model.State) => ({
  ...Struct.omit(s, [
    "revision",
    "updatedAt",
    "unread",
    "undo",
    "lead",
    "pullRequests",
    "meta",
    "decisions",
  ]),
  ask: s.ask && s.ask.id === s.meta?.runtime?.requestId ? null : s.ask,
  // An answer already shows in the question it settles.
  sources: (s.meta?.sources ?? []).filter((m) => !m.messageId.startsWith("answer:")),
});
const visible = (s: Model.State) => !s.removed;

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<Notification>();
  const notify = (event: Notification) => PubSub.publish(changes, event);
  const transaction = <A, E>(effect: Effect.Effect<A, E>) =>
    sql.withTransaction(effect).pipe(Effect.mapError(failure));
  const read = Effect.fn("TaskCardStore.read")(function* (id: string, includeRemoved = false) {
    const [row] = yield* sql<Body>`SELECT body FROM vibeboss_task_cards WHERE id=${id}`;
    if (!row) return yield* missing();
    const card = state(row);
    if (!includeRemoved && card.removed) return yield* missing();
    return card;
  }, Effect.mapError(failure));

  const list = Effect.fn("TaskCardStore.list")(function* (
    threadId: ThreadId | undefined,
    includeSettled = false,
  ) {
    const rows = threadId
      ? yield* sql<Body>`SELECT body FROM vibeboss_task_cards WHERE id IN (SELECT card_id FROM vibeboss_task_card_threads WHERE thread_id=${threadId}) ORDER BY number DESC`
      : yield* sql<Body>`SELECT body FROM vibeboss_task_cards WHERE (${includeSettled ? 1 : 0}=1 OR settled_at IS NULL) ORDER BY updated_at DESC,number DESC`;
    return rows.map(state).filter(visible);
  }, Effect.mapError(failure));
  const owner = (taskId: string) =>
    sql<{
      id: string;
      step: string | null;
    }>`SELECT card_id AS id,step_id AS step FROM vibeboss_task_card_threads WHERE task_id=${taskId}`.pipe(
      Effect.map((rows) => rows[0]),
      Effect.mapError(failure),
    );
  // The host has no local card row for a task opened on a peer.
  const lastPeerOpen = sql<{
    at: string;
  }>`SELECT at FROM vibeboss_task_card_log WHERE kind='peerOpen' ORDER BY at DESC LIMIT 1`.pipe(
    Effect.map((rows) => rows[0]?.at),
    Effect.mapError(failure),
  );
  const lastNewPick = (threadId: ThreadId) =>
    sql<{ at: string }>`SELECT at FROM vibeboss_task_card_log WHERE kind='record'
      AND json_extract(body,'$.input.threadId')=${threadId}
      AND json_extract(body,'$.input.action.kind')='choose'
      AND json_extract(body,'$.input.action.card') IS NULL ORDER BY seq DESC LIMIT 1`.pipe(
      Effect.map((rows) => rows[0]?.at),
      Effect.mapError(failure),
    );
  // A click can answer the host's notification without creating a chat message.
  const lastButtonReply = sql<{ seq: number }>`SELECT l.seq FROM vibeboss_task_card_log l
    JOIN vibeboss_task_cards c ON l.card_id=c.id
    WHERE l.kind IN ('merging','apply-answer','apply-adopt') AND json_extract(l.body,'$.by')='user'
      AND json_extract(c.body,'$.followed')=1
    ORDER BY l.seq DESC LIMIT 1`.pipe(
    Effect.map((rows) => rows[0]?.seq),
    Effect.mapError(failure),
  );
  const settings = Effect.gen(function* () {
    const rows = yield* sql<
      Body & { scope: string }
    >`SELECT scope,body FROM vibeboss_task_card_prefs WHERE scope NOT LIKE 'thread:%' AND scope!=':sync' ORDER BY scope`;
    const global = rows.find((r) => r.scope === "*");
    const defaults = global ? (parse(global.body) as TaskCardSettings) : DEFAULT_TASK_CARD_SETTINGS;
    return {
      ...defaults,
      projects: rows
        .filter((r) => r.scope !== "*")
        .map((r) => parse(r.body) as TaskCardSettings["projects"][number]),
    };
  }).pipe(Effect.mapError(failure));
  const putPref = (scope: string, body: unknown) =>
    sql`INSERT INTO vibeboss_task_card_prefs(scope,body) VALUES(${scope},${json(body)}) ON CONFLICT(scope) DO UPDATE SET body=excluded.body`;
  const edits = Effect.gen(function* () {
    const [row] = yield* sql<Body>`SELECT body FROM vibeboss_task_card_prefs WHERE scope=':sync'`;
    return row ? yield* Prefs.decode(row.body) : [];
  }).pipe(Effect.mapError(failure));
  const mergeSettings = (changes: typeof Prefs.Edits.Type, self?: EnvironmentId) =>
    transaction(
      Effect.gen(function* () {
        const current = yield* settings;
        const merged = Prefs.merge(current, yield* edits, changes, self);
        if (!merged) return current;
        const { next } = merged;
        yield* putPref(":sync", merged.edits);
        yield* putPref("*", { ...next, projects: [] });
        yield* sql`DELETE FROM vibeboss_task_card_prefs WHERE scope NOT IN ('*',':sync') AND scope NOT LIKE 'thread:%'`;
        for (const project of next.projects) yield* putPref(project.projectId, project);
        return next;
      }),
    );
  const saveSettings = (patch: TaskCardSettingsPatch) =>
    now.pipe(
      Effect.flatMap((at) => mergeSettings([{ patch, at, writer: null }])),
      Effect.tap(() => notify({ ids: [] })),
    );

  const thread = Effect.fn("TaskCardStore.thread")(function* (threadId: ThreadId) {
    const rows = yield* sql<{
      id: string;
    }>`SELECT DISTINCT c.id FROM vibeboss_task_cards c JOIN vibeboss_task_card_threads t ON c.id=t.card_id WHERE t.thread_id=${threadId} AND json_extract(c.body,'$.startedAt') IS NOT NULL ORDER BY c.number`;
    const [pref] =
      yield* sql<Body>`SELECT body FROM vibeboss_task_card_prefs WHERE scope=${"thread:" + threadId}`;
    const choice: TaskCardThreadState["choice"] = rows.length
      ? "carded"
      : pref
        ? (parse(pref.body) as TaskCardThreadState).choice
        : "undecided";
    return { threadId, cardIds: rows.map((r) => r.id), choice };
  }, Effect.mapError(failure));

  const bindLead = Effect.fn("TaskCardStore.bindLead")(function* (card: Model.State) {
    const taskId = "lead:" + card.id;
    if (!card.leadThreadId) {
      yield* sql`DELETE FROM vibeboss_task_card_threads WHERE task_id=${taskId}`;
      return;
    }
    yield* sql`INSERT INTO vibeboss_task_card_threads(task_id,card_id,thread_id,role,created_at)
      VALUES(${taskId},${card.id},${card.leadThreadId},'lead',${card.updatedAt}) ON CONFLICT(task_id) DO UPDATE SET thread_id=excluded.thread_id`;
    yield* sql`DELETE FROM vibeboss_task_card_prefs WHERE scope=${"thread:" + card.leadThreadId}`;
  });
  const insert = Effect.fn("TaskCardStore.insert")(function* (seed: Seed, by: Actor = "server") {
    const [row] = yield* sql<{
      n: number;
    }>`SELECT COALESCE(MAX(number),0)+1 AS n FROM vibeboss_task_cards`;
    const card = Model.create({ ...seed, number: row?.n ?? 1, at: yield* now }, yield* settings);
    yield* sql`INSERT INTO vibeboss_task_cards(id,number,project_id,lead_thread_id,stage,settled_at,updated_at,revision,body)
      VALUES(${card.id},${card.number},${card.projectId},${card.leadThreadId},${card.stage},NULL,${card.updatedAt},1,${json(card)})`;
    const pending = card.leadThreadId
      ? ((yield* awaiting(card.leadThreadId))?.assignments ?? [])
      : [];
    if (card.leadThreadId) yield* bindLead(card);
    yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,state,body) VALUES(${card.id},${card.createdAt},'create','done',${json({ by })})`;
    if (pending.length) {
      const remote: Record<string, EnvironmentId> = {};
      for (const a of pending)
        if (a.role.taskId && a.environmentId) remote[a.role.taskId] = a.environmentId;
      return yield* write(
        card,
        { ...card, roles: pending.map((a) => a.role), meta: { ...card.meta, remote } },
        card.createdAt,
      );
    }
    return card;
  });
  const create = (seed: Seed, requestId?: string, by: Actor = "server") =>
    transaction(
      Effect.gen(function* () {
        if (!requestId) return yield* insert(seed, by);
        const fingerprint = canonicalJsonDigest({ kind: "open", seed: Struct.omit(seed, ["id"]) });
        const old = yield* previous(requestId, fingerprint);
        if (old) return parse(old.result!) as Model.State;
        const card = yield* insert(seed, by);
        yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,request_id,fingerprint,state,result,body)
        VALUES(${card.id},${card.createdAt},'open',${requestId},${fingerprint},'done',${json(card)},${json({ by })})`;
        return card;
      }),
    ).pipe(
      Effect.tap((card) =>
        notify({ ids: [card.id], ...(card.leadThreadId ? { threadId: card.leadThreadId } : {}) }),
      ),
    );
  type DeferredRole = {
    role: Model.State["roles"][number];
    environmentId?: EnvironmentId | undefined;
  };
  const awaiting = Effect.fn("TaskCardStore.awaiting")(function* (threadId: ThreadId) {
    const [row] =
      yield* sql<Body>`SELECT body FROM vibeboss_task_card_prefs WHERE scope=${"thread:" + threadId}`;
    return row
      ? (parse(row.body) as TaskCardThreadState & { assignments?: DeferredRole[] })
      : undefined;
  });
  const defer = (id: ThreadId, assignment: DeferredRole) =>
    transaction(
      Effect.gen(function* () {
        const pref = yield* awaiting(id);
        if (pref?.choice !== "asking" && pref?.choice !== "declined") return;
        const assignments = pref.assignments ?? [];
        if (!assignments.some((x) => x.role.taskId === assignment.role.taskId))
          yield* putPref("thread:" + id, { ...pref, assignments: [...assignments, assignment] });
      }),
    );
  const updateDeferred = (threadId: ThreadId, taskId: string, patch: Partial<Model.Member>) =>
    transaction(
      Effect.gen(function* () {
        const pref = yield* awaiting(threadId);
        const matching = pref?.assignments?.find((a) => a.role.taskId === taskId);
        if (matching && pref?.assignments)
          yield* putPref("thread:" + threadId, {
            ...pref,
            assignments: pref.assignments.map((a) =>
              a === matching ? { ...a, role: { ...a.role, ...patch } } : a,
            ),
          });
      }),
    );
  const choose = (threadId: ThreadId, choice: "asking" | "declined" | Seed) =>
    transaction(
      Effect.gen(function* () {
        const current = yield* thread(threadId);
        if (current.cardIds.length || (choice === "asking" && current.choice === "declined"))
          return current;
        if (typeof choice === "string")
          yield* putPref("thread:" + threadId, {
            ...(yield* awaiting(threadId)),
            ...current,
            choice,
          });
        else yield* insert({ ...choice, leadThreadId: threadId }, "user");
        return yield* thread(threadId);
      }),
    ).pipe(Effect.tap((result) => notify({ threadId, ids: result.cardIds })));

  const write = Effect.fn("TaskCardStore.write")(function* (
    old: Model.State,
    incoming: Model.State,
    at: string,
    change?: { applying?: string; verifiedQuote?: string; replanned?: boolean; by?: Actor },
  ) {
    let next = Model.normalize(incoming);
    if (
      old.autoStarted &&
      (next.stage !== "active" ||
        change?.replanned ||
        (next.steps !== old.steps &&
          next.steps.some(
            (step) =>
              step.state === "doing" ||
              step.state === "done" ||
              step.children?.some((child) => child.state === "doing" || child.state === "done"),
          )) ||
        (!old.steps.length && next.steps.length))
    )
      next = Struct.omit(next, ["autoStarted"]);
    if (next.meta?.automatic && (next.stage === "done" || next.stage === "dropped"))
      next = { ...next, meta: Struct.omit(next.meta, ["automatic"]) };
    if (Model.toCard(next).status !== Model.toCard(old).status)
      next = { ...next, meta: { ...next.meta, statusRevision: old.revision + 1 } };
    const draftChanged =
      old.stage === "draft" &&
      old.description !== next.description &&
      old.planVersion === next.planVersion;
    const card: Model.State = {
      ...next,
      ...(draftChanged
        ? {
            planVersion: old.planVersion + 1,
            changes: [
              ...next.changes,
              {
                added: [next.description.slice(0, 300).trimEnd()],
                removed: [old.description.slice(0, 300).trimEnd()],
                quote: change?.verifiedQuote ?? null,
                at,
              },
            ],
            qa: null,
            ask: null,
            grants: next.grants.filter((g) => g.scope === "standing" || !old.grants.includes(g)),
          }
        : {}),
      id: old.id,
      number: old.number,
      revision: old.revision + 1,
      updatedAt: at,
    };
    const planRevision = Equal.equals(planBasis(old), planBasis(card))
      ? (old.meta?.planRevision ?? old.revision)
      : undefined;
    if (planRevision !== card.meta?.planRevision)
      card.meta = {
        ...Struct.omit(card.meta ?? {}, ["planRevision"]),
        ...(planRevision === undefined ? {} : { planRevision }),
      };
    const updated =
      yield* sql`UPDATE vibeboss_task_cards SET project_id=${card.projectId},lead_thread_id=${card.leadThreadId},stage=${card.stage},
      settled_at=${card.settledAt},updated_at=${at},revision=${card.revision},body=${json(card)}
      WHERE id=${card.id} AND revision=${old.revision} RETURNING id`;
    if (!updated.length) return yield* conflict();
    if (old.leadThreadId !== card.leadThreadId) yield* bindLead(card);
    if (card.roles !== old.roles) {
      for (const [index, role] of card.roles.entries()) {
        if (!role.taskId || role === old.roles[index]) continue;
        const binding =
          yield* sql`INSERT INTO vibeboss_task_card_threads(task_id,card_id,thread_id,environment_id,step_id,role,ended_at,created_at)
          VALUES(${role.taskId},${card.id},${role.threadId ?? null},${card.meta?.remote?.[role.taskId] ?? null},${role.stepId ?? null},${role.name},${role.state === "running" ? null : at},${at})
          ON CONFLICT(task_id) DO UPDATE SET ended_at=excluded.ended_at, thread_id=COALESCE(excluded.thread_id,thread_id)
          WHERE card_id=excluded.card_id RETURNING task_id`;
        if (!binding.length) return yield* conflict();
      }
    }
    if (card.stage === "done" && old.stage !== "done") {
      yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,state,body) VALUES(${card.id},${at},'done','done',${json({ size: card.size, by: change?.by ?? "server" })})`;
    }
    if (
      change?.replanned ||
      (old.steps.length === 0 && card.steps.length > 0) ||
      (old.stage !== card.stage && ["waiting", "dropped", "idea"].includes(card.stage)) ||
      (old.ask?.gate === "merge" &&
        card.ask === null &&
        card.pullRequests.some((p) => p.state === "resolving" || p.state === "conflict")) ||
      card.planVersion !== old.planVersion ||
      old.provisional !== card.provisional ||
      old.size !== card.size
    ) {
      yield* sql`DELETE FROM vibeboss_task_card_outbox WHERE card_id=${card.id} AND id IN (
        SELECT json_extract(body,'$.deliveryId') FROM vibeboss_task_card_log WHERE card_id=${card.id}
        AND kind IN ('answer','merge','pullRequest') AND state='pending')`;
      yield* sql`UPDATE vibeboss_task_card_log SET state='failed',result=${json({ code: "conflict", detail: "方案已改，这次确认作废。" })}
        WHERE card_id=${old.id} AND kind IN ('answer','merge','pullRequest') AND state='pending' AND request_id<>${change?.applying ?? ""}`;
    }
    return card;
  });

  const previous = Effect.fn("TaskCardStore.previous")(function* (
    requestId: string,
    fingerprint: string,
  ) {
    const [row] = yield* sql<{
      fingerprint: string;
      state: string;
      result: string | null;
    }>`SELECT fingerprint,state,result FROM vibeboss_task_card_log WHERE request_id=${requestId}`;
    if (!row) return;
    if (row.fingerprint !== fingerprint)
      return yield* new TaskCardError({ code: "conflict", detail: "此请求编号已用于其他内容。" });
    if (row.state === "failed")
      return yield* new TaskCardError(parse(row.result!) as Pick<TaskCardError, "code" | "detail">);
    return row;
  });
  const enqueue = (
    cardId: string,
    d: Delivery,
    at: string,
  ) => sql`INSERT INTO vibeboss_task_card_outbox(id,card_id,target,body,not_before,created_at)
      VALUES(${d.id},${cardId},${d.target},${json(d.body)},${d.notBefore ?? at},${at})`;
  const change = <I extends Input>(
    cmd: Change<I>,
    apply: (card: Model.State, at: string) => Model.State | TaskCardError,
  ) => {
    const { input, kind, delivery } = cmd;
    const requestId = input.clientRequestId ?? null;
    const fingerprint = canonicalJsonDigest({ kind, input });
    return transaction(
      Effect.gen(function* () {
        if (cmd.pending && !requestId) return yield* Model.invalid("待执行操作缺少请求编号。");
        const receipt = requestId ? yield* previous(requestId, fingerprint) : undefined;
        if (receipt) return { card: parse(receipt.result!) as Model.State };
        const current = yield* read(input.id, kind === "restoreIdea");
        if (
          input.expectedRevision !== undefined &&
          !matchesRevision(current, kind, input.expectedRevision)
        )
          return yield* conflict();
        if (kind === "markRead" && !current.unread) return { card: current };
        const at = yield* now;
        const result = apply(current, at);
        if (Model.isError(result)) return yield* result;
        if (kind === "undo" && current.undo?.deliveryId) {
          const cancelled =
            yield* sql`DELETE FROM vibeboss_task_card_outbox WHERE id=${current.undo.deliveryId} AND attempts=0 RETURNING id`;
          if (!cancelled.length) return yield* Model.invalid("消息已发出，无法撤回。");
          yield* sql`UPDATE vibeboss_task_card_log SET state='failed',result=${json({ code: "conflict", detail: "操作已撤回。" })}
            WHERE card_id=${current.id} AND state='pending' AND json_extract(body,'$.deliveryId')=${current.undo.deliveryId}`;
        }
        const keepUndo =
          kind === "decide" ||
          kind === "follow" ||
          kind === "markRead" ||
          kind === "role" ||
          kind === "delivery" ||
          kind === "file" ||
          kind === "prSync";
        const next =
          !keepUndo && result.undo === current.undo ? Struct.omit(result, ["undo"]) : result;
        const card =
          kind === "forward" && result === current ? current : yield* write(current, next, at, cmd);
        if (kind !== "rework" && card.qa?.verdict === "failed" && card.qa !== current.qa)
          yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,state,body) VALUES(${card.id},${at},'rework','done',${json({ by: cmd.by ?? "server" })})`;
        yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,request_id,fingerprint,state,result,body)
        VALUES(${card.id},${at},${kind},${requestId},${fingerprint},${cmd.pending ? "pending" : "done"},${requestId ? json(card) : null},${json({ input, deliveryId: delivery?.id, by: cmd.by ?? "server" })})`;
        if (delivery) yield* enqueue(card.id, delivery, at);
        const event: Notification = {
          ids: [card.id],
          level: current.stage !== "done" && card.stage === "done",
          ...(card.leadThreadId && current.leadThreadId !== card.leadThreadId
            ? { threadId: card.leadThreadId }
            : {}),
        };
        return { card, event };
      }),
    ).pipe(
      Effect.tap((result) => ("event" in result ? notify(result.event) : Effect.void)),
      Effect.map((result) => result.card),
    );
  };
  const settle = (ids: readonly string[], settled: boolean) =>
    transaction(
      Effect.gen(function* () {
        const at = yield* now;
        const cards = [];
        for (const id of new Set(ids)) {
          const card = yield* read(id);
          if (card.stage !== "done" && card.stage !== "dropped")
            return yield* Model.invalid("进行中的任务不能收尾。");
          if ((card.settledAt !== null) === settled) {
            cards.push(toSummary(card));
            continue;
          }
          const next = yield* write(card, { ...card, settledAt: settled ? at : null }, at);
          yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,state,body) VALUES(${id},${at},'touch','done',${json({ settled, by: "user" })})`;
          cards.push(toSummary(next));
        }
        return cards;
      }),
    ).pipe(Effect.tap(() => notify({ ids })));

  // External effects run only after this durable request has committed. An unavailable
  // executor leaves a failed receipt, never an action that could unexpectedly run later.
  const begin = (
    op: Operation,
    unavailable?: TaskCardError,
    expectedRevision?: number,
    validate?: Validate,
  ) =>
    transaction(
      Effect.gen(function* () {
        const fingerprint = canonicalJsonDigest(op);
        const old = yield* previous(op.requestId, fingerprint);
        if (old) return { state: old.state, result: old.result ? parse(old.result) : null };
        const at = yield* now;
        if (op.cardId && expectedRevision !== undefined) {
          const current = yield* read(op.cardId);
          if (!matchesRevision(current, op.kind, expectedRevision)) return yield* conflict();
          const error = validate?.(current);
          if (error) return yield* error;
          // Rework checks the conversation first and commits the edit and message together.
          if (!unavailable && op.kind !== "rework") yield* write(current, current, at);
        }
        const status = unavailable ? "failed" : "pending";
        yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,request_id,fingerprint,state,result,body)
      VALUES(${op.cardId},${at},${op.kind},${op.requestId},${fingerprint},${status},
      ${unavailable ? json({ code: unavailable.code, detail: unavailable.detail }) : null},${json({ input: op.input, by: op.by ?? "user" })})`;
        return { state: unavailable ? "failed" : "started", result: null };
      }),
    ).pipe(
      Effect.tap((r) =>
        r.state === "started" && op.cardId ? notify({ ids: [op.cardId] }) : Effect.void,
      ),
    );
  const complete = (id: string, result: unknown, error?: TaskCardError) =>
    sql`UPDATE vibeboss_task_card_log
    SET state=${error ? "failed" : "done"},result=CASE WHEN ${error ? 1 : 0}=1 THEN ${error ? json({ code: error.code, detail: error.detail }) : null} ELSE COALESCE(result,${json(result ?? null)}) END
    WHERE request_id=${id} AND state='pending'`.pipe(Effect.asVoid, Effect.mapError(failure));
  const recover = Effect.fn("TaskCardStore.recover")(function* () {
    const pending = yield* sql<
      Body & Omit<Operation, "input">
    >`SELECT kind,card_id AS cardId,request_id AS requestId,body FROM vibeboss_task_card_log WHERE state='pending' ORDER BY seq`;
    const rows = yield* sql<
      Body & { id: string; cardId: string; target: string; notBefore: string; attempts: number }
    >`SELECT id,card_id AS cardId,target,body,not_before AS notBefore,attempts FROM vibeboss_task_card_outbox ORDER BY not_before,rowid`;
    return {
      operations: pending.map(({ body, ...op }) => ({
        ...op,
        input: (parse(body) as { input: unknown }).input,
      })),
      deliveries: rows.map((r) => ({ ...r, body: parse(r.body) })),
    };
  }, Effect.mapError(failure));
  const queue = (cardId: string, d: Delivery) =>
    transaction(
      Effect.gen(function* () {
        yield* sql`INSERT OR IGNORE INTO vibeboss_task_card_outbox(id,card_id,target,body,not_before,created_at)
    VALUES(${d.id},${cardId},${d.target},${json(d.body)},${d.notBefore ?? (yield* now)},${yield* now})`;
      }),
    );
  const take = (id: string) =>
    sql<
      Body & { cardId: string; target: string }
    >`UPDATE vibeboss_task_card_outbox SET attempts=attempts+1 WHERE id=${id} RETURNING card_id AS cardId,target,body`.pipe(
      Effect.map((rows) => (rows[0] ? { ...rows[0], id, body: parse(rows[0].body) } : undefined)),
      Effect.mapError(failure),
    );
  const cancel = (id: string) =>
    sql`DELETE FROM vibeboss_task_card_outbox WHERE id=${id} AND attempts=0 RETURNING id`.pipe(
      Effect.map((r) => r.length > 0),
      Effect.mapError(failure),
    );
  const attempt = (id: string) =>
    sql`UPDATE vibeboss_task_card_outbox SET attempts=attempts+1 WHERE id=${id} RETURNING id`.pipe(
      Effect.map((rows) => rows.length === 1),
      Effect.mapError(failure),
    );
  const ack = (id: string) =>
    sql`DELETE FROM vibeboss_task_card_outbox WHERE id=${id}`.pipe(
      Effect.asVoid,
      Effect.mapError(failure),
    );

  const forwarded = Effect.fn("TaskCardStore.forwarded")(function* (id: string) {
    const [row] =
      yield* sql<Body>`SELECT body FROM vibeboss_task_card_log WHERE kind='forward' AND request_id=${"apply:forward:" + id}`;
    return row
      ? (
          parse(row.body) as {
            input: {
              id: string;
              text: string;
              decided?: Model.Decisions;
              source?: Model.Source;
              messages?: readonly Model.Source[];
            };
          }
        ).input
      : undefined;
  }, Effect.mapError(failure));
  const receipt = (id: string) =>
    sql<{
      result: string;
    }>`SELECT result FROM vibeboss_task_card_log WHERE request_id=${id} AND state='done' AND result IS NOT NULL`.pipe(
      Effect.map((r) => (r[0] ? (parse(r[0].result) as Model.State) : undefined)),
      Effect.mapError(failure),
    );
  const clean = Effect.gen(function* () {
    const cutoff = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 90 }));
    yield* sql`DELETE FROM vibeboss_task_card_log WHERE at<${cutoff} AND state='done' AND kind NOT IN ('done','rework','touch','dispatch')`;
  }).pipe(Effect.mapError(failure));
  yield* clean;
  const finished = sql<{
    size: TaskCardSize;
  }>`SELECT json_extract(body,'$.size') AS size,MIN(seq) AS first FROM vibeboss_task_card_log
    WHERE kind='done' AND state='done' GROUP BY card_id ORDER BY first`.pipe(
    Effect.map((rows) => rows.map((r) => r.size)),
    Effect.mapError(failure),
  );

  // Levels count first completions forever. The archive follows the current state instead.
  const completed = sql`FROM vibeboss_task_cards WHERE stage='done'
    AND json_extract(body,'$.removed') IS NOT 1 AND json_extract(body,'$.finishedAt') IS NOT NULL`;
  const monthOf = (offset: number | "localtime") =>
    sql`strftime('%Y-%m', json_extract(body,'$.finishedAt'), ${offset === "localtime" ? offset : offset + " minutes"})`;
  const counts = (offset: number | "localtime") => sql<{ month: string; count: number }>`
    SELECT ${monthOf(offset)} AS month, count(*) AS count ${completed}
    GROUP BY month ORDER BY month DESC`;
  const newest = sql`ORDER BY json_extract(body,'$.finishedAt') DESC, number DESC`;
  const archive = (selected: string | undefined, offset: number) =>
    transaction(
      Effect.gen(function* () {
        const months = yield* counts(offset);
        const month = selected ?? months[0]?.month ?? null;
        const rows = month
          ? yield* sql<Body>`SELECT body ${completed} AND ${monthOf(offset)}=${month} ${newest}`
          : [];
        return { month, months, cards: rows.map(state).map(toSummary) };
      }),
    );
  const recent = transaction(
    Effect.gen(function* () {
      const months = yield* counts("localtime");
      const rows = yield* sql<Body>`SELECT body ${completed} ${newest} LIMIT 5`;
      return { months, cards: rows.map(state).map(toSummary) };
    }),
  );
  const snapshot = transaction(
    Effect.gen(function* () {
      const active =
        yield* sql<Body>`SELECT body FROM vibeboss_task_cards WHERE settled_at IS NULL AND json_extract(body,'$.removed') IS NOT 1 ORDER BY number DESC`;
      const prefs =
        yield* sql<Body>`SELECT body FROM vibeboss_task_card_prefs WHERE scope LIKE 'thread:%'`;
      const [last] = yield* sql<{
        at: string | null;
      }>`SELECT MAX(settled_at) AS at FROM vibeboss_task_cards`;
      return {
        kind: "snapshot",
        cards: active.map(state).map(toSummary),
        threads: prefs.map((r) =>
          Struct.pick(parse(r.body) as TaskCardThreadState, ["threadId", "choice", "cardIds"]),
        ),
        settledBefore: last?.at
          ? DateTime.formatIso(DateTime.addDuration(DateTime.makeUnsafe(last.at), "1 millis"))
          : null,
      } satisfies TaskCardEvent;
    }),
  );
  const events = Effect.fn("TaskCardStore.events")(function* (batch: Notification[]) {
    const ids = [...new Set(batch.flatMap((e) => e.ids ?? []))];
    const threads = new Set(batch.flatMap((e) => (e.threadId ? [e.threadId] : [])));
    const events: TaskCardEvent[] = [];
    if (ids.length) {
      const rows =
        yield* sql<Body>`SELECT body FROM vibeboss_task_cards WHERE id IN ${sql.in(ids)}`;
      const cards = rows.map(state).filter(visible).map(toSummary);
      const shown = new Set(cards.map((c) => c.id));
      const removed = ids.filter((id) => !shown.has(id));
      if (cards.length) events.push({ kind: "changed", cards });
      if (removed.length) events.push({ kind: "removed", ids: removed });
    }
    for (const id of threads) events.push({ kind: "thread", thread: yield* thread(id) });
    return events;
  }, Effect.mapError(failure));
  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const sub = yield* PubSub.subscribe(changes);
        const first = yield* snapshot;
        return Stream.concat(
          Stream.make(first),
          Stream.fromSubscription(sub).pipe(
            Stream.groupedWithin(256, "50 millis"),
            Stream.mapEffect(events),
            Stream.flatMap(Stream.fromIterable),
          ),
        );
      }),
    );
  return {
    create,
    forwarded,
    receipt,
    get: read,
    list,
    byNumber: (number: number) =>
      sql<Body>`SELECT body FROM vibeboss_task_cards WHERE number=${number}`.pipe(
        Effect.map((rows) => (rows[0] ? state(rows[0]) : undefined)),
        Effect.mapError(failure),
      ),
    owner,
    queue,
    take,
    cancel,
    thread,
    choose,
    defer,
    updateDeferred,
    settings,
    lastButtonReply,
    lastNewPick,
    lastPeerOpen,
    saveSettings,
    edits,
    mergeSettings,
    change,
    settle,
    archive,
    recent,
    forAgent: list(undefined).pipe(Effect.map((cards) => cards.map(Model.forAgent))),
    subscribe,
    begin,
    complete,
    recover,
    attempt,
    ack,
    clean,
    finished,
    changes,
    notify,
  };
});
export type Store = Effect.Success<typeof make>;
