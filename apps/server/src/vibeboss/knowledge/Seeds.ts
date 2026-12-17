import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../config.ts";
import { listCategories, localAccess } from "../KnowledgeSelection.ts";
import { ownerMessageFilter } from "../ownerMessages.ts";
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

// Split only at original boundaries and keep offsets, so filtering a mixed message
// never turns the remaining pieces into a new sentence.
function excerpts(text: string) {
  const parts: { offset: number; text: string }[] = [];
  if (/^\s*(?:\/\S+|\[VibeBoss:|<project_memory>|<system-reminder>)/iu.test(text)) return parts;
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
    for (const match of line[0].matchAll(/[^。！？；!?;]+[。！？；!?;]*/gu)) {
      const phrase = match[0].trim();
      if (!phrase || /^(?:好[的吧]?|同意|确认|通过|可以|ok|收到|继续)[。！？.!]*$/iu.test(phrase))
        continue;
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

const capture = Effect.fn("KnowledgeSeeds.capture")(function* (
  sql: SqlClient.SqlClient,
  ids: readonly string[],
) {
  const messages = yield* sql<Message>`SELECT m.thread_id,m.message_id,t.project_id,m.created_at,
      json_extract(m.payload_json,'$.text') AS text
    FROM orchestration_v2_projection_messages m
    JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id
    WHERE m.message_id IN ${sql.in(ids)} AND ${ownerMessageFilter(sql)}
      AND json_extract(m.payload_json,'$.idleCompaction') IS NULL
      AND json_extract(m.payload_json,'$.notification') IS NULL
      AND json_extract(m.payload_json,'$.delegatedCompletion') IS NULL
    ORDER BY m.created_at,m.message_id`;
  for (const m of messages) {
    if (!m.text) continue;
    const grant = yield* access({ threadId: m.thread_id, projectId: m.project_id });
    if (!grant) continue;
    const categories = encodeCategories(grant.categories);
    const parts = excerpts(m.text);
    for (const part of parts)
      yield* sql`INSERT OR IGNORE INTO vibeboss_kb_seeds(library,project_id,thread_id,message_id,offset,text,categories,created_at)
        VALUES(${grant.library.key},${m.project_id},${m.thread_id},${m.message_id},${part.offset},${part.text},${categories},${m.created_at})`;
    if (parts.length) yield* enqueue(sql, grant.library.key, m.thread_id, m.created_at);
  }
});

// Keep the active SQL transaction provided by the event sink. Capture only the
// filesystem services; do not carry the boot fiber's transaction into the hook.
export const start = Effect.fn("KnowledgeSeeds.start")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* register(sql, (ids) =>
    capture(sql, ids).pipe(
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
    SELECT s.seq,s.thread_id,t.title AS thread_title,s.project_id,p.title AS project_title,
      s.message_id,s.text,s.created_at,s.categories,s.deferred_at
    FROM vibeboss_kb_seeds s
    JOIN orchestration_v2_projection_threads t ON t.thread_id=s.thread_id AND s.project_id IS t.project_id
    JOIN orchestration_v2_projection_messages m ON m.message_id=s.message_id AND m.thread_id=s.thread_id
    LEFT JOIN projection_projects p ON p.project_id=t.project_id
    WHERE s.library=${lib.key} AND (${threadId ?? null} IS NULL OR s.thread_id=${threadId ?? null})
      AND (s.deferred_at IS NULL OR s.deferred_at>${until})
      AND ${ownerMessageFilter(sql)} AND instr(json_extract(m.payload_json,'$.text'),s.text)>0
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
