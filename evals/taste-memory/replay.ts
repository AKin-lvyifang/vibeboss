// oxlint-disable effecttsgo/node-builtin-import -- local evaluator reads projections through Node's read-only SQLite API.
import * as DateTime from "effect/DateTime";
import type * as NodeSqlite from "node:sqlite";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import {
  OrchestrationV2RunJson,
  OrchestrationV2RunAttemptJson,
  OrchestrationV2ProviderTurnJson,
  ServerSettings,
  TasteEntry,
  type TasteScene,
} from "@t3tools/contracts";
import { unsentManualContinuationSource } from "@t3tools/shared/orchestrationV2ManualContinuation";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import * as SecretResolver from "../../packages/secret-provider-core/src/server/SecretResolver.ts";
import { judge } from "../../apps/server/src/vibeboss/JudgeModel.ts";
import * as Selection from "../../apps/server/src/vibeboss/TasteSelection.ts";
import { isClassified } from "../../apps/server/src/vibeboss/TasteStore.ts";
import { DEFERRED_COMMAND_MESSAGE_CONDITION } from "../../apps/server/src/orchestration-v2/deferredCommandMessage.ts";
import { isSlashCommandMessage } from "../../apps/server/src/orchestration-v2/ContextHandoffDelivery.ts";
import { signalCounts, signalRows, type SignalRows } from "./signals.ts";
import { hash, home, loadTurns, read, save, type Turn } from "./sample.ts";

type Task = { prompt: string; status: string; result: string | null; completed: string | null };
export function taskAt(task: Task, asOf: string, question: boolean) {
  const { prompt, status, result, completed } = task;
  if (question || !completed || completed > asOf)
    return { prompt, status: question ? "waiting" : "running", result: null };
  return { prompt, status, result };
}

function tasksAt(db: NodeSqlite.DatabaseSync, t: Turn) {
  if (!t.tasks) return [];
  const tasks = db
    .prepare(`SELECT json_extract(s.payload_json,'$.prompt') AS prompt,s.status,
    CASE WHEN ?='return' AND s.completed_at<=? THEN json_extract(s.payload_json,'$.result') END AS result,
    s.completed_at AS completed
    FROM json_each(?) ids JOIN orchestration_v2_projection_subagents s
    ON s.thread_id=? AND s.subagent_id=ids.value
    WHERE s.started_at IS NULL OR s.started_at<=? ORDER BY ids.key`)
    .all(t.source, t.created, t.tasks, t.thread, t.created) as Task[];
  return tasks.map((task) => taskAt(task, t.created, t.source === "question"));
}

// Only the current message, an unsent manual source and deferred commands reach getTurnStartContext.
function legacyInput(db: NodeSqlite.DatabaseSync, t: Turn) {
  let message = t.message;
  let text = t.text;
  const manual = db
    .prepare(`SELECT 1 FROM orchestration_v2_projection_runs WHERE run_id=?
    AND json_extract(payload_json,'$.manualContinuationOfRunId') IS NOT NULL`)
    .get(t.run);
  if (manual) {
    const rows = <A>(table: string, schema: Schema.Codec<A, unknown>) => {
      const decode = Schema.decodeUnknownSync(Schema.fromJsonString(schema));
      return db
        .prepare(
          "SELECT payload_json FROM orchestration_v2_projection_" + table + " WHERE thread_id=?",
        )
        .all(t.thread)
        .map((row) => decode(row.payload_json));
    };
    const runs = rows("runs", OrchestrationV2RunJson).filter((r) => r.ordinal <= t.ordinal);
    const source = unsentManualContinuationSource(
      runs.find((r) => r.id === t.run),
      {
        runs,
        attempts: rows("run_attempts", OrchestrationV2RunAttemptJson).filter(
          (a) => !a.startedAt || a.startedAt.epochMilliseconds <= Date.parse(t.at),
        ),
        providerTurns: rows("provider_turns", OrchestrationV2ProviderTurnJson).filter(
          (p) => p.startedAt !== null && p.startedAt.epochMilliseconds <= Date.parse(t.at),
        ),
      },
    );
    if (source) {
      message = source.userMessageId;
      const row = db
        .prepare(
          "SELECT json_extract(payload_json,'$.text') AS text FROM orchestration_v2_projection_messages WHERE thread_id=? AND message_id=? AND updated_at<=?",
        )
        .get(t.thread, message, t.at);
      if (typeof row?.text !== "string") throw Error("Missing continuation input.");
      text = row.text;
    }
  }
  const messages = db
    .prepare(`SELECT message_id AS id,role,json_extract(payload_json,'$.text') AS text
    FROM orchestration_v2_projection_messages WHERE thread_id=? AND updated_at<=?
    AND (message_id IN (?,?) OR (${DEFERRED_COMMAND_MESSAGE_CONDITION}))
    ORDER BY created_at,message_id`)
    .all(t.thread, t.at, t.message, message) as { id: string; role: string; text: string }[];
  return { text, recent: Selection.recentMessages(messages, message) };
}

function previous(db: NodeSqlite.DatabaseSync, t: Turn) {
  // A fresh scheduled job is a separate conversation. A normal fresh start clears history.
  const runs = db
    .prepare(`SELECT r.run_id AS id,r.ordinal,r.status,r.completed_at AS completed,
    r.provider_thread_id AS providerThread,
    json_extract(r.payload_json,'$.freshContext') AS fresh,
    json_extract(r.payload_json,'$.startedAt') AS started,
    json_extract(r.payload_json,'$.restartContinuationOfRunId') AS restart,
    CASE WHEN json_extract(r.payload_json,'$.freshContext') THEN (
      SELECT json_extract(i.payload_json,'$.scheduledTaskId') FROM orchestration_v2_projection_turn_items i
      WHERE i.thread_id=r.thread_id AND i.run_id=r.run_id AND i.type='user_message' ORDER BY i.ordinal LIMIT 1
    ) END AS scheduled
    FROM orchestration_v2_projection_runs r WHERE r.thread_id=? AND r.ordinal<=?
    ORDER BY r.ordinal DESC`)
    .all(t.thread, t.ordinal);
  const ids: string[] = [];
  let boundary = 0;
  let discontinuity = 0;
  for (const r of runs) {
    if (
      !discontinuity &&
      (r.status === "rolled_back" || r.providerThread !== runs[0]?.providerThread)
    )
      discontinuity = Number(r.ordinal);
    if (
      r.status === "queued" ||
      r.status === "rolled_back" ||
      (r.status === "cancelled" && !r.started && !r.restart)
    )
      continue;
    if (r.id !== t.run && r.scheduled) continue;
    if (
      r.id !== t.run &&
      r.status === "completed" &&
      String(r.completed) <= t.created &&
      ids.length < 8
    )
      ids.push(String(r.id));
    if (r.fresh) {
      boundary = Number(r.ordinal);
      break;
    }
  }
  const messages = db
    .prepare(`SELECT m.role, json_extract(m.payload_json,'$.text') AS text
    FROM orchestration_v2_projection_messages m
    WHERE m.thread_id=? AND m.run_id IN (SELECT value FROM json_each(?))
      AND m.role IN ('user','assistant') AND m.streaming=0 AND m.updated_at<=?
      AND ((m.role='user' AND json_extract(m.payload_json,'$.notification') IS NULL
        AND json_extract(m.payload_json,'$.delegatedCompletion') IS NULL)
        OR (m.role='assistant' AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items i
          WHERE i.thread_id=m.thread_id AND i.run_id=m.run_id AND i.type='assistant_message'
            AND i.status='completed' AND i.updated_at<=? AND json_extract(i.payload_json,'$.messageId')=m.message_id
            AND json_extract(i.payload_json,'$.streaming')=0
            AND coalesce(json_extract(i.payload_json,'$.phase'),'') NOT IN ('commentary','partial_answer')
        )))
    ORDER BY m.created_at DESC,m.message_id DESC`)
    .all(t.thread, JSON.stringify(ids), t.created, t.created) as { role: string; text: string }[];
  const previousUser =
    messages.find((m) => m.role === "user" && m.text.trim() && !isSlashCommandMessage(m))?.text ??
    null;
  const previousAssistant =
    messages.find((m) => m.role === "assistant" && m.text.trim())?.text ?? null;
  return { previousUser, previousAssistant, boundary: Math.max(boundary, discontinuity) };
}

function contextKey(db: NodeSqlite.DatabaseSync, t: Turn, boundary: number) {
  const row = db
    .prepare(`SELECT a.provider_thread_id AS providerThread,
    json_extract(a.payload_json,'$.nativeThreadId') AS native,
    (SELECT max(i.updated_at) FROM orchestration_v2_projection_turn_items i
      WHERE i.thread_id=r.thread_id AND i.type='compaction' AND i.status='completed' AND i.updated_at<=?) AS compact
    FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_run_attempts a
      ON a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId') AND a.run_id=r.run_id
    WHERE r.run_id=? AND r.thread_id=? AND r.status='completed' AND a.attempt_ordinal=1
      AND EXISTS(SELECT 1 FROM orchestration_v2_projection_provider_turns p
        WHERE p.thread_id=r.thread_id AND p.run_attempt_id=a.attempt_id AND coalesce(json_extract(p.payload_json,'$.promptDropped'),0)=0)
    `)
    .get(t.created, t.run, t.thread);
  return row?.native && row.providerThread
    ? hash(JSON.stringify([t.thread, row.providerThread, row.native, boundary, row.compact]))
    : null;
}

function reconstruct(db: NodeSqlite.DatabaseSync, t: Turn) {
  const legacy = legacyInput(db, t);
  const { previousUser, previousAssistant, boundary } = previous(db, t);
  const delegatedTasks = tasksAt(db, t);
  const failed = delegatedTasks.some((task) =>
    ["failed", "interrupted", "cancelled"].includes(task.status),
  );
  const currentEvent = t.source === "return" && failed ? "failed_return" : (t.event ?? t.source);
  // Projection text precedes prompt assembly. User-written markup and code must survive.
  const input = {
    previousUser,
    previousAssistant,
    delegatedTasks,
    currentEvent,
    currentMessage: legacy.text,
  };
  return { input, legacy, context: contextKey(db, t, boundary) };
}

const secretPatterns = [
  /-----BEGIN [\w ]*PRIVATE KEY-----/iu,
  /\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{16,}|github_pat_[\w-]{12,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{10,}|AIza[\w-]{30,}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+)/u,
  /(?:bearer|basic)\s+[\w./+=-]{8,}/iu,
  /(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|password|passwd|secret|authorization|cookie|密钥|密码|令牌)["']?\s*[:=：]\s*["']?[^\s"',}]{4,}/iu,
  /[a-z]+:\/\/[^\s/:]+:[^\s/@]+@/iu,
];
export function sensitive(text: string) {
  return secretPatterns.some((pattern) => pattern.test(text));
}
type Condition = {
  scope: "general" | "specific";
  version: number;
  question: string;
  signal?: "design" | "netOp";
};
export function conditionFile(file: string | undefined, arms: readonly Version[]) {
  const name = file ?? (arms.includes("V4") ? "conditions-v2.json" : "conditions.json");
  if (
    NodePath.dirname(NodePath.resolve(home, name)) !== home ||
    !/^[\w-]+\.json$/u.test(NodePath.basename(name))
  )
    throw Error("Choose a JSON file in the private catalog directory.");
  return NodePath.basename(name);
}
function catalog(db: NodeSqlite.DatabaseSync, file: string) {
  const conditions = read<Record<string, Condition>>(home, file);
  const decode = Schema.decodeUnknownSync(Schema.fromJsonString(TasteEntry));
  const entries = db
    .prepare("SELECT body FROM vibeboss_taste_entries WHERE scene_checked=1 ORDER BY rowid DESC")
    .all()
    .map((row) => decode(row.body))
    .filter(isClassified);
  if (!entries.length || entries.length !== Object.keys(conditions).length)
    throw Error("Catalog changed. Review conditions before a new sample.");
  for (const e of entries) {
    const condition = conditions[e.id];
    if (
      !condition ||
      condition.version !== e.version ||
      !["general", "specific"].includes(condition.scope) ||
      !condition.question?.trim() ||
      (condition.signal !== undefined && !["design", "netOp"].includes(condition.signal)) ||
      (condition.signal === "design" && (condition.scope !== "general" || e.scene !== "ui")) ||
      !/^[\w-]+$/u.test(e.id)
    )
      throw Error("Missing, stale or invalid conditions.");
    if (
      [e.title, e.recallWhen, e.avoid, e.want, e.scriptable ?? "", condition.question].some(
        sensitive,
      )
    )
      throw Error("Credential pattern in catalog. Review locally.");
  }
  return { entries, conditions };
}

export function dataset(db: NodeSqlite.DatabaseSync, dir: string, file = "conditions.json") {
  const { entries, conditions } = catalog(db, conditionFile(file, []));
  const turns = loadTurns(db, dir);
  const cases = turns.flatMap((t) => {
    const { input, legacy, context } = reconstruct(db, t);
    const fragments = [
      legacy.text,
      ...legacy.recent,
      input.previousUser,
      input.previousAssistant,
      ...input.delegatedTasks.flatMap((task) => [task.prompt, task.result]),
    ];
    if (fragments.some((value) => value && sensitive(value))) return [];
    return [{ id: t.id, group: t.group, weight: t.weight, context, input, legacy }];
  });
  const memories = entries.map(
    ({ id, scene, title, recallWhen, avoid, want, scriptable, version }) => ({
      id,
      scene,
      title,
      recallWhen,
      avoid,
      want,
      scriptable,
      version,
    }),
  );
  const fingerprint = hash(JSON.stringify([memories, cases]));
  return {
    entries,
    conditions,
    memories,
    cases,
    fingerprint,
    sampled: turns.length,
    excluded: turns.length - cases.length,
  };
}
export type Dataset = ReturnType<typeof dataset>;

const originalArms = ["V0", "V0+", "V1", "V2", "V3a", "V3b"] as const;
export const versions = [...originalArms, "V4"] as const;
export type Version = (typeof versions)[number];
export function parseArms(value?: string) {
  if (value === undefined) return [...originalArms] as Version[];
  const arms = value.split(",").map((token) => {
    const version = versions.find((v) => v === token.trim());
    if (!version) throw Error("Unknown replay arm.");
    return version;
  });
  if (new Set(arms).size !== arms.length) throw Error("Duplicate replay arm.");
  return arms;
}

type Snapshot = { fingerprint: string; rows: SignalRows };
export function captureSignals(db: NodeSqlite.DatabaseSync, dir: string, data: Dataset) {
  const file = "signals.json";
  const ids = read<{ cases: { id: string }[] }>(dir, "sample.json").cases.map((t) => t.id);
  const exists = NodeFS.existsSync(NodePath.join(dir, file));
  const snapshot = exists
    ? read<Snapshot>(dir, file)
    : {
        fingerprint: data.fingerprint,
        rows: signalRows(db, loadTurns(db, dir)),
      };
  if (snapshot.fingerprint !== data.fingerprint)
    throw Error("Signal snapshot belongs to a different dataset.");
  const sampled = signalCounts(snapshot.rows, ids);
  if (!exists) save(dir, file, snapshot);
  return {
    sampled,
    eligible: signalCounts(
      snapshot.rows,
      data.cases.map((t) => t.id),
    ),
  };
}

const outputs: Record<TasteScene, string> = {
  ui: "界面布局、视觉或交互原型",
  uiCopy: "产品界面文案",
  doc: "文档、需求、方案或报告正文",
  diagram: "流程图、架构图等结构图",
  table: "数据表格或图表",
  slides: "演示文稿",
  message: "面向他人的消息、邮件或发布说明",
  video: "视频或动效",
  image: "图片、插画或封面",
  code: "代码、脚本、命令或提交说明",
};
type Input = Dataset["cases"][number];

// Bound only for a known endpoint limit. Keep the structure and both ends of each long field.
function fullState(input: Input["input"], limit?: number) {
  const full = JSON.stringify(input);
  if (limit === undefined || full.length <= limit) return full;
  let left = 1,
    right = full.length;
  let best = "";
  while (left <= right) {
    const n = Math.floor((left + right) / 2);
    const value = JSON.stringify(input, (_key, v: unknown) =>
      typeof v === "string" && v.length > 2 * n + 1
        ? v.slice(0, n).toWellFormed() + "…" + v.slice(-n).toWellFormed()
        : v,
    );
    if (value.length > limit) right = n - 1;
    else {
      best = value;
      left = n + 1;
    }
  }
  if (!best) throw Error("Input limit cannot hold the event structure.");
  return best;
}

type Source = "template" | "prepared";
// V0+ changes only the judge input. Candidate order breaks ties at the selection limit.
export function candidatesFor(data: Dataset, t: Input, version: Version) {
  if (version === "V4")
    return { candidates: data.entries, wordMatches: [], scenes: new Set<TasteScene>() };
  return Selection.prepareCandidates(
    data.entries,
    t.legacy.text,
    version !== "V0" && version !== "V0+",
  );
}

export function prepare(
  data: Dataset,
  t: Input,
  version: Version,
  limit?: number,
  v2Source: Source = "prepared",
) {
  const baseline = version === "V0";
  const pool = candidatesFor(data, t, version);
  const state = baseline
    ? Selection.legacyState(t.legacy.text, t.legacy.recent)
    : fullState(t.input, limit);
  const template = version === "V3a" || (version === "V2" && v2Source === "template");
  const questions =
    version === "V0" || version === "V0+"
      ? Selection.questionsFor(pool)
      : [
          ...Array.from(
            pool.scenes,
            (scene) =>
              [
                `scene:${scene}`,
                `仅判断当前智能体接下来这一轮是否要创建、修改或按明确要求评审${outputs[scene]}？仅引用、原样搬运、验证是否完成、收到成员交回或汇报进度均不算。`,
              ] as const,
          ),
          ...pool.candidates
            .filter(
              (e) =>
                version === "V3a" ||
                version === "V3b" ||
                version === "V4" ||
                (version === "V2" && data.conditions[e.id]!.scope === "specific"),
            )
            .map(
              (e) =>
                [
                  `entry:${e.id}`,
                  template
                    ? `当前处理这一轮的智能体，接下来的工作是否属于：${e.recallWhen}？`
                    : "只考虑当前智能体这一轮的工作，排除仅在引用或成员交回中出现的内容。" +
                      data.conditions[e.id]!.question,
                ] as const,
            ),
        ];
  if (!questions.length || questions.length > 512) throw Error("Invalid question count.");
  return { state, questions, pool };
}

export type Observation = {
  order: "forward" | "reverse";
  sent: boolean;
  status: string;
  elapsedMs: number;
  scores: Readonly<Record<string, number>> | null;
};
export type Replay = {
  arms?: Version[];
  conditionsFile?: string;
  v2Source: Source;
  fingerprint: string;
  conditions: string;
  protocol: "systemone" | "openaiCompatible";
  dual: boolean;
  rows: Array<{ id: string; version: Version; observations: Observation[] }>;
};

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
function connection(protocol: Replay["protocol"], model: string | undefined) {
  const baseUrl = process.env.TASTE_JUDGE_URL;
  const apiKey = process.env.TASTE_JUDGE_KEY ?? "";
  if (!model || !baseUrl || (protocol === "systemone" && !apiKey))
    throw Error("Missing explicit model, URL or key.");
  return decodeSettings({
    judgeModel:
      protocol === "systemone"
        ? { protocol, model, baseUrl, apiKey }
        : { protocol, model, generatorId: "eval" },
    textGenerators:
      protocol === "systemone"
        ? {}
        : { eval: { kind: "openaiCompatible", enabled: true, baseUrl, apiKey } },
  });
}

async function observe(
  settings: ServerSettings,
  job: ReturnType<typeof prepare>,
  order: Observation["order"],
  deadline: number,
): Promise<Observation> {
  let trace: Tracer.Span | undefined;
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      if (span.name === "VibeBossJudge.ask") trace = span;
      return span;
    },
  });
  const ordered = order === "forward" ? job.questions : [...job.questions].reverse();
  const result = await Effect.runPromise(
    judge(settings, job.state, Object.fromEntries(ordered), false, deadline, order).pipe(
      Effect.provide(Layer.mock(SecretResolver.SecretResolver)({})),
      Effect.withTracer(tracer),
    ),
  );
  if (!trace) throw Error("No request trace.");
  return {
    order,
    sent: trace.attributes.get("sent") === true,
    status: String(trace.attributes.get("status")),
    elapsedMs: Number(trace.attributes.get("elapsedMs")),
    scores: "scores" in result ? result.scores : null,
  };
}

export async function replay(
  data: Dataset,
  dir: string,
  options: {
    arms?: string | undefined;
    conditions?: string | undefined;
    v2Source?: string | undefined;
    online?: boolean | undefined;
    dual?: boolean | undefined;
    protocol?: string | undefined;
    model?: string | undefined;
    maxChars?: string | undefined;
  },
) {
  const arms = parseArms(options.arms);
  const v2Source = options.v2Source ?? "prepared";
  if (v2Source !== "template" && v2Source !== "prepared") throw Error("Invalid --v2-source.");
  const dual = options.dual ?? false;
  const limit = options.maxChars === undefined ? undefined : Number(options.maxChars);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
    throw Error("Invalid --maxChars.");
  const planned = Object.fromEntries(arms.map((v) => [v, 0]));
  const orders: Observation["order"][] = dual ? ["forward", "reverse"] : ["forward"];
  for (const t of data.cases)
    for (const version of arms) {
      prepare(data, t, version, limit, v2Source);
      planned[version]! += orders.length;
    }
  const summary = { sampled: data.sampled, excluded: data.excluded, planned };
  if (!options.online) return summary;
  const protocol = options.protocol;
  if (protocol !== "systemone" && protocol !== "openaiCompatible")
    throw Error("Specify --protocol.");
  if (NodeFS.existsSync(NodePath.join(dir, "scores.json"))) throw Error("Scores already exist.");
  const settings = connection(protocol, options.model);
  const conditions = hash(JSON.stringify(data.conditions));
  const rows: Replay["rows"] = [];
  let next = 0;
  for (const [index, t] of data.cases.entries()) {
    // Rotate the leading variant across turns so a busy interval doesn't always hit the same arm.
    for (let n = 0; n < arms.length; n++) {
      const version = arms[(index + n) % arms.length]!;
      if (DateTime.nowUnsafe().epochMilliseconds < next)
        await NodeTimersPromises.setTimeout(next - DateTime.nowUnsafe().epochMilliseconds);
      const start = DateTime.nowUnsafe().epochMilliseconds;
      next = start + orders.length * 510;
      const job = prepare(data, t, version, limit, v2Source);
      const observations = await Promise.all(
        orders.map((order) =>
          observe(settings, job, order, start + Selection.TURN_RECALL_BUDGET_MS),
        ),
      );
      rows.push({ id: t.id, version, observations });
    }
  }
  save(dir, "scores.json", {
    arms,
    conditionsFile: conditionFile(options.conditions, arms),
    fingerprint: data.fingerprint,
    conditions,
    protocol,
    v2Source,
    dual,
    rows,
    modelHash: hash(options.model!),
    maxChars: limit ?? null,
  });
  return summary;
}
