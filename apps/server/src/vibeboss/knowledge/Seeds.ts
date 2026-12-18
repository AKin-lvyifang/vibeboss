import type { OrchestrationV2Run } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../config.ts";
import { listCategories, localAccess } from "../KnowledgeSelection.ts";
import { ownerMessageFilter } from "../ownerMessages.ts";
import { briefConfirmation, notConfirmation } from "./Confirmation.ts";
import { cutoff, enqueue } from "./ConversationSchedule.ts";
import { identifyLibrary } from "./GeneratedIndex.ts";
import type { Library } from "./GeneratedJournal.ts";
import { register } from "./SeedHook.ts";

const Categories = Schema.fromJsonString(Schema.Array(Schema.String));
const encodeCategories = Schema.encodeSync(Categories);
const decodeCategories = Schema.decodeUnknownOption(Categories);
type Scope = { threadId: string; projectId: string | null };
export type Seed = {
  seq: number;
  role: "user" | "assistant";
  run_id: string | null;
  turn_item_id: string | null;
  truncated: number;
  library: string;
  thread_id: string;
  thread_title: string;
  project_id: string | null;
  project_title: string | null;
  message_id: string;
  text: string;
  created_at: string;
  deferred_at: string | null;
  categories: readonly string[];
};
type Message = {
  message_id: string;
  thread_id: string;
  project_id: string | null;
  text: string;
  created_at: string;
};

export const access = Effect.fn("KnowledgeSeeds.access")(
  function* (scope: Scope) {
    const grant = yield* localAccess(scope);
    if (!grant) return null;
    const library = yield* identifyLibrary(grant.folder);
    const categories = (yield* listCategories(grant.folder)).filter(
      (category) =>
        (grant.categories === null || grant.categories.includes(category)) &&
        !category.startsWith(".") &&
        !/[\\/:\0]/u.test(category),
    );
    if (grant.categories === null && !categories.includes("未整理")) categories.push("未整理");
    return categories.length ? { library, categories } : null;
  },
  Effect.orElseSucceed(() => null),
);

const control = /^\s*(?:\/\S+|\[VibeBoss:|<project_memory>|<system-reminder>)/iu;
// Keep offsets in the original text. A skipped credential line must never
// become part of a larger quotation when joining paragraphs.
function* safeLines(text: string) {
  let privateBlock = false;
  for (const line of text.matchAll(/[^\r\n]+/gu)) {
    if (/-----BEGIN .*PRIVATE KEY-----/.test(line[0])) privateBlock = true;
    if (privateBlock) {
      if (/-----END .*PRIVATE KEY-----/.test(line[0])) privateBlock = false;
      continue;
    }
    if (
      /(?:密码|密钥|验证码|口令|password|api[_ -]?key|secret|access[_ -]?token|authorization|bearer\s|sk-[\w-]{10,}|gh[pousr]_\w+)/iu.test(
        line[0],
      )
    )
      continue;
    yield line;
  }
}

function excerpts(text: string, awaiting: boolean) {
  const parts: { offset: number; text: string }[] = [];
  for (const line of safeLines(text)) {
    for (const match of line[0].matchAll(/[^。！？；!?;]+[。！？；!?;]*/gu)) {
      const phrase = match[0].trim();
      if (!phrase || notConfirmation(phrase) || (!awaiting && briefConfirmation(phrase))) continue;
      const offset = line.index + match.index + match[0].indexOf(phrase);
      for (let pos = 0; pos < phrase.length;) {
        let end = Math.min(pos + 2000, phrase.length);
        if (/[\uDC00-\uDFFF]/u.test(phrase[end] ?? "")) end--;
        parts.push({ offset: offset + pos, text: phrase.slice(pos, end) });
        pos = end;
      }
    }
  }
  return parts;
}

function replyParts(text: string) {
  const parts: { offset: number; text: string }[] = [];
  let end = Math.min(3000, text.length);
  if (/[\uDC00-\uDFFF]/u.test(text[end] ?? "")) end--;
  const prefix = text.slice(0, end);
  for (const line of safeLines(prefix)) {
    const value = line[0].trim();
    if (!value) continue;
    const start = line.index + line[0].indexOf(value);
    for (let pos = 0; pos < value.length;) {
      let next = Math.min(pos + 1000, value.length);
      if (/[\uDC00-\uDFFF]/u.test(value[next] ?? "")) next--;
      const offset = start + pos;
      const previous = parts.at(-1);
      // Bound the per-seed overhead even for a reply with hundreds of tiny list items.
      if (
        parts.length >= 16 &&
        previous &&
        start + next - previous.offset <= 1000 &&
        !text.slice(previous.offset + previous.text.length, offset).trim()
      ) {
        previous.text = text.slice(previous.offset, start + next);
      } else {
        if (parts.length >= 32) return { parts, truncated: true };
        parts.push({ offset, text: value.slice(pos, next) });
      }
      pos = next;
    }
  }
  return { parts, truncated: end < text.length };
}

const mainOwner = (sql: SqlClient.SqlClient) => sql`${ownerMessageFilter(sql)}
  AND json_extract(t.payload_json,'$.lineage.parentThreadId') IS NULL
  AND coalesce(json_extract(t.payload_json,'$.lineage.sideChat'),0)=0
  AND coalesce(json_extract(t.payload_json,'$.lineage.workflowStep'),0)=0
  AND json_extract(t.payload_json,'$.workflowRun') IS NULL
  AND json_extract(m.payload_json,'$.creationSource') IN ('web','mobile')
  AND json_extract(m.payload_json,'$.idleCompaction') IS NULL
  AND json_extract(m.payload_json,'$.notification') IS NULL
  AND json_extract(m.payload_json,'$.delegatedCompletion') IS NULL
  AND json_extract(m.payload_json,'$.workflowScript') IS NULL`;

const capture = Effect.fn("KnowledgeSeeds.capture")(function* (
  sql: SqlClient.SqlClient,
  ids: readonly string[],
) {
  const messages = yield* sql<Message>`SELECT m.thread_id,m.message_id,t.project_id,m.created_at,
      json_extract(m.payload_json,'$.text') AS text
    FROM orchestration_v2_projection_messages m
    JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id
    WHERE m.message_id IN ${sql.in(ids)} AND ${mainOwner(sql)}
    ORDER BY m.created_at,m.message_id`;
  for (const m of messages) {
    if (!m.text || control.test(m.text)) continue;
    const grant = yield* access({ threadId: m.thread_id, projectId: m.project_id });
    if (!grant) continue;
    const categories = encodeCategories(grant.categories);
    yield* sql`INSERT OR IGNORE INTO vibeboss_kb_reply_grants(thread_id,message_id,project_id,library,categories,created_at)
      VALUES(${m.thread_id},${m.message_id},${m.project_id},${grant.library.key},${categories},${m.created_at})`;
    const [awaiting] = yield* sql`SELECT 1 FROM vibeboss_kb_seeds s
      WHERE s.library=${grant.library.key} AND s.thread_id=${m.thread_id} AND s.role='assistant'
        AND s.deferred_at>${yield* cutoff} AND s.created_at<${m.created_at}
        AND EXISTS(SELECT 1 FROM json_each(s.categories) WHERE value IN (SELECT value FROM json_each(${categories}))) LIMIT 1`;
    const parts = excerpts(m.text, !!awaiting);
    for (const part of parts)
      yield* sql`INSERT OR IGNORE INTO vibeboss_kb_seeds(library,project_id,thread_id,message_id,offset,text,categories,created_at)
        VALUES(${grant.library.key},${m.project_id},${m.thread_id},${m.message_id},${part.offset},${part.text},${categories},${m.created_at})`;
    if (parts.length) yield* enqueue(sql, grant.library.key, m.thread_id, m.created_at);
  }
});

// Claim the dispatch snapshot just once, including on failure. Repeated terminal
// events (for example a later checkpoint) cannot replay an already consumed reply.
const captureReply = Effect.fn("KnowledgeSeeds.captureReply")(function* (
  sql: SqlClient.SqlClient,
  run: OrchestrationV2Run,
) {
  const [sent] = yield* sql<{ library: string; project_id: string | null; categories: string }>`
    DELETE FROM vibeboss_kb_reply_grants WHERE thread_id=${run.threadId} AND message_id=${run.userMessageId}
    RETURNING library,project_id,categories`;
  if (!sent || run.status !== "completed" || !run.completedAt || run.delegatedTaskId) return;
  const [item] = yield* sql<{ turn_item_id: string; message_id: string; text: string }>`
    SELECT i.turn_item_id,json_extract(i.payload_json,'$.messageId') AS message_id,
      json_extract(i.payload_json,'$.text') AS text
    FROM orchestration_v2_projection_turn_items i
    JOIN orchestration_v2_projection_threads t ON t.thread_id=i.thread_id
    JOIN orchestration_v2_projection_messages m ON m.thread_id=i.thread_id AND m.message_id=${run.userMessageId}
    LEFT JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=${run.activeAttemptId}
    WHERE i.thread_id=${run.threadId} AND i.run_id=${run.id} AND i.type='assistant_message'
      AND i.parent_item_id IS NULL AND i.status='completed' AND t.project_id IS ${sent.project_id}
      AND (i.provider_thread_id IS NULL OR i.provider_thread_id=${run.providerThreadId})
      AND (a.provider_turn_id IS NULL OR i.provider_turn_id=a.provider_turn_id)
      AND json_extract(i.payload_json,'$.streaming')=0
      AND json_extract(i.payload_json,'$.delivery') IS NULL
      AND coalesce(json_extract(i.payload_json,'$.phase'),'final_answer')='final_answer'
      AND length(trim(json_extract(i.payload_json,'$.text')))>0 AND ${mainOwner(sql)}
    ORDER BY coalesce(json_extract(i.payload_json,'$.phase')='final_answer',0) DESC, i.ordinal DESC LIMIT 1`;
  if (!item?.text || !item.message_id || control.test(item.text)) return;
  const grant = yield* access({ threadId: run.threadId, projectId: sent.project_id });
  if (grant?.library.key !== sent.library) return;
  const previous = Option.getOrUndefined(decodeCategories(sent.categories));
  const shared = grant.categories.filter((c) => previous?.includes(c));
  if (!shared.length) return;
  const categories = encodeCategories(shared);
  const at = DateTime.formatIso(run.completedAt);
  const { parts, truncated } = replyParts(item.text);
  // Only a later owner message can make this material actionable. Do not start a timer.
  for (const part of parts)
    yield* sql`INSERT OR IGNORE INTO vibeboss_kb_seeds(library,project_id,thread_id,message_id,offset,text,categories,created_at,
      role,run_id,turn_item_id,truncated,deferred_at)
      VALUES(${sent.library},${sent.project_id},${run.threadId},${item.message_id},${part.offset},${part.text},${categories},${at},
        'assistant',${run.id},${item.turn_item_id},${truncated ? 1 : 0},${at})`;
});

// Keep the active SQL transaction provided by the event sink. Capture only the
// filesystem services; do not carry the boot fiber's transaction into the hook.
export const start = Effect.fn("KnowledgeSeeds.start")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* register(sql, (input) =>
    ("ids" in input ? capture(sql, input.ids) : captureReply(sql, input.run)).pipe(
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.catch(() => Effect.logWarning("Knowledge conversation capture skipped")),
    ),
  );
});

export const pending = Effect.fn("KnowledgeSeeds.pending")(function* (
  lib: Library,
  threadId?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const until = yield* cutoff;
  const rows = yield* sql<Omit<Seed, "categories"> & { categories: string }>`
    SELECT s.seq,s.library,s.role,s.run_id,s.turn_item_id,s.truncated,s.thread_id,t.title AS thread_title,s.project_id,p.title AS project_title,
      s.message_id,s.text,s.created_at,s.categories,s.deferred_at
    FROM vibeboss_kb_seeds s
    JOIN orchestration_v2_projection_threads t ON t.thread_id=s.thread_id AND s.project_id IS t.project_id
    LEFT JOIN orchestration_v2_projection_runs r ON r.run_id=s.run_id AND r.thread_id=s.thread_id
    LEFT JOIN orchestration_v2_projection_turn_items i ON i.turn_item_id=s.turn_item_id
      AND i.run_id=s.run_id AND i.thread_id=s.thread_id
    JOIN orchestration_v2_projection_messages m ON m.thread_id=s.thread_id AND m.message_id=
      CASE WHEN s.role='user' THEN s.message_id ELSE json_extract(r.payload_json,'$.userMessageId') END
    LEFT JOIN projection_projects p ON p.project_id=t.project_id
    WHERE s.library=${lib.key} AND (${threadId ?? null} IS NULL OR s.thread_id=${threadId ?? null})
      AND (s.deferred_at IS NULL OR s.deferred_at>${until})
      AND ${mainOwner(sql)} AND (
        (s.role='user' AND instr(json_extract(m.payload_json,'$.text'),s.text)>0)
        OR (s.role='assistant' AND r.status='completed' AND i.status='completed' AND i.type='assistant_message'
          AND json_extract(i.payload_json,'$.messageId')=s.message_id
          AND json_extract(i.payload_json,'$.streaming')=0 AND json_extract(i.payload_json,'$.delivery') IS NULL
          AND coalesce(json_extract(i.payload_json,'$.phase'),'final_answer')='final_answer'
          AND instr(json_extract(i.payload_json,'$.text'),s.text)>0))
    ORDER BY s.seq`;
  const grants = new Map<string, readonly string[]>();
  const result: Seed[] = [];
  for (const row of rows) {
    if (!grants.has(row.thread_id)) {
      const current = yield* access({ threadId: row.thread_id, projectId: row.project_id });
      grants.set(row.thread_id, current?.library.key === lib.key ? current.categories : []);
    }
    const original = Option.getOrUndefined(decodeCategories(row.categories));
    const categories = grants.get(row.thread_id)!.filter((c) => original?.includes(c));
    if (categories.length) result.push({ ...row, categories });
  }
  return result;
});

export const threadAccess = Effect.fn("KnowledgeSeeds.threadAccess")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [thread] = yield* sql<{
    project_id: string | null;
  }>`SELECT project_id FROM orchestration_v2_projection_threads WHERE thread_id=${threadId} AND deleted_at IS NULL`;
  return thread ? yield* access({ threadId, projectId: thread.project_id }) : null;
});
