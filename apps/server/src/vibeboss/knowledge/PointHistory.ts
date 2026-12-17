import {
  type KnowledgeChangeDetail,
  type KnowledgeChangeInput,
  type KnowledgeEditInput,
  type KnowledgeUpdates,
  type KnowledgeUpdatesInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { digest, parseGenerated, renderGenerated } from "./GeneratedFormat.ts";
import { rebuild } from "./GeneratedIndex.ts";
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
};

const point = (text: string | null): KnowledgeChangeDetail["after"] => {
  const file = text === null ? null : parseGenerated(text);
  if (!file || file.header.type === "主题") return null;
  const { revision, title, type, scope, aliases, sources } = file.header;
  return { revision, title, type, scope, aliases, sources, body: file.body.trimEnd() };
};

function summary(row: HistoryRow): Omit<KnowledgeChangeDetail, "before" | "after"> {
  return {
    entryId: row.entry_id,
    updateId: row.update_id,
    path: row.path,
    title: row.title ?? point(row.after_text ?? row.before_text)?.title ?? row.entry_id,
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
  return yield* sql<HistoryRow>`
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
});

export const listUpdates = Effect.fn("KnowledgePoints.listUpdates")(function* (
  input: KnowledgeUpdatesInput,
) {
  const lib = yield* currentLibrary();
  const sql = yield* SqlClient.SqlClient;
  const limit = input.limit ?? 20;
  const rows = yield* sql<{ id: string; created_at: string; seq: number }>`
    SELECT id,created_at,seq FROM vibeboss_kb_updates WHERE library=${lib.key} AND status='committed'
      AND seq<${input.before ?? Number.MAX_SAFE_INTEGER} ORDER BY seq DESC LIMIT ${limit + 1}`;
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
    updates: page.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      limits: limits
        .filter((l) => l.update_id === row.id)
        .map(({ path, reason, calls, processed, total }) => ({
          path,
          reason,
          calls,
          processed,
          total,
        })),
      items: items.filter((i) => i.update_id === row.id).map(summary),
    })),
    nextBefore: rows.length > limit ? page.at(-1)!.seq : null,
  } satisfies KnowledgeUpdates;
}, Effect.mapError(failure));

const detail = Effect.fn("KnowledgePoints.detail")(function* (
  lib: Library,
  input: KnowledgeChangeInput,
) {
  const [row] = yield* history(lib, [input.updateId], input.entryId);
  if (!row) return yield* invalid("未找到本库的这条更新。");
  return {
    ...summary(row),
    before: point(row.before_text),
    after: point(row.after_text),
  } satisfies KnowledgeChangeDetail;
});

export const getChange = Effect.fn("KnowledgePoints.getChange")(function* (
  input: KnowledgeChangeInput,
) {
  return yield* detail(yield* currentLibrary(), input);
}, Effect.mapError(failure));

const change = Effect.fn("KnowledgePoints.change")(
  function* (input: KnowledgeChangeInput, edit?: KnowledgeEditInput["point"]) {
    const lib = yield* currentLibrary();
    yield* resume(lib);
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* history(lib, [input.updateId], input.entryId);
    if (!row || !row.current || !row.after_text || (!edit && row.undo_of))
      return yield* invalid("该项已被更新或撤销，请刷新后查看。");
    const latest = point(row.after_text);
    if (!latest) return yield* invalid("无法读取知识点版本。");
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
    let manual = !!edit;
    if (edit && [edit.title, edit.scope, edit.body, ...edit.aliases].some((value) => !value.trim()))
      return yield* invalid("名称、适用条件、正文或别名不能为空。");
    const restored = point(row.before_text);
    if (!edit && row.before_text && !restored) return yield* invalid("无法读取历史版本。");
    const replacement = edit ? { ...edit, sources: latest.sources } : restored;
    if (replacement) {
      const { body, title, scope, aliases, type, sources } = replacement;
      const [source, ...rest] = sources;
      if (!source) return yield* invalid("无法读取出处。");
      next = renderGenerated(
        {
          id: input.entryId,
          kind: "point",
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
        const [previous] = yield* sql<{ manual: number }>`SELECT c.manual FROM vibeboss_kb_changes c
        JOIN vibeboss_kb_updates u ON u.library=c.library AND u.id=c.update_id
        WHERE c.library=${lib.key} AND c.entry_id=${input.entryId} AND u.status='committed'
          AND c.after_digest=${digest(row.before_text!)} ORDER BY u.seq DESC LIMIT 1`;
        manual = previous?.manual !== 0;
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
      },
    ]);
    return yield* detail(lib, { updateId, entryId: input.entryId });
  },
  exclusive,
  Effect.mapError(failure),
);

export const editPoint = (input: KnowledgeEditInput) => change(input, input.point);
export const undoChange = (input: KnowledgeChangeInput) => change(input);
