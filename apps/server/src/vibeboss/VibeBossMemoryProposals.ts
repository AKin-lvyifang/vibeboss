// oxlint-disable effecttsgo/node-builtin-import -- stable command IDs survive interrupted delivery.
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { isDelegatedAppThread } from "@t3tools/contracts/orchestrationV2";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import type {
  MemoryProposal,
  MemoryProposalAction,
  MemoryProposalItem,
  MemoryProposalResult,
} from "@t3tools/contracts/vibebossMemoryProposal";
import type { TasteRestore } from "@t3tools/contracts/vibebossTaste";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeCrypto from "node:crypto";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Versions from "./RulesVersions.ts";
import * as Rules from "./VibeBoss.ts";
import { recoverLegacyDrafts } from "./VibeBossLegacyProposalRecovery.ts";
import * as Pitfall from "./VibeBossProposalPitfall.ts";
import * as Targets from "./VibeBossProposalTargets.ts";

type ActionKind = typeof MemoryProposalAction.Type;
type Result = typeof MemoryProposalResult.Type;
interface Record {
  origin: Targets.Origin;
  card: MemoryProposal;
  targets: Targets.Target[];
  fingerprint: string;
  completedOnce: boolean;
}
interface Step {
  itemId: string;
  expected: number;
}
interface Request {
  id: string;
  proposalId: string;
  threadId: ThreadId;
  fingerprint: string;
  kind: ActionKind;
  steps: Step[];
  results: Result["results"][number][];
  intent?: Targets.Delta;
  settingsRestore?: boolean;
  result?: Result;
}
type Delivery = { origin: Targets.Origin; card: MemoryProposal; receipt?: string };
type Ref = { threadId: ThreadId; proposalId: string; itemId: string };
type Mutation = { threadId: ThreadId; proposalId: string; clientRequestId: string } & (
  | { itemId: string; expectedItemRevision: number }
  | { expectedProposalRevision: number }
);
const serial = Semaphore.makeUnsafe(1).withPermits(1);
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const hash = (...parts: string[]) =>
  NodeCrypto.createHash("sha256").update(json(parts)).digest("hex");
const isError = Schema.is(VibeBossError);
const detail = (e: unknown) => (isError(e) ? e.detail : "操作未完成，请重试。");
const pending = (card: MemoryProposal) => card.items.filter((i) => i.state === "pending").length;
type SourceThread = Pick<Targets.Origin, "threadId" | "title"> & Partial<Targets.Origin>;
const saveRecord = Effect.fn("MemoryProposal.save")(function* (
  record: Omit<Record, "origin"> & { origin: SourceThread },
) {
  const db = yield* SqlClient.SqlClient;
  yield* db`INSERT INTO vibeboss_memory_proposals(id,thread_id,body,pending,revision) VALUES(${record.card.proposalId},${record.card.threadId},${json({ ...record, updatedAt: yield* Clock.currentTimeMillis })},${record.card.origin === "auto" ? 0 : pending(record.card)},${record.card.revision}) ON CONFLICT(id) DO UPDATE SET body=excluded.body,pending=excluded.pending,revision=excluded.revision`;
});
const loadRecord = Effect.fn("MemoryProposal.read")(function* (threadId: ThreadId, id: string) {
  const db = yield* SqlClient.SqlClient;
  const [row] = yield* db<{
    body: string;
  }>`SELECT body FROM vibeboss_memory_proposals WHERE id=${id} AND thread_id=${threadId}`;
  if (!row) return yield* Targets.fail("这个会话里找不到这张卡。");
  return (yield* decodeJson(row.body)) as Record;
});
const saveRequest = Effect.fn("MemoryProposal.saveRequest")(function* (r: Request) {
  const db = yield* SqlClient.SqlClient;
  yield* db`INSERT INTO vibeboss_memory_actions(id,proposal_id,body,done) VALUES(${r.id},${r.proposalId},${json(r)},${r.result ? 1 : 0}) ON CONFLICT(id) DO UPDATE SET body=excluded.body,done=excluded.done`;
});
const enqueue = Effect.fn("MemoryProposal.enqueue")(function* (record: Record, receipt?: string) {
  const db = yield* SqlClient.SqlClient;
  // Historical user messages can have a thread but no run/node for a timeline event.
  if (!record.origin.nodeId || !record.origin.runId) return;
  const body: Delivery = {
    origin: record.origin,
    card: record.card,
    ...(receipt ? { receipt } : {}),
  };
  yield* db`INSERT INTO vibeboss_memory_outbox(id,body) VALUES(${record.card.proposalId + "-" + record.card.revision},${json(body)})`;
});
// Only rules_propose makes a single full draft without a restoreId. UPSERT keeps
// insertion order, whereas accepting or retrying an older card changes updatedAt.
const retireOlderRuleDrafts = Effect.fn("MemoryProposal.retireOlderRuleDrafts")(function* (
  threadId?: ThreadId,
) {
  const db = yield* SqlClient.SqlClient;
  const drafts = yield* db<{ body: string; pending: number; unfinished: number }>`
    WITH pending AS (
      SELECT thread_id, MIN(rowid) AS first FROM vibeboss_memory_proposals
      WHERE pending > 0 ${threadId === undefined ? db`` : db`AND thread_id = ${threadId}`}
        AND json_extract(body, '$.targets[0].op.kind') = 'rule_draft'
      GROUP BY thread_id
    )
    SELECT draft.body, draft.pending, EXISTS (
      SELECT 1 FROM vibeboss_memory_actions WHERE proposal_id = draft.id AND done = 0
    ) AS unfinished FROM pending
    JOIN vibeboss_memory_proposals draft USING (thread_id)
    WHERE draft.rowid >= pending.first
      AND json_extract(body, '$.targets[0].op.kind') = 'rule_draft'
      AND json_extract(body, '$.targets[0].op.restoreId') IS NULL
      AND json_array_length(body, '$.targets') = 1
      AND json_extract(body, '$.card.origin') = 'manual'
    ORDER BY draft.rowid DESC`;
  const newer = new Map<ThreadId, Set<NonNullable<Targets.Target["ruleChanges"]>>>();
  // Older cards carry both fields even for a one-field edit. Recover their exact
  // base from a later write's undo data or the still-current revision, never a guess.
  const bases = new Map<string, ReturnType<typeof Versions.fields>>();
  let checkedCurrent = false;
  for (const draft of drafts) {
    const record = (yield* decodeJson(draft.body)) as Record;
    const target = record.targets[0]!;
    const { op, delta } = target;
    if (op.kind !== "rule_draft") continue;
    if (delta?.epoch && delta.team)
      bases.set(delta.epoch, { leadRules: delta.before, members: delta.team.before });
    if (!target.ruleChanges && !bases.has(op.revision) && !checkedCurrent) {
      checkedCurrent = true;
      const current = yield* Effect.gen(function* () {
        return {
          revision: (yield* Rules.readDraftRevisions).rules,
          fields: Versions.fields(yield* Rules.readConfig()),
        };
      }).pipe(
        Versions.serialized,
        Effect.orElseSucceed(() => null),
      );
      if (current) bases.set(current.revision, current.fields);
    }
    const base = bases.get(op.revision);
    const changes = target.ruleChanges ?? (base && Targets.changedRuleFields(op, base));
    if (!changes) continue;
    const id = record.card.threadId;
    const covered = newer.get(id) ?? new Set<NonNullable<Targets.Target["ruleChanges"]>>();
    // Two independent later drafts do not replace a single combined proposal.
    const replaced = covered.has("both") || covered.has(changes);
    covered.add(changes);
    newer.set(id, covered);
    // Rules may already be saved. Recovery needs the original card revision to record undo.
    if (!draft.pending || !replaced || draft.unfinished) continue;
    const { error: _error, ...item } = target.display;
    target.display = {
      ...item,
      revision: item.revision + 1,
      state: "declined",
      allowedActions: [],
    };
    record.card = { ...record.card, revision: record.card.revision + 1, items: [target.display] };
    yield* saveRecord(record);
    yield* enqueue(record);
  }
});
const retrySync = Effect.fn("MemoryProposal.retrySync")(function* (record: Record) {
  const providers = yield* (yield* Providers.ProviderRegistry).getProviders;
  const { pendingFiles, externalFiles } = yield* Rules.syncRuleFiles(providers, true);
  if (pendingFiles.length) return false;
  for (const t of record.targets)
    if (t.display.syncState === "pending")
      t.display = { ...t.display, syncState: "synced", externalFiles };
  record.card = {
    ...record.card,
    revision: record.card.revision + 1,
    items: record.targets.map((t) => t.display),
  };
  const db = yield* SqlClient.SqlClient;
  yield* db.withTransaction(saveRecord(record).pipe(Effect.andThen(enqueue(record))));
  return true;
}, Versions.serialized);
const shellFor = Effect.fn("MemoryProposal.thread")(function* (id: ThreadId) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const shell = yield* engine.getThreadShell(id);
  if (
    !shell ||
    shell.deletedAt !== null ||
    shell.archivedAt !== null ||
    isDelegatedAppThread(shell)
  )
    return yield* Targets.fail("请在提议所在的主会话处理。");
  return shell;
});
export const create = Effect.fn("MemoryProposal.create")(function* (
  origin: Targets.Origin,
  ops: readonly Targets.Operation[],
  options: { clientRequestId?: string; note?: string } = {},
) {
  const db = yield* SqlClient.SqlClient;
  const id = "memory-" + hash(origin.threadId, options.clientRequestId ?? NodeCrypto.randomUUID());
  const fingerprint = hash(json(ops), options.note ?? "");
  const existing = yield* db<{
    body: string;
  }>`SELECT body FROM vibeboss_memory_proposals WHERE id=${id}`;
  if (existing[0]) {
    const record = (yield* decodeJson(existing[0].body)) as Record;
    if (record.fingerprint !== fingerprint) return yield* Targets.fail("请求 ID 已用于另一张卡。");
    return record.card;
  }
  const targets = yield* Effect.forEach(ops, (op, index) =>
    Targets.prepare(origin, op, id + "-" + index),
  );
  const card: MemoryProposal = {
    proposalId: id,
    threadId: origin.threadId,
    source: origin.title,
    origin: "manual",
    revision: 0,
    items: targets.map((t) => t.display),
    ...(options.note ? { note: options.note } : {}),
  };
  const record = { origin, targets, card, fingerprint, completedOnce: false };
  yield* db.withTransaction(
    Effect.gen(function* () {
      yield* saveRecord(record);
      if (ops.length === 1 && ops[0]?.kind === "rule_draft" && !ops[0].restoreId)
        yield* retireOlderRuleDrafts(origin.threadId);
      yield* enqueue(record);
    }),
  );
  return card;
}, serial);
export const listForThread = Effect.fn("MemoryProposal.list")(function* (threadId: ThreadId) {
  yield* shellFor(threadId);
  const db = yield* SqlClient.SqlClient;
  const rows = yield* db<{
    card: string;
  }>`
    SELECT json_extract(body,'$.card') card FROM vibeboss_memory_proposals
    WHERE thread_id=${threadId} AND pending>0
    UNION ALL SELECT card FROM (
      SELECT json_extract(body,'$.card') card FROM vibeboss_memory_proposals
      WHERE thread_id=${threadId} AND pending=0
        AND NOT (json_extract(body,'$.card.origin')='auto' AND json_extract(body,'$.card.items[0].state')='pending')
        AND json_array_length(body,'$.card.items[0].allowedActions') IS NOT 0
      ORDER BY json_extract(body,'$.updatedAt') DESC,rowid DESC LIMIT 20
    )`;
  return yield* Effect.forEach(rows, (row) =>
    decodeJson(row.card).pipe(Effect.map((value) => value as MemoryProposal)),
  );
});
const find = (record: Record, itemId: string) =>
  Effect.fromNullishOr(record.targets.find((t) => t.display.itemId === itemId)).pipe(
    Effect.mapError(() => Targets.fail("找不到这条提议。")),
  );
function fileScope(
  targets: readonly Targets.Target[],
  scopes: readonly AuthEnvironmentScope[],
  write: boolean,
) {
  if (
    targets.some((t) => t.op.kind === "file") &&
    !scopes.includes(write ? "filesystem:write" : "filesystem:read")
  )
    return Effect.fail(Targets.fail("当前客户端没有对应文件权限。"));
  return Effect.void;
}
export const preview = Effect.fn("MemoryProposal.preview")(function* (
  ref: Ref,
  scopes: readonly AuthEnvironmentScope[],
) {
  const shell = yield* shellFor(ref.threadId);
  const record = yield* loadRecord(ref.threadId, ref.proposalId);
  if (shell.projectId !== record.origin.projectId) return yield* Targets.fail("来源项目已改变。");
  const target = yield* find(record, ref.itemId);
  yield* fileScope([target], scopes, false);
  return yield* Targets.preview(record.origin, target);
});
const execute = Effect.fn("MemoryProposal.execute")(function* (
  r: Request,
  record: Record,
  notifyThread = true,
) {
  const db = yield* SqlClient.SqlClient;
  if (r.result) return r.result;
  for (const step of r.steps.slice(r.results.length)) {
    const target = yield* find(record, step.itemId),
      row = target.display;
    const valid = row.revision === step.expected && row.allowedActions.includes(r.kind);
    const outcome = yield* Effect.result(
      Effect.gen(function* () {
        if (!valid) return yield* Targets.fail("条目状态已改变，请刷新。");
        if (r.kind === "decline" || (r.kind === "undo" && row.state === "declined")) return;
        const resume = r.intent !== undefined;
        const original =
          r.intent ??
          (r.kind === "accept" ? yield* Targets.plan(record.origin, target) : target.delta);
        if (!original) return yield* Targets.fail("找不到这次写入的撤销凭据。");
        const delta: Targets.Delta = { ...original };
        if (original.patch) delta.patch = { ...original.patch };
        if (!resume && delta.epoch) {
          if (r.kind === "undo") delta.reverseToken = NodeCrypto.randomUUID();
          if (r.kind === "redo" && delta.reverseToken) {
            delta.epoch = delta.reverseToken;
            delta.token = NodeCrypto.randomUUID();
          }
        }
        if (r.kind !== "undo" && (!delta.savedAt || (r.kind === "redo" && !resume)))
          delta.savedAt = DateTime.formatIso(yield* DateTime.now);
        r.intent = delta;
        yield* saveRequest(r);
        const written = yield* Targets.apply(record.origin, target, delta, {
          action: r.kind,
          resume,
          requestId: r.id,
          saveIntent: saveRequest(r),
        });
        const { savedAt: _previousWrite, ...display } = target.display;
        target.display = {
          ...display,
          ...written,
          ...(r.kind !== "undo" && delta.savedAt ? { savedAt: delta.savedAt } : {}),
        };
        if (delta.epoch && delta.token) {
          const from = r.kind === "undo" ? delta.token : delta.epoch,
            to = r.kind === "undo" ? delta.reverseToken! : delta.token;
          target.guard = to;
          for (const other of record.targets) {
            if (
              other !== target &&
              other.display.destination.kind === target.display.destination.kind &&
              other.op.kind !== "rule_draft" &&
              other.guard === from
            )
              other.guard = to;
          }
        }
        target.delta = delta;
      }),
    );
    if (outcome._tag === "Failure" && outcome.failure._tag === "ProposalWriteIncomplete")
      return yield* outcome.failure;
    const good = outcome._tag === "Success";
    const error: NonNullable<MemoryProposalItem["error"]> = {
      code: !valid
        ? "invalid_action"
        : !good && isError(outcome.failure)
          ? "conflict"
          : "write_failed",
      detail: good ? "" : detail(outcome.failure),
    };
    const state: MemoryProposalItem["state"] = !good
      ? row.state
      : r.kind === "undo"
        ? record.card.origin === "auto"
          ? "undone"
          : "pending"
        : r.kind === "decline"
          ? "declined"
          : "saved";
    const { error: _old, ...previous } = target.display;
    if (valid)
      target.display = {
        ...previous,
        state,
        revision: row.revision + 1,
        allowedActions:
          state === "pending" ? ["accept", "decline"] : state === "undone" ? ["redo"] : ["undo"],
        ...(!good ? { error } : {}),
      };
    r.results.push({ itemId: row.itemId, ok: good, ...(!good ? { error } : {}) });
    delete r.intent;
    if (valid) {
      record.card = {
        ...record.card,
        revision: record.card.revision + 1,
        items: record.targets.map((t) => t.display),
      };
      let receipt: string | undefined;
      if (good && record.card.origin === "manual") {
        if (r.kind === "undo" && record.completedOnce) receipt = "已撤销 1 条：" + row.text;
        else if (pending(record.card) === 0) {
          const saved = record.card.items.filter((i) => i.state === "saved");
          receipt =
            "记忆确认结果：" +
            saved.length +
            " 条已写入（" +
            saved.map((i) => i.destination.label).join("、") +
            "），" +
            (record.card.items.length - saved.length) +
            " 条未记录。";
          record.completedOnce = true;
        }
      }
      yield* db.withTransaction(
        saveRecord(record).pipe(
          Effect.andThen(
            !notifyThread || (record.card.origin === "auto" && state === "pending")
              ? Effect.void
              : enqueue(record, receipt),
          ),
          Effect.andThen(saveRequest(r)),
        ),
      );
    } else yield* saveRequest(r);
  }
  r.result = { proposal: record.card, results: r.results };
  yield* saveRequest(r);
  return r.result;
}, Versions.serialized);
export const mutate = Effect.fn("MemoryProposal.mutate")(function* (
  input: Mutation,
  kind: ActionKind,
  scopes: readonly AuthEnvironmentScope[],
) {
  const shell = yield* shellFor(input.threadId);
  const db = yield* SqlClient.SqlClient;
  const record = yield* loadRecord(input.threadId, input.proposalId);
  if (shell.projectId !== record.origin.projectId) return yield* Targets.fail("来源项目已改变。");
  if (
    record.card.origin === "auto" &&
    (kind === "accept" || kind === "decline" || record.card.items[0]?.state === "pending")
  )
    return yield* Targets.fail("自动记录仅支持撤销和恢复。");
  const single = "itemId" in input;
  const targets = single
    ? [yield* find(record, input.itemId)]
    : record.targets.filter((t) => t.display.state === "pending");
  const id = hash(input.threadId, input.proposalId, input.clientRequestId);
  const fingerprint = hash(
    kind,
    json(single ? [input.itemId, input.expectedItemRevision] : [input.expectedProposalRevision]),
  );
  const [old] = yield* db<{
    body: string;
  }>`SELECT body FROM vibeboss_memory_actions WHERE id=${id}`;
  if (old) {
    const r = (yield* decodeJson(old.body)) as Request;
    if (r.fingerprint !== fingerprint) return yield* Targets.fail("该请求 ID 已用于其他操作。");
    yield* fileScope(yield* Effect.forEach(r.steps, (s) => find(record, s.itemId)), scopes, true);
    return yield* execute(r, record);
  }
  yield* fileScope(targets, scopes, true);
  if (!single && input.expectedProposalRevision !== record.card.revision)
    return yield* Targets.fail("卡片已更新，请刷新。");
  const unfinished =
    yield* db`SELECT 1 FROM vibeboss_memory_actions WHERE proposal_id=${input.proposalId} AND done=0`;
  if (unfinished.length) return yield* Targets.fail("正在补完上次操作。");
  const r: Request = {
    id,
    threadId: input.threadId,
    proposalId: input.proposalId,
    fingerprint,
    kind,
    steps: targets.map((t) => ({
      itemId: t.display.itemId,
      expected: single ? input.expectedItemRevision : t.display.revision,
    })),
    results: [],
  };
  yield* saveRequest(r);
  return yield* execute(r, record);
}, serial);
// Only a settings restore may complete without a live source thread.
// Keep this lookup out of the common executor used by personal memory tools.
const executeSettingsRestore = Effect.fn("MemoryProposal.executeSettingsRestore")(function* (
  request: Request,
  record: Record,
) {
  const available = yield* (yield* Orchestrator.OrchestratorV2)
    .getThreadShell(request.threadId)
    .pipe(
      Effect.map(
        (shell) => shell?.deletedAt === null && shell.projectId === record.origin.projectId,
      ),
      Effect.orElseSucceed(() => false),
    );
  return yield* execute(request, record, available);
});
// Only the saved, single-item supersession of this exact row can be restored from settings.
// The original conversation may no longer exist. No other proposal action bypasses shellFor.
export const restoreTaste = Effect.fn("MemoryProposal.restoreTaste")(function* (
  input: typeof TasteRestore.Type,
) {
  const db = yield* SqlClient.SqlClient;
  const [ref] = yield* db<{
    thread_id: ThreadId;
  }>`SELECT thread_id FROM vibeboss_memory_proposals WHERE id=${input.restoreId}`;
  if (!ref) return yield* Targets.fail("找不到取代记录。");
  const record = yield* loadRecord(ref.thread_id, input.restoreId);
  const target = record.targets[0];
  if (
    record.card.origin !== "auto" ||
    record.targets.length !== 1 ||
    target?.op.kind !== "pitfall_change" ||
    target.op.change.kind !== "supersede" ||
    target.op.change.id !== input.id
  )
    return yield* Targets.fail("取代记录不匹配。");
  const id = hash(ref.thread_id, input.restoreId, input.clientRequestId);
  const fingerprint = hash("restoreTaste", input.id, String(input.expectedVersion));
  const [old] = yield* db<{
    body: string;
  }>`SELECT body FROM vibeboss_memory_actions WHERE id=${id}`;
  let request: Request;
  if (old) {
    request = (yield* decodeJson(old.body)) as Request;
    if (request.fingerprint !== fingerprint)
      return yield* Targets.fail("该请求 ID 已用于其他操作。");
  } else {
    const rows = yield* db`SELECT 1 FROM vibeboss_taste_entries WHERE id=${input.id}
      AND json_extract(body,'$.version')=${input.expectedVersion}
      AND json_extract(body,'$.supersessionId')=${input.restoreId}`;
    if (!rows.length || target.display.state !== "saved")
      return yield* Targets.fail("条目状态已改变，请刷新。");
    if (
      (yield* db`SELECT 1 FROM vibeboss_memory_actions WHERE proposal_id=${input.restoreId} AND done=0`)
        .length
    )
      return yield* Targets.fail("正在补完上次操作。");
    request = {
      id,
      fingerprint,
      kind: "undo",
      threadId: ref.thread_id,
      proposalId: input.restoreId,
      settingsRestore: true,
      steps: [{ itemId: target.display.itemId, expected: target.display.revision }],
      results: [],
    };
    yield* saveRequest(request);
  }
  const result = yield* executeSettingsRestore(request, record);
  if (!result.results[0]?.ok)
    return yield* Targets.fail(result.results[0]?.error?.detail ?? "未能恢复这条避坑记忆。");
}, serial);
const automaticRecord = <T extends SourceThread>(
  origin: T,
  id: string,
  target: Targets.Target,
): Omit<Record, "origin"> & { origin: T } => ({
  origin,
  targets: [target],
  fingerprint: id,
  completedOnce: false,
  card: {
    proposalId: id,
    threadId: origin.threadId,
    source: origin.title,
    origin: "auto",
    revision: 0,
    items: [target.display],
  },
});
export const automaticPitfall = Effect.fn("MemoryProposal.automaticPitfall")(function* (
  origin: SourceThread,
  change: Pitfall.Change,
  key: string,
) {
  const db = yield* SqlClient.SqlClient;
  return yield* db.withTransaction(
    Effect.gen(function* () {
      const id = "memory-auto-" + hash(origin.threadId, key);
      const [existing] = yield* db<{
        entryId: string;
      }>`SELECT json_extract(body,'$.card.items[0].viewTarget.id') entryId FROM vibeboss_memory_proposals WHERE id=${id}`;
      if (existing) return existing.entryId;
      const { entry, ...d } = yield* Pitfall.prepareChange(origin, change, id);
      yield* Pitfall.commit(d.patch);
      const text = change.kind === "remove" ? d.before : d.after;
      const target: Targets.Target = {
        op: { kind: "pitfall_change", change },
        delta: d,
        display: {
          itemId: id + "-0",
          revision: 0,
          ...Targets.summarizeText(text),
          savedAt: d.savedAt,
          changeKind: Pitfall.displayKind(change.kind),
          ...(change.kind !== "update" && change.kind !== "remove"
            ? {
                tasteResult: {
                  kind: change.kind === "add" ? "new" : change.kind,
                  entryId: entry.id,
                  title: entry.title,
                },
              }
            : {}),
          destination: {
            kind: "pitfall",
            scope: "global",
            label: "避坑记忆",
            ...(d.category ? { section: d.category } : {}),
          },
          state: "saved",
          allowedActions: ["undo"],
          viewTarget: { id: d.patch.entryId },
        },
      };
      const record = automaticRecord(origin, id, target);
      yield* saveRecord(record);
      if (origin.projectId && origin.runId && origin.nodeId)
        yield* enqueue({
          ...record,
          origin: {
            threadId: origin.threadId,
            title: origin.title,
            projectId: origin.projectId,
            runId: origin.runId,
            nodeId: origin.nodeId,
          },
        });
      return d.patch.entryId;
    }),
  );
});
export const automaticPersonal = Effect.fn("MemoryProposal.automaticPersonal")(function* (
  origin: Targets.Origin,
  op: Extract<Targets.Operation, { kind: "personal_edit" }>,
) {
  const db = yield* SqlClient.SqlClient;
  const id = "memory-auto-" + NodeCrypto.randomUUID(),
    target = yield* Targets.prepare(origin, op, id + "-0");
  const record = automaticRecord(origin, id, target);
  const request: Request = {
    id,
    threadId: origin.threadId,
    proposalId: id,
    fingerprint: id,
    kind: "accept",
    steps: [{ itemId: target.display.itemId, expected: 0 }],
    results: [],
  };
  yield* db.withTransaction(saveRecord(record).pipe(Effect.andThen(saveRequest(request))));
  const result = yield* execute(request, record);
  if (!result.results[0]?.ok)
    return yield* Targets.fail(result.results[0]?.error?.detail ?? "自动写入失败。");
  return result.proposal;
}, serial);
const deliver = Effect.fn("MemoryProposal.deliver")(function* (
  id: string,
  { origin, card, receipt }: Delivery,
) {
  const engine = yield* Orchestrator.OrchestratorV2;
  yield* engine.dispatch({
    type: "memory_proposal.record",
    commandId: CommandId.make(id),
    threadId: origin.threadId,
    runId: origin.runId,
    nodeId: origin.nodeId,
    proposal: card,
  });
  if (receipt) {
    const key = id + "-receipt";
    yield* engine.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(key),
      threadId: origin.threadId,
      messageId: MessageId.make(key),
      text: receipt,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      notification: { source: { kind: "system" }, outcome: "completed", summary: receipt },
      createdBy: "agent",
      creationSource: "server",
    });
  }
  const db = yield* SqlClient.SqlClient;
  if (card.items.some((row) => row.syncState === "pending")) {
    const record = yield* loadRecord(card.threadId, card.proposalId);
    if (record.card.items.some((row) => row.syncState === "pending") && !(yield* retrySync(record)))
      return;
  }
  yield* db`DELETE FROM vibeboss_memory_outbox WHERE id=${id}`;
});
export const recover = Effect.fn("MemoryProposal.recover")(function* () {
  const db = yield* SqlClient.SqlClient;
  for (const row of yield* db<{
    body: string;
  }>`SELECT body FROM vibeboss_memory_actions WHERE done=0 ORDER BY rowid`) {
    const r = (yield* decodeJson(row.body)) as Request;
    yield* Effect.gen(function* () {
      const record = yield* loadRecord(r.threadId, r.proposalId);
      if (r.settingsRestore) return yield* executeSettingsRestore(r, record);
      const shell = yield* shellFor(r.threadId);
      if (shell.projectId !== record.origin.projectId)
        return yield* Targets.fail("来源项目已改变。");
      return yield* execute(r, record);
    }).pipe(
      Effect.catch((e) =>
        Effect.logWarning("Memory proposal recovery deferred", { id: r.id, error: detail(e) }),
      ),
    );
  }
  const deferred = new Set<string>();
  for (const row of yield* db<{
    id: string;
    body: string;
  }>`SELECT id,body FROM vibeboss_memory_outbox ORDER BY rowid`) {
    const delivery = (yield* decodeJson(row.body)) as Delivery;
    if (deferred.has(delivery.card.proposalId)) continue;
    const result = yield* Effect.result(deliver(row.id, delivery));
    if (result._tag === "Failure") {
      deferred.add(delivery.card.proposalId);
      yield* Effect.logWarning("Memory proposal delivery deferred", {
        id: row.id,
        error: detail(result.failure),
      });
    }
  }
}, serial);

export const start = Effect.fn("MemoryProposal.start")(function* () {
  const db = yield* SqlClient.SqlClient;
  yield* serial(db.withTransaction(retireOlderRuleDrafts()));
  yield* recoverLegacyDrafts().pipe(
    Effect.catchCause(Effect.logWarning),
    Effect.andThen(
      recover().pipe(
        Effect.catchCause(Effect.logWarning),
        Effect.repeat(Schedule.spaced("5 seconds")),
      ),
    ),
    Effect.forkScoped,
  );
});
