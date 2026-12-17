import type { VibeBossKnowledgeDoc, VibeBossKnowledgeState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { digest } from "./GeneratedFormat.ts";
import { identifyLibrary, scan } from "./GeneratedIndex.ts";
import { fileInfo } from "./Inventory.ts";

type Receipt = { path: string; url: string; at: string; token?: string | undefined };
type Upload = { path: string; body: string; token?: string | undefined };
type Topic = { doc: VibeBossKnowledgeDoc; upload: Upload };

// Keep the human-facing section and point names, never the provenance header,
// local identifiers or the link lines used by the local reader.
function clean(body: string, names: Map<string, string>) {
  return (
    body
      .replace(/<!--[\s\S]*?-->/gu, "")
      .replace(/^\s*来源\s*→\s*\[\[K-[\da-f-]+\]\]\s*$/gimu, "\n")
      .replace(/\[\[([KT]-[\da-f-]+)\]\]/giu, (_, id: string) => names.get(id) ?? "")
      .replace(/\b[KT]-[\da-f-]{36}\b/giu, "")
      .replace(/\n{3,}/gu, "\n\n")
      .trim() + "\n"
  );
}

const topics = Effect.fn("KnowledgeTopics.documents")(function* (
  folder: string,
  records: ReadonlyMap<string, Receipt>,
) {
  const sql = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;
  const lib = yield* identifyLibrary(folder);
  const rows = yield* sql<{
    entry_id: string;
    path: string;
    digest: string;
    protected: number;
    update_id: string | null;
  }>`
    SELECT f.entry_id,f.path,f.digest,f.protected,(
      SELECT c.update_id FROM vibeboss_kb_changes c JOIN vibeboss_kb_updates u ON c.library=u.library AND c.update_id=u.id
      WHERE c.library=f.library AND c.entry_id=f.entry_id AND c.after_digest=f.digest AND u.status='committed' ORDER BY u.seq DESC LIMIT 1
    ) AS update_id FROM vibeboss_kb_files f WHERE f.library=${lib.key} AND f.kind='topic' ORDER BY f.path`;
  const result: Topic[] = [];
  if (!rows.length) return result;
  const { candidates } = yield* scan(lib.root);
  const points = yield* sql<{
    entry_id: string;
    path: string;
    digest: string;
  }>`SELECT entry_id,path,digest FROM vibeboss_kb_files
    WHERE library=${lib.key} AND kind='point'`;
  const valid = new Map(points.map((p) => [p.entry_id, p]));
  const receipts = new Map<string, Receipt>();
  for (const record of records.values()) {
    if (
      record.path.startsWith(".vibeboss/feishu-topics/") &&
      Number.isFinite(Date.parse(record.at))
    )
      receipts.set(record.path.slice(0, record.path.lastIndexOf("/")), record);
  }
  for (const row of rows) {
    const file = candidates.get(row.entry_id);
    if (!file || file.path !== row.path || file.digest !== row.digest) continue;
    const h = file.header;
    const category = file.path.split("/")[0]!;
    const refs = h.sources.flatMap((s) => {
      if (s.kind !== "point") return [];
      const member = candidates.get(s.id);
      const index = valid.get(s.id);
      if (
        !member ||
        !index ||
        index.digest !== member.digest ||
        index.path !== member.path ||
        member.path.split("/")[0] !== category
      )
        return [];
      return [{ id: s.id, revision: s.revision, title: member.header.title, path: member.path }];
    });
    if (refs.length !== h.sources.length) continue;
    const info = yield* fileInfo(path.join(lib.root, file.path));
    if (!info.isFile()) continue;
    const modifiedAt = info.mtime.toISOString();
    const body = clean(file.body, new Map(refs.map((r) => [r.id, r.title])));
    const key = ".vibeboss/feishu-topics/" + digest(lib.key + "\0" + h.id);
    // Keep the existing path-based receipt protocol. A late acknowledgment for
    // an older upload cannot mark a newer local version as synchronized.
    const snapshot = key + "/" + digest(category + "\0" + file.digest + "\0" + body) + ".md";
    const last = receipts.get(key);
    result.push({
      doc: {
        name: h.title + ".md",
        path: file.path,
        type: "md",
        size: Number(info.size),
        modifiedAt,
        organized: true,
        held: false,
        category,
        group: "主题",
        topic: h.title,
        version: String(h.revision),
        date: modifiedAt.slice(0, 10),
        audience: h.scope,
        summary: refs.map((r) => r.title).join("、"),
        originalName: h.title + ".md",
        feishu: last ? (last.path === snapshot ? "synced" : "changed") : "none",
        feishuUrl: last?.url ?? null,
        generated: {
          kind: "topic",
          id: h.id,
          revision: h.revision,
          protected: !!row.protected,
          updateId: row.update_id,
          points: refs,
        },
      },
      upload: { path: snapshot, body, token: last?.token },
    });
  }
  return result;
});

export const includeTopics = Effect.fn("KnowledgeTopics.include")(function* (
  state: VibeBossKnowledgeState,
  records: ReadonlyMap<string, Receipt>,
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const uploads = new Map<string, Upload>();
  if (!state.config.folder || Option.isNone(sql)) return { state, uploads };
  const items = yield* topics(state.config.folder, records).pipe(
    Effect.provideService(SqlClient.SqlClient, sql.value),
    Effect.option,
  );
  if (Option.isNone(items)) return { state: { ...state, scanStatus: "partial" as const }, uploads };
  if (!items.value.length) return { state, uploads };
  const categories = new Set(state.categories);
  for (const { doc, upload } of items.value) {
    categories.add(doc.category);
    uploads.set(doc.path, upload);
  }
  return {
    state: {
      ...state,
      categories: [...categories],
      docs: [...state.docs, ...items.value.map((i) => i.doc)],
    },
    uploads,
  };
});

// Never reuse a snapshot path for different bytes or write through a symlink.
export const stageUpload = Effect.fn("KnowledgeTopics.stageUpload")(function* (
  folder: string,
  upload: Upload,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let dir = yield* fs.realPath(folder);
  const parts = upload.path.split("/");
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part);
    yield* fs.makeDirectory(dir, { recursive: true });
    if ((yield* fs.realPath(dir)) !== dir) return false;
  }
  const file = path.join(dir, parts.at(-1)!);
  yield* fs.writeFileString(file, upload.body, { flag: "wx" }).pipe(
    Effect.catchIf(
      (e) => e.reason._tag === "AlreadyExists",
      () => Effect.void,
    ),
  );
  return (yield* fs.realPath(file)) === file && (yield* fs.readFileString(file)) === upload.body;
});
