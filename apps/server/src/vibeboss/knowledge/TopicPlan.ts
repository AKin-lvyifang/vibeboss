import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { getIndexSnapshot } from "../Knowledge.ts";
import { extensionOf, GENERATED_DIR, sanitizeSegment } from "../KnowledgeNaming.ts";
import { supportsBody } from "../KnowledgeText.ts";
import {
  digest,
  type Header,
  parseGenerated,
  plainBody,
  renderGenerated,
} from "./GeneratedFormat.ts";
import { identifyLibrary, scan } from "./GeneratedIndex.ts";
import type { Change, Library, Progress } from "./GeneratedJournal.ts";

type File = { header: Header; body: string; path: string; manual: boolean; text: string };
type Group = {
  category: string;
  topic: string;
  scope: string;
  members: File[];
  existing?: File;
  blocked: boolean;
};
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
const keyOf = (category: string, scope: string, topic: string) =>
  JSON.stringify([category, normalize(scope), normalize(topic)]);
export const signature = (path: string, header: Header) =>
  digest(
    JSON.stringify([
      keyOf(path.split("/")[0]!, header.scope, header.topic ?? header.title),
      header.sources.flatMap((s) => (s.kind === "point" ? [s.id + "@" + s.revision] : [])).sort(),
    ]),
  );

// Only a single, current original covering every member can suppress a new topic.
// Source progress staged in the same journal is just as current as the old index.
const coverage = Effect.fn("KnowledgeTopics.coverage")(function* (
  lib: Library,
  sources: readonly Progress[],
  groups: Iterable<Group>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { state, files } = yield* getIndexSnapshot(true);
  if (
    !state.config.folder ||
    state.scanStatus !== "complete" ||
    (yield* identifyLibrary(state.config.folder)).key !== lib.key
  )
    return null;
  const stored = yield* sql<
    Pick<Progress, "path" | "stamp" | "revision" | "status">
  >`SELECT path,stamp,revision,status FROM vibeboss_kb_sources WHERE library=${lib.key}`;
  const records = new Map([...stored, ...sources].map((s) => [s.path, s]));
  const stamps = new Map(files.map((f) => [f.path, f.stamp]));
  const pending = new Set<string>();
  const current = new Map<string, string>();
  for (const doc of state.docs) {
    if (doc.held || !supportsBody(extensionOf(doc.name), doc.size)) continue;
    const source = records.get(doc.path);
    if (
      !doc.organized ||
      source?.status === "deferred" ||
      !source ||
      source.stamp !== stamps.get(doc.path)
    ) {
      pending.add(doc.category);
      continue;
    }
    if (source.status === "split") current.set(doc.path, source.revision);
  }
  // A manual edit preserves provenance, but that provenance only established
  // coverage for the text actually extracted or confirmed at the time.
  const edited = Array.from(groups).flatMap((g) =>
    g.blocked || g.existing || g.members.length < 3
      ? []
      : g.members
          .filter((m) => m.manual && m.header.sources.some((s) => s.kind === "document"))
          .map((m) => m.header.id),
  );
  const confirmed = new Map<string, { body: string; header: Header }>();
  if (edited.length) {
    const versions = yield* sql<{
      entry_id: string;
      after_text: string | null;
    }>`SELECT entry_id,after_text FROM (
      SELECT c.entry_id,c.after_text,row_number() OVER (PARTITION BY c.entry_id ORDER BY u.seq DESC) AS pos
      FROM vibeboss_kb_changes c JOIN vibeboss_kb_updates u ON c.library=u.library AND c.update_id=u.id
      WHERE c.library=${lib.key} AND c.entry_id IN ${sql.in(edited)} AND c.manual=0 AND u.status='committed'
    ) WHERE pos=1`;
    for (const row of versions) {
      const previous = row.after_text && parseGenerated(row.after_text);
      if (previous)
        confirmed.set(row.entry_id, { body: plainBody(previous.body), header: previous.header });
    }
  }
  return (g: Group) => {
    if (pending.has("") || pending.has(g.category)) return false;
    const counts = new Map<string, number>();
    for (const file of g.members) {
      const body = file.manual ? plainBody(file.body) : null;
      const previous = confirmed.get(file.header.id);
      const paths = new Set<string>();
      for (const s of file.header.sources) {
        if (
          s.kind !== "document" ||
          s.path.split("/")[0] !== g.category ||
          current.get(s.path) !== s.revision
        )
          continue;
        if (body !== null) {
          if (previous?.header.scope !== file.header.scope) continue;
          const matches = previous.header.sources.some(
            (original) =>
              original.kind === "document" &&
              original.path === s.path &&
              original.revision === s.revision &&
              (previous.body === body || original.quote.trim() === body),
          );
          if (!matches) continue;
        }
        paths.add(s.path);
      }
      for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1);
    }
    return !Array.from(counts.values()).includes(g.members.length);
  };
});

// Overlay proposed point revisions on verified file contents before registering
// the batch, so replay can finish both kinds of files without asking the model.
export const planTopics = Effect.fn("KnowledgeTopics.plan")(function* (
  lib: Library,
  changes: readonly Change[],
  sources: readonly Progress[],
  refresh?: "all" | { restore: string },
) {
  const sql = yield* SqlClient.SqlClient;
  const touched = new Set<string>();
  const groups = new Map<string, Group>();
  const group = (path: string, h: Header) => {
    const topic = h.topic ?? (h.kind === "topic" ? h.title : undefined);
    if (!topic) return;
    const category = path.split("/")[0]!;
    const key = keyOf(category, h.scope, topic);
    if (!groups.has(key))
      groups.set(key, { topic, category, scope: h.scope, members: [], blocked: false });
    return { key, value: groups.get(key)! };
  };
  const replaced = new Set<string>();
  for (const change of changes) {
    if (change.skip || !change.id.startsWith("K-")) continue;
    replaced.add(change.id);
    for (const text of [change.before, change.after]) {
      const file = text && parseGenerated(text);
      if (!file) continue;
      const g = group(change.path, file.header);
      if (g) touched.add(g.key);
    }
  }
  const categories = new Set(sources.map((s) => s.path.split("/")[0]!));
  if (!touched.size && !categories.size && !refresh) return [];
  const indexed = yield* sql<{
    entry_id: string;
    path: string;
    digest: string;
    protected: number;
  }>`SELECT f.entry_id,f.path,f.digest,f.protected
    FROM vibeboss_kb_files f LEFT JOIN vibeboss_kb_topics t ON t.library=f.library AND t.entry_id=f.entry_id
    WHERE f.library=${lib.key} AND (f.kind='topic' OR t.entry_id IS NOT NULL)`;
  if (!touched.size && !indexed.length) return [];
  const live = yield* scan(lib.root);
  const add = (file: File) => {
    const g = group(file.path, file.header);
    if (!g) return;
    if (file.header.kind === "topic") {
      if (g.value.existing) g.value.blocked = true;
      else g.value.existing = file;
    } else if (file.header.sources.some((s) => s.kind === "conversation"))
      g.value.members.push(file);
  };
  for (const row of indexed) {
    if (replaced.has(row.entry_id)) continue;
    const f = live.candidates.get(row.entry_id);
    if (!f || f.path !== row.path || f.digest !== row.digest) continue;
    add({ ...f, manual: !!row.protected });
  }
  for (const item of changes) {
    if (!replaced.has(item.id) || !item.after) continue;
    const f = parseGenerated(item.after);
    if (f) add({ ...f, path: item.path, text: item.after, manual: !!item.manual });
  }
  // An unparseable, conflicted or duplicated topic still owns its group. Never
  // create a second copy just because the current index cannot expose the first.
  const history = yield* sql<{
    entry_id: string;
    path: string;
    after_text: string;
  }>`SELECT entry_id,path,after_text FROM (
    SELECT c.entry_id,c.path,c.after_text,row_number() OVER (PARTITION BY c.entry_id ORDER BY u.seq DESC) AS pos
    FROM vibeboss_kb_changes c JOIN vibeboss_kb_updates u ON c.library=u.library AND c.update_id=u.id
    WHERE c.library=${lib.key} AND c.entry_id LIKE 'T-%' AND u.status='committed'
  ) WHERE pos=1 AND after_text IS NOT NULL`;
  const results: Change[] = [];
  for (const row of history) {
    const file = parseGenerated(row.after_text);
    if (!file) continue;
    const g = group(row.path, file.header);
    if (!g || g.value.existing?.header.id === row.entry_id) continue;
    g.value.blocked = true;
    if (touched.has(g.key))
      results.push({
        id: row.entry_id,
        path: row.path,
        before: row.after_text,
        after: null,
        skip: "已手改，未更新",
      });
  }
  let mayCreate: ((g: Group) => boolean) | null | undefined;
  for (const [key, g] of groups) {
    if (g.blocked || (!refresh && !touched.has(key) && !categories.has(g.category))) continue;
    const old = g.existing;
    const restoring = typeof refresh === "object";
    if (restoring && old?.header.id !== refresh.restore) continue;
    if (!old) {
      if (g.members.length < 3) continue;
      if (mayCreate === undefined) mayCreate = yield* coverage(lib, sources, groups.values());
      if (!mayCreate?.(g)) continue;
    }
    const order = new Map(
      old?.header.sources.flatMap((s, i) => (s.kind === "point" ? [[s.id, i] as const] : [])),
    );
    const members = g.members.sort(
      (a, b) =>
        (order.get(a.header.id) ?? Infinity) - (order.get(b.header.id) ?? Infinity) ||
        a.header.title.localeCompare(b.header.title) ||
        a.header.id.localeCompare(b.header.id),
    );
    const refs = members.map(({ header: h }) => ({
      kind: "point" as const,
      id: h.id,
      revision: h.revision,
    }));
    const body = members
      .map(({ header: h, body }) => `## ${h.title}\n\n${plainBody(body)}\n\n来源 → [[${h.id}]]`)
      .join("\n\n");
    if (
      !restoring &&
      old &&
      old.body.trimEnd() === body &&
      old.header.sources.length === refs.length &&
      old.header.sources.every(
        (s, i) => s.kind === "point" && s.id === refs[i]!.id && s.revision === refs[i]!.revision,
      )
    )
      continue;
    if (old?.manual && !restoring) {
      if (touched.has(key))
        results.push({
          id: old.header.id,
          path: old.path,
          before: old.text,
          after: null,
          skip: "已手改，未更新",
        });
      continue;
    }
    if (!refs.length) {
      if (old) results.push({ id: old.header.id, path: old.path, before: old.text, after: null });
      continue;
    }
    const next = renderGenerated(
      {
        kind: "topic",
        type: "主题",
        title: g.topic,
        topic: g.topic,
        scope: g.scope,
        aliases: [],
        ...(old ? { id: old.header.id } : {}),
        revision: (old?.header.revision ?? 0) + 1,
        sources: [refs[0]!, ...refs.slice(1)],
      },
      body,
    );
    const path =
      old?.path ??
      `${g.category}/${GENERATED_DIR}/主题/${sanitizeSegment(g.topic) || "主题"}-${next.id}.md`;
    const stamp = signature(path, parseGenerated(next.text)!.header);
    const [blocked] =
      yield* sql`SELECT 1 FROM vibeboss_kb_topic_exclusions WHERE library=${lib.key} AND signature=${stamp}`;
    if (!blocked) results.push({ id: next.id, path, before: old?.text ?? null, after: next.text });
  }
  return results;
});
