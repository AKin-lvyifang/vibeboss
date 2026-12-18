// oxlint-disable effecttsgo/node-builtin-import -- globally unique durable batch identifiers.
import * as NodeCrypto from "node:crypto";
import { briefConfirmation } from "./Confirmation.ts";
import { type KnowledgeCorrection, VibeBossError } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { forkParked } from "../../serverActivation.ts";
import { readFolder } from "../Knowledge.ts";
import { GENERATED_DIR } from "../KnowledgeNaming.ts";
import { type Job, ready, settle } from "./ConversationSchedule.ts";
import { digest, parseGenerated } from "./GeneratedFormat.ts";
import { identifyLibrary, rebuild, scan } from "./GeneratedIndex.ts";
import { planTopics, signature } from "./TopicPlan.ts";

export type Library = { root: string; key: string };
export type Change = {
  id: string;
  path: string;
  before: string | null;
  after: string | null;
  manual?: boolean;
  undoOf?: string;
  restoredFrom?: string;
  skip?: string;
};
export type ConversationRun = {
  truncatedReplies: number;
  job?: Job;
  threadId: string;
  threadTitle: string;
  reworded: boolean;
  projectId: string | null;
  projectTitle: string | null;
  completed: readonly number[];
  deferred: readonly number[];
  corrections: readonly (KnowledgeCorrection & { entryId: string })[];
};
export type Progress = {
  path: string;
  stamp: string;
  revision: string;
  status: "empty" | "split" | "deferred";
  limit?: { reason: string; calls: number; processed: number; total: number };
};

export const invalid = (detail: string) => new VibeBossError({ detail });
const isKnowledgeError = Schema.is(VibeBossError);
export const failure = (cause: unknown) =>
  isKnowledgeError(cause)
    ? cause
    : new VibeBossError({ detail: "知识库更新未完成，请检查文件后重试。", cause });
export const exclusive = Semaphore.makeUnsafe(1).withPermits(1);
export const conflict = "文件已手改、移动或编号冲突，已保留现有内容。";

export const currentLibrary = Effect.fn("KnowledgePoints.currentLibrary")(function* () {
  const folder = yield* readFolder();
  if (!folder) return yield* invalid("尚未设置知识库。");
  return yield* identifyLibrary(folder);
});

export const normalize = (text: string) =>
  text.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
export const quoteKey = (text: string) => digest(normalize(text));
export const factKeys = (point: { title: string; aliases: readonly string[]; scope: string }) => [
  ...new Set(
    [point.title, ...point.aliases].map((name) =>
      digest(normalize(point.scope) + "\0" + normalize(name)),
    ),
  ),
];

const stat = (fs: FileSystem.FileSystem, file: string) =>
  fs.lstat(file).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
  );

// Validate every directory before descending. In particular never follow a link created
// by an editor or sync tool between preparing the journal and resuming it after restart.
export const inspect = Effect.fn("KnowledgePoints.inspect")(function* (
  lib: Library,
  relative: string,
  create = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const parts = relative.split("/");
  if (
    parts.length !== 4 ||
    parts[1] !== GENERATED_DIR ||
    (parts[2] !== "知识点" && parts[2] !== "主题") ||
    parts.some((p) => !p || p.startsWith(".") || /[\\:\0]/.test(p)) ||
    !/\.md$/i.test(relative) ||
    parts[0] === GENERATED_DIR
  )
    return null;
  let dir = lib.root;
  for (const segment of parts.slice(0, -1)) {
    dir = path.join(dir, segment);
    let info = yield* stat(fs, dir);
    if (!info && create) {
      yield* fs.makeDirectory(dir);
      info = yield* stat(fs, dir);
    }
    if (info?.type !== "Directory" || (yield* fs.realPath(dir)) !== dir) return null;
  }
  const absolute = path.join(dir, parts[3]!);
  const info = yield* stat(fs, absolute);
  if (!info) return { absolute, dir, text: null };
  if (info.type !== "File" || (yield* fs.realPath(absolute)) !== absolute) return null;
  return { absolute, dir, text: yield* fs.readFileString(absolute) };
});

type Row = {
  entry_id: string;
  path: string;
  before_text: string | null;
  after_text: string | null;
  manual: number;
  undo_of: string | null;
};

const titleOf = (item: Change) =>
  parseGenerated(item.after ?? item.before ?? "")?.header.title ?? item.id;
const skip = Effect.fn("KnowledgePoints.skip")(function* (
  key: string,
  update: string,
  item: Change,
  reason: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO vibeboss_kb_skips(library,update_id,entry_id,path,title,reason)
    VALUES(${key},${update},${item.id},${item.path},${titleOf(item)},${reason})`;
});

// Publish a complete new file without clobbering an existing name. For revisions,
// compare again immediately before the atomic rename, including during recovery.
const apply = Effect.fn("KnowledgePoints.apply")(function* (lib: Library, row: Row) {
  const fs = yield* FileSystem.FileSystem;
  const { before_text: before, after_text: after, path } = row;
  const file = yield* inspect(lib, path, before === null);
  if (!file) return false;
  if (file.text === after) return true;
  if (file.text !== before) return false;
  if (after === null) {
    yield* fs.remove(file.absolute);
  } else {
    const temp = yield* fs.makeTempFileScoped({ directory: file.dir, prefix: ".kb-" });
    yield* fs.writeFileString(temp, after);
    const latest = yield* inspect(lib, path);
    if (!latest || latest.text !== before) return false;
    if (before === null) {
      const created = yield* fs.link(temp, file.absolute).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
      );
      if (!created) return false;
    } else {
      yield* fs.rename(temp, file.absolute);
    }
  }
  return (yield* inspect(lib, path))?.text === after;
}, Effect.scoped);

// Undoing an edit restores the earlier evidence. Do not ban that older evidence, or
// a second independent fact that happens to be expressed in the same sentence.
const exclude = Effect.fn("KnowledgePoints.exclude")(function* (
  key: string,
  update: string,
  row: Row,
) {
  const sql = yield* SqlClient.SqlClient;
  const removed = parseGenerated(row.before_text ?? "")?.header;
  const restored = parseGenerated(row.after_text ?? "")?.header;
  if (!removed) return;
  if (removed.kind === "topic") {
    yield* sql`INSERT OR IGNORE INTO vibeboss_kb_topic_exclusions(library,signature,update_id)
      VALUES(${key},${signature(row.path, removed)},${update})`;
    return;
  }
  const retained = new Set(
    restored?.sources.flatMap((s) => (s.kind === "point" ? [] : [quoteKey(s.quote)])),
  );
  for (const source of removed.sources) {
    if (source.kind === "point" || retained.has(quoteKey(source.quote))) continue;
    if (
      source.kind === "conversation" &&
      source.role !== "assistant" &&
      briefConfirmation(source.quote)
    )
      continue;
    for (const fact of factKeys(removed)) {
      yield* sql`INSERT OR IGNORE INTO vibeboss_kb_exclusions(library,fact,quote_digest,update_id)
        VALUES(${key},${fact},${quoteKey(source.quote)},${update})`;
    }
  }
});

const finish = Effect.fn("KnowledgePoints.finish")(function* (lib: Library, update: string) {
  const sql = yield* SqlClient.SqlClient;
  const { key } = lib;
  if ((yield* identifyLibrary(lib.root)).key !== key) return yield* invalid("知识库位置已变更。");
  const rows = yield* sql<Row>`SELECT entry_id,path,before_text,after_text,manual,undo_of
    FROM vibeboss_kb_changes WHERE library=${key} AND update_id=${update} ORDER BY entry_id`;
  const files = yield* scan(lib.root);
  const conflicts = new Set<string>();
  for (const row of rows) {
    const existing = files.candidates.get(row.entry_id);
    const topic =
      row.entry_id.startsWith("T-") && row.after_text ? parseGenerated(row.after_text) : null;
    if (
      topic?.header.sources.some((s) => s.kind === "point" && conflicts.has(s.id)) ||
      files.duplicates.has(row.entry_id) ||
      (existing && existing.path !== row.path) ||
      !(yield* apply(lib, row))
    )
      conflicts.add(row.entry_id);
  }
  // An editor may have changed an earlier item while a later file was being saved.
  for (const row of rows) {
    if (!conflicts.has(row.entry_id) && (yield* inspect(lib, row.path))?.text !== row.after_text)
      conflicts.add(row.entry_id);
  }
  yield* rebuild(
    lib.root,
    Effect.gen(function* () {
      for (const row of rows) {
        if (conflicts.has(row.entry_id)) {
          yield* skip(
            key,
            update,
            { id: row.entry_id, path: row.path, before: row.before_text, after: row.after_text },
            conflict,
          );
          yield* sql`INSERT OR REPLACE INTO vibeboss_kb_conflicts(library,entry_id,path)
            VALUES(${key},${row.entry_id},${row.path})`;
          yield* sql`DELETE FROM vibeboss_kb_changes WHERE library=${key} AND update_id=${update} AND entry_id=${row.entry_id}`;
        } else if (row.undo_of) yield* exclude(key, update, row);
      }
      yield* settle(key, update);
      yield* sql`UPDATE vibeboss_kb_updates SET status='committed' WHERE library=${key} AND id=${update}`;
    }),
  );
});

export const resume = Effect.fn("KnowledgePoints.resume")(function* (
  lib: Library,
  thread?: string,
  onFailure?: Effect.Effect<void, SqlError, SqlClient.SqlClient>,
) {
  const sql = yield* SqlClient.SqlClient;
  // An automatic attempt can retry only its own journal, never a document,
  // a manual undo or a failed write belonging to another conversation.
  const pending = yield* sql<{ id: string }>`SELECT u.id FROM vibeboss_kb_updates u
    WHERE u.library=${lib.key} AND u.status='pending' AND (${thread ?? null} IS NULL OR EXISTS(
      SELECT 1 FROM vibeboss_kb_conversations c JOIN vibeboss_kb_seed_receipts r
        ON c.library=r.library AND c.update_id=r.update_id
      WHERE c.library=u.library AND c.update_id=u.id AND c.thread_id=${thread ?? null}
    )) ORDER BY u.seq`;
  for (const row of pending)
    yield* finish(lib, row.id).pipe(Effect.tapError(() => onFailure ?? Effect.void));
  return pending;
});

// The transaction has finished before any target file is touched. A missed acknowledgment
// can always be retried from the immutable before/after images without another model call.
export const publish = Effect.fn("KnowledgePoints.publish")(function* (
  lib: Library,
  changes: readonly Change[],
  sources: readonly Progress[] = [],
  conversation?: ConversationRun,
) {
  const sql = yield* SqlClient.SqlClient;
  const key = lib.key;
  const items = [...changes, ...(yield* planTopics(lib, changes, sources))];
  const update = NodeCrypto.randomUUID();
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql.withTransaction(
    Effect.gen(function* () {
      if (conversation?.job && !(yield* ready(conversation.job)))
        return yield* invalid("会话已继续，保留原话稍后整理。");
      yield* sql`INSERT INTO vibeboss_kb_updates(library,id,created_at,status) VALUES(${key},${update},${now},${items.length ? "pending" : "committed"})`;
      for (const item of items) {
        if (item.skip) {
          yield* skip(key, update, item, item.skip);
          continue;
        }
        yield* sql`INSERT INTO vibeboss_kb_changes(library,update_id,entry_id,path,before_text,after_text,after_digest,manual,undo_of)
          VALUES(${key},${update},${item.id},${item.path},${item.before},${item.after},
            ${item.after === null ? null : digest(item.after)},${item.manual ? 1 : 0},${item.undoOf ?? null})`;
        // The restored body has a new revision and digest. Attach the exact prior
        // evidence to that revision without replaying the old batch's other items.
        if (item.restoredFrom) {
          yield* sql`INSERT INTO vibeboss_kb_conversations(library,update_id,thread_id,thread_title,project_id,project_title,deferred,reworded)
            SELECT library,${update},thread_id,thread_title,project_id,project_title,0,0
            FROM vibeboss_kb_conversations WHERE library=${key} AND update_id=${item.restoredFrom}`;
          yield* sql`INSERT INTO vibeboss_kb_corrections(library,update_id,entry_id,path,revision,original,replacement,changed_at)
            SELECT library,${update},entry_id,path,revision,original,replacement,changed_at
            FROM vibeboss_kb_corrections WHERE library=${key} AND update_id=${item.restoredFrom} AND entry_id=${item.id}`;
        }
        yield* sql`DELETE FROM vibeboss_kb_terms WHERE library=${key} AND entry_id=${item.id}`;
        yield* sql`DELETE FROM vibeboss_kb_topics WHERE library=${key} AND entry_id=${item.id}`;
        yield* sql`DELETE FROM vibeboss_kb_files WHERE library=${key} AND entry_id=${item.id}`;
        yield* sql`DELETE FROM vibeboss_kb_aliases WHERE library=${key} AND entry_id=${item.id}`;
        yield* sql`DELETE FROM vibeboss_kb_links WHERE library=${key} AND entry_id=${item.id}`;
      }
      if (conversation) {
        const { threadId, threadTitle, projectId, projectTitle, completed, deferred, corrections } =
          conversation;
        yield* sql`INSERT INTO vibeboss_kb_conversations(library,update_id,thread_id,thread_title,project_id,project_title,deferred,reworded,truncated_replies)
          VALUES(${key},${update},${threadId},${threadTitle},${projectId},${projectTitle},${deferred.length},${conversation.reworded ? 1 : 0},${conversation.truncatedReplies})`;
        for (const c of corrections)
          yield* sql`INSERT INTO vibeboss_kb_corrections(library,update_id,entry_id,path,revision,original,replacement,changed_at)
            VALUES(${key},${update},${c.entryId},${c.path},${c.revision},${c.original},${c.replacement},${c.changedAt})`;
        const ids = [...completed, ...deferred];
        if (ids.length) {
          const time = deferred.length
            ? sql`CASE WHEN seq IN ${sql.in(deferred)} THEN ${now} END`
            : sql`NULL`;
          yield* sql`INSERT INTO vibeboss_kb_seed_receipts(library,update_id,seq,deferred_at)
            SELECT library,${update},seq,${time} FROM vibeboss_kb_seeds
            WHERE library=${key} AND thread_id=${threadId} AND seq IN ${sql.in(ids)}`;
        }
        if (!items.length) yield* settle(key, update);
      }
      for (const source of sources) {
        if (source.limit) {
          const { reason, calls, processed, total } = source.limit;
          yield* sql`INSERT INTO vibeboss_kb_limits(library,update_id,path,reason,calls,processed,total)
            VALUES(${key},${update},${source.path},${reason},${calls},${processed},${total})`;
        }
        // The journal now owns the complete plan. Retain the call count, not the model replies.
        yield* sql`UPDATE vibeboss_kb_chunks SET reply=NULL WHERE library=${key} AND path=${source.path} AND reply IS NOT NULL`;
        yield* sql`INSERT INTO vibeboss_kb_sources(library,path,stamp,revision,status,update_id)
        VALUES(${key},${source.path},${source.stamp},${source.revision},${source.status},${update})
        ON CONFLICT(library,path) DO UPDATE SET stamp=excluded.stamp,revision=excluded.revision,
          status=excluded.status,update_id=excluded.update_id`;
      }
    }),
  );
  if (items.length) yield* finish(lib, update);
  return update;
});

export const recover = Effect.fn("KnowledgePoints.recover")(function* () {
  const folder = yield* readFolder();
  if (!folder) return;
  const lib = yield* identifyLibrary(folder);
  yield* resume(lib);
  const sql = yield* SqlClient.SqlClient;
  // The first startup after migration 166 may have an existing file index but no body terms.
  const [unindexed] = yield* sql`SELECT 1 FROM vibeboss_kb_files f
    WHERE f.library=${lib.key} AND NOT EXISTS (
      SELECT 1 FROM vibeboss_kb_terms t WHERE t.library=f.library AND t.entry_id=f.entry_id
    ) LIMIT 1`;
  if (unindexed) yield* rebuild(lib.root);
}, exclusive);

// getState can be called with orchestration:read. Rebuild only derived rows,
// leaving pending batches hidden until a writer can safely replay them.
export const refreshIndex = Effect.fn("KnowledgePoints.refreshIndex")(function* (folder: string) {
  const lib = yield* identifyLibrary(folder);
  if ((yield* currentLibrary()).key !== lib.key) return;
  yield* rebuild(lib.root);
}, exclusive);

// Only a write-authorized, library-wide organize reconciles external edits and removals.
export const reconcileTopics = Effect.fn("KnowledgePoints.reconcileTopics")(function* (
  lib: Library,
) {
  if ((yield* currentLibrary()).key !== lib.key) return;
  yield* rebuild(lib.root);
  const changes = yield* planTopics(lib, [], [], "all");
  if (changes.length) return yield* publish(lib, changes);
});

export const start = () =>
  forkParked(
    recover().pipe(
      Effect.catch((cause) => Effect.logWarning("Knowledge file recovery deferred", cause)),
    ),
  );
