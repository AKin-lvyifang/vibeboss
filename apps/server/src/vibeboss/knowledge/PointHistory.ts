import {
  type KnowledgeChangeDetail,
  type KnowledgeChangeInput,
  type KnowledgeEditInput,
  type KnowledgeEditTopicInput,
  type KnowledgeCorrection,
  type KnowledgeUpdates,
  type KnowledgeUpdatesInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { digest, parseGenerated, renderGenerated } from "./GeneratedFormat.ts";
import { verifyDocument } from "./Inventory.ts";
import { threadAccess } from "./Seeds.ts";
import { rebuild } from "./GeneratedIndex.ts";
import { planTopics } from "./TopicPlan.ts";
import {
  currentLibrary,
  exclusive,
  failure,
  inspect,
  invalid,
  type Library,
  publish,
  resume,
} from "./GeneratedJournal.ts";

type HistoryRow = {
  update_id: string;
  entry_id: string;
  path: string;
  before_text: string | null;
  after_text: string | null;
  undo_of: string | null;
  manual: number;
  current: number;
  reason: string | null;
  title: string | null;
  corrections: readonly KnowledgeCorrection[];
};

type Version =
  | KnowledgeChangeDetail["after"]
  | NonNullable<KnowledgeChangeDetail["topic"]>["after"];
const point = (text: string | null): Version => {
  const file = text === null ? null : parseGenerated(text);
  if (!file) return null;
  const { revision, title, type, scope, aliases, sources, topic } = file.header;
  const fields = {
    revision,
    title,
    scope,
    aliases,
    sources,
    ...(topic ? { topic } : {}),
    body: file.body.trimEnd(),
  };
  return { ...fields, type };
};

function summary(row: HistoryRow): Omit<KnowledgeChangeDetail, "before" | "after"> {
  const version = point(row.after_text ?? row.before_text);
  const source = version?.sources[0];
  return {
    ...(source?.kind === "conversation"
      ? source.role === "assistant"
        ? { origin: "confirmed_ai", confirmedAt: source.confirmedAt! }
        : { origin: "user" }
      : {}),
    corrections: row.corrections,
    entryId: row.entry_id,
    kind: row.entry_id.startsWith("T-") ? "topic" : "point",
    updateId: row.update_id,
    path: row.path,
    title: row.title ?? version?.title ?? row.entry_id,
    action:
      row.reason !== null
        ? "skipped"
        : row.undo_of
          ? "undo"
          : row.manual
            ? "edit"
            : row.before_text
              ? "revise"
              : "add",
    reason: row.reason,
    current: row.current === 1,
  };
}

// A skipped proposal never becomes the baseline for an edit, even when it is the
// most recent event mentioning that point. Pending writes invalidate stale buttons.
const history = Effect.fn("KnowledgePoints.history")(function* (
  lib: Library,
  updates: readonly string[],
  entry?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const records = yield* sql<Omit<HistoryRow, "corrections">>`
    SELECT c.update_id,c.entry_id,c.path,c.before_text,c.after_text,c.undo_of,c.manual,
      NULL AS reason,NULL AS title,
      (c.after_text IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM vibeboss_kb_changes newer JOIN vibeboss_kb_updates b
          ON newer.library=b.library AND newer.update_id=b.id
        WHERE newer.library=c.library AND newer.entry_id=c.entry_id AND b.seq>u.seq AND b.status!='aborted'
      )) AS current
    FROM vibeboss_kb_changes c JOIN vibeboss_kb_updates u ON c.library=u.library AND c.update_id=u.id
    WHERE c.library=${lib.key} AND u.status='committed' AND c.update_id IN ${sql.in(updates)}
      AND (${entry ?? null} IS NULL OR c.entry_id=${entry ?? null})
    UNION ALL
    SELECT s.update_id,s.entry_id,s.path,NULL,NULL,NULL,0,s.reason,s.title,0
    FROM vibeboss_kb_skips s JOIN vibeboss_kb_updates u ON s.library=u.library AND s.update_id=u.id
    WHERE s.library=${lib.key} AND u.status='committed' AND s.update_id IN ${sql.in(updates)}
      AND (${entry ?? null} IS NULL OR s.entry_id=${entry ?? null})
    ORDER BY path,entry_id`;
  const corrections = yield* sql<KnowledgeCorrection & { update_id: string; entry_id: string }>`
    SELECT update_id,entry_id,path,revision,original,replacement,changed_at AS changedAt FROM vibeboss_kb_corrections
    WHERE library=${lib.key} AND update_id IN ${sql.in(updates)}`;
  return records.map((row) => ({
    ...row,
    corrections:
      row.reason === null
        ? corrections
            .filter((c) => c.entry_id === row.entry_id && c.update_id === row.update_id)
            .map(({ path, revision, original, replacement, changedAt }) => ({
              path,
              revision,
              original,
              replacement,
              changedAt,
            }))
        : [],
  }));
});

// Older topic restores copied the thread of the batch that generated the topic.
// Ignore that attribution in both the history and its per-thread totals.
export const conversationBatches = (sql: SqlClient.SqlClient) => sql`(
  SELECT c.* FROM vibeboss_kb_conversations c WHERE NOT EXISTS (
    SELECT 1 FROM vibeboss_kb_changes h WHERE h.library=c.library AND h.update_id=c.update_id
      AND h.entry_id GLOB 'T-*' AND h.undo_of IS NOT NULL
  )
)`;

export const listUpdates = Effect.fn("KnowledgePoints.listUpdates")(function* (
  input: KnowledgeUpdatesInput,
) {
  const lib = yield* currentLibrary();
  const sql = yield* SqlClient.SqlClient;
  const limit = input.limit ?? 20;
  const grant = input.threadId ? yield* threadAccess(input.threadId) : null;
  if (input.threadId && grant?.library.key !== lib.key) return { updates: [], nextBefore: null };
  let stamp: string | null = null;
  if (input.originalPath) {
    if (grant && !grant.categories.includes(input.originalPath.split("/")[0]!))
      return { updates: [], nextBefore: null };
    const original = yield* verifyDocument(lib.root, input.originalPath);
    if (original.status !== "found") return { updates: [], nextBefore: null };
    stamp = original.file.stamp;
  }
  const rows = yield* sql<{
    id: string;
    created_at: string;
    seq: number;
    thread_id: string | null;
    thread_title: string | null;
    project_id: string | null;
    project_title: string | null;
    deferred: number | null;
    reworded: number | null;
    truncated_replies: number | null;
  }>`
    SELECT u.id,u.created_at,u.seq,c.thread_id,c.thread_title,c.project_id,c.project_title,c.deferred,c.reworded,c.truncated_replies
    FROM vibeboss_kb_updates u LEFT JOIN ${conversationBatches(sql)} c ON c.library=u.library AND c.update_id=u.id
    WHERE u.library=${lib.key} AND u.status='committed'
      AND (${input.threadId ?? null} IS NULL OR c.thread_id=${input.threadId ?? null})
      AND (${input.updateId ?? null} IS NULL OR u.id=${input.updateId ?? null})
      AND (${input.originalPath ?? null} IS NULL OR EXISTS(
        SELECT 1 FROM vibeboss_kb_corrections r JOIN vibeboss_kb_files f ON r.library=f.library AND r.entry_id=f.entry_id
        JOIN vibeboss_kb_sources s ON s.library=r.library AND s.path=r.path AND s.revision=r.revision AND s.stamp=${stamp}
        JOIN vibeboss_kb_changes current ON current.library=r.library AND current.update_id=r.update_id AND current.entry_id=r.entry_id
        WHERE r.library=u.library AND r.update_id=u.id AND r.path=${input.originalPath ?? null} AND current.after_digest=f.digest))
      AND u.seq<${input.before ?? Number.MAX_SAFE_INTEGER} ORDER BY u.seq DESC LIMIT ${limit + 1}`;
  if (!rows.length) return { updates: [], nextBefore: null };
  const page = rows.slice(0, limit);
  const items = yield* history(
    lib,
    page.map((row) => row.id),
  );
  const limits = yield* sql<{
    update_id: string;
    path: string;
    reason: string;
    calls: number;
    processed: number;
    total: number;
  }>`
    SELECT update_id,path,reason,calls,processed,total FROM vibeboss_kb_limits
    WHERE library=${lib.key} AND update_id IN ${sql.in(page.map((row) => row.id))} ORDER BY path`;
  return {
    updates: page.map((row) => {
      const visibleRows = items
        .filter(
          (i) =>
            i.update_id === row.id && (!grant || grant.categories.includes(i.path.split("/")[0]!)),
        )
        .filter(
          (item) =>
            !input.originalPath ||
            (item.current === 1 && item.corrections.some((c) => c.path === input.originalPath)),
        );
      const visible = visibleRows.map(summary);
      const added = visible.filter((i) => i.action === "add").length;
      // Restoring an older body publishes a new revision. Undoing an addition removes it.
      const revised = visibleRows.filter(
        (i) => i.before_text !== null && (i.undo_of === null || i.after_text !== null),
      ).length;
      const changed = added + revised;
      const topics = visible.filter((i) => i.kind === "topic" && i.action !== "skipped").length;
      const source = visible.some((i) => i.action === "edit" || i.action === "undo")
        ? ("manual" as const)
        : row.thread_id
          ? ("conversation" as const)
          : ("document" as const);
      return {
        id: row.id,
        createdAt: row.created_at,
        source,
        projectId: row.project_id,
        projectTitle: row.project_title,
        threadId: row.thread_id,
        threadTitle: row.thread_title,
        reworded: row.reworded === 1,
        ...(row.truncated_replies ? { truncatedReplies: row.truncated_replies } : {}),
        counts: {
          added,
          revised,
          conflicts: visible.filter((i) => i.corrections.length).length,
          skipped: visible.filter((i) => i.action === "skipped").length,
          deferred: row.deferred ?? 0,
          ...(topics ? { topics } : {}),
        },
        notice: source === "conversation" && changed > 0 ? `知识库已更新 ${changed} 项` : null,
        limits: limits
          .filter((l) => l.update_id === row.id)
          .map(({ path, reason, calls, processed, total }) => ({
            path,
            reason,
            calls,
            processed,
            total,
          })),
        items: visible,
      };
    }),
    nextBefore: rows.length > limit ? page.at(-1)!.seq : null,
  } satisfies KnowledgeUpdates;
}, Effect.mapError(failure));

const detail = Effect.fn("KnowledgePoints.detail")(function* (
  lib: Library,
  input: KnowledgeChangeInput,
) {
  const [row] = yield* history(lib, [input.updateId], input.entryId);
  if (!row) return yield* invalid("未找到本库的这条更新。");
  const before = point(row.before_text);
  const after = point(row.after_text);
  return {
    ...summary(row),
    before: before?.type === "主题" ? null : before,
    after: after?.type === "主题" ? null : after,
    ...(input.entryId.startsWith("T-")
      ? {
          topic: {
            before: before?.type === "主题" ? before : null,
            after: after?.type === "主题" ? after : null,
          },
        }
      : {}),
  } satisfies KnowledgeChangeDetail;
});

export const getChange = Effect.fn("KnowledgePoints.getChange")(function* (
  input: KnowledgeChangeInput,
) {
  return yield* detail(yield* currentLibrary(), input);
}, Effect.mapError(failure));

const change = Effect.fn("KnowledgePoints.change")(
  function* (
    input: KnowledgeChangeInput,
    edit?: KnowledgeEditInput["point"] | KnowledgeEditTopicInput["topic"],
  ) {
    const lib = yield* currentLibrary();
    yield* resume(lib);
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* history(lib, [input.updateId], input.entryId);
    if (!row || !row.current || !row.after_text || (!edit && row.undo_of))
      return yield* invalid("该项已被更新或撤销，请刷新后查看。");
    const latest = point(row.after_text);
    if (!latest) return yield* invalid("无法读取知识点版本。");
    const isTopic = latest.type === "主题";
    if (edit && "type" in edit === isTopic)
      return yield* invalid("请使用对应的知识点或主题编辑入口。");
    yield* rebuild(lib.root);
    const [indexed] = yield* sql<{ path: string; digest: string }>`
    SELECT path,digest FROM vibeboss_kb_files WHERE library=${lib.key} AND entry_id=${input.entryId}`;
    if (
      !indexed ||
      indexed.digest !== digest(row.after_text) ||
      (yield* inspect(lib, indexed.path))?.text !== row.after_text
    )
      return yield* invalid("文件已在其他编辑器修改或移走，未覆盖当前内容。");
    let next: string | null = null;
    let restoredFrom: string | undefined;
    let manual = !!edit;
    if (
      edit &&
      [edit.title, edit.body, ...("type" in edit ? [edit.scope, ...edit.aliases] : [])].some(
        (value) => !value.trim(),
      )
    )
      return yield* invalid("名称、适用条件、正文或别名不能为空。");
    const restored = point(row.before_text);
    if (!edit && row.before_text && !restored) return yield* invalid("无法读取历史版本。");
    const replacement = edit ? { ...latest, ...edit } : restored;
    if (replacement) {
      const { body, title, scope, aliases, type, sources } = replacement;
      const [source, ...rest] = sources;
      if (!source) return yield* invalid("无法读取出处。");
      next = renderGenerated(
        {
          id: input.entryId,
          kind: isTopic ? "topic" : "point",
          ...(replacement.topic ? { topic: replacement.topic } : {}),
          title,
          scope,
          aliases,
          type,
          sources: [source, ...rest],
          revision: latest.revision + 1,
        },
        body,
      ).text;
      if (!edit) {
        const [previous] = yield* sql<{
          manual: number;
          update_id: string;
        }>`SELECT c.manual,c.update_id FROM vibeboss_kb_changes c
        JOIN vibeboss_kb_updates u ON u.library=c.library AND u.id=c.update_id
        WHERE c.library=${lib.key} AND c.entry_id=${input.entryId} AND u.status='committed'
          AND c.after_digest=${digest(row.before_text!)} ORDER BY u.seq DESC LIMIT 1`;
        manual = previous?.manual !== 0;
        // Only a point can restore a conversation's correction and its original evidence.
        if (!isTopic) restoredFrom = previous?.update_id;
        else if (!manual) {
          // Unfreezing a topic restores automatic sections, including any points
          // added while frozen. Journal the final text in the undo itself.
          const [topic] = yield* planTopics(lib, [], [], { restore: input.entryId });
          if (topic) next = topic.after;
        }
      }
    }
    const updateId = yield* publish(lib, [
      {
        id: input.entryId,
        path: indexed.path,
        before: row.after_text,
        after: next,
        manual,
        ...(edit ? {} : { undoOf: input.updateId }),
        ...(restoredFrom ? { restoredFrom } : {}),
      },
    ]);
    return yield* detail(lib, { updateId, entryId: input.entryId });
  },
  exclusive,
  Effect.mapError(failure),
);

export const editPoint = (input: KnowledgeEditInput) => change(input, input.point);
export const editTopic = (input: KnowledgeEditTopicInput) => change(input, input.topic);
export const undoChange = (input: KnowledgeChangeInput) => change(input);
