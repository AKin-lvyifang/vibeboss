import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { readFolder } from "../Knowledge.ts";
import { tokenize } from "../KnowledgeIndex.ts";
import { extensionOf } from "../KnowledgeNaming.ts";
import { extractBody } from "../KnowledgeText.ts";
import { digest, parseGenerated, plainBody } from "./GeneratedFormat.ts";
import { identifyLibrary, scan } from "./GeneratedIndex.ts";
import { failure, inspect, invalid, type Library, normalize } from "./GeneratedJournal.ts";
import { verifyDocument } from "./Inventory.ts";

type Entry = {
  entry_id: string;
  path: string;
  digest: string;
  title: string;
  body_match: number;
};
type Link = {
  relation: string;
  direction: "outgoing" | "incoming";
  id: string;
  title: string;
  path: string;
};
type Hit = {
  path: string;
  file: string;
  location: string;
  scope: string;
  text: string;
  cite: string;
  links: Link[];
  truncated: boolean;
};
type Categories = readonly string[] | null;
type Stamp = { stamp: string; revision: string };
const allowed = (path: string, categories: Categories) =>
  categories === null || categories.includes(path.split("/")[0]!);

// A missing or unreadable source never licenses a stale answer. Another unchanged
// citation can still support the point. No partial scan records a deletion.
export const loadPoint = Effect.fn("KnowledgePoints.loadPoint")(function* (
  lib: Library,
  row: Pick<Entry, "entry_id" | "path" | "digest">,
  categories: Categories,
  stamps: Map<string, Stamp>,
) {
  if (!allowed(row.path, categories)) return null;
  const file = yield* inspect(lib, row.path);
  if (!file?.text || digest(file.text) !== row.digest) return null;
  const parsed = parseGenerated(file.text);
  if (!parsed || parsed.header.id !== row.entry_id || parsed.header.kind !== "point") return null;
  const cites = new Set<string>();
  const verified = new Set<string>();
  for (const source of parsed.header.sources) {
    if (source.kind === "conversation") {
      if (
        source.role === "user" &&
        parsed.header.sources.some(
          (s) =>
            s.kind === "conversation" &&
            s.threadId === source.threadId &&
            s.confirmedBy === source.messageId,
        )
      )
        continue;
      const label = source.role === "assistant" ? "AI 结论，已确认" : "你说的";
      cites.add(label + " · 对话 " + source.threadId + " · 消息 " + source.messageId);
      continue;
    }
    if (source.kind !== "document" || !allowed(source.path, categories)) continue;
    const key = source.path + "\0" + source.revision;
    if (!verified.has(key)) {
      const current = yield* verifyDocument(lib.root, source.path);
      if (current.status !== "found") continue;
      const recorded = stamps.get(source.path);
      if (recorded) {
        if (recorded.stamp !== current.file.stamp || recorded.revision !== source.revision)
          continue;
      } else {
        // A copied collection may have no local progress database. Verify its
        // fingerprint against the original before allowing the imported citation.
        if (!source.revision.startsWith("sha256:")) continue;
        const text = yield* extractBody(
          current.absolute,
          extensionOf(source.path),
          current.file.size,
          Number.MAX_SAFE_INTEGER,
        );
        if ("sha256:" + digest(text) !== source.revision) continue;
      }
      verified.add(key);
    }
    const position = source.page ? `第 ${source.page} 页` : source.section;
    cites.add([source.path, position].filter(Boolean).join(" · "));
  }
  if (!cites.size) return null;
  return {
    body: plainBody(parsed.body),
    title: parsed.header.title,
    scope: parsed.header.scope,
    cite: ["本地", parsed.header.title, ...cites].join(" · "),
  };
});

export const sourceStamps = Effect.fn("KnowledgePoints.sourceStamps")(function* (lib: Library) {
  const sql = yield* SqlClient.SqlClient;
  return new Map(
    (yield* sql<Stamp & { path: string }>`
    SELECT path,stamp,revision FROM vibeboss_kb_sources WHERE library=${lib.key}`).map((s) => [
      s.path,
      s,
    ]),
  );
});

// Called immediately after rebuilding the generated-file index. A link can
// point to an existing file only if a current source still supports its text.
export const linkTargets = Effect.fn("KnowledgePoints.linkTargets")(function* (lib: Library) {
  const sql = yield* SqlClient.SqlClient;
  const stamps = yield* sourceStamps(lib);
  const rows = yield* sql<Pick<Entry, "entry_id" | "path" | "digest">>`
    SELECT entry_id,path,digest FROM vibeboss_kb_files WHERE library=${lib.key} AND kind='point'`;
  const byId = new Map(rows.map((row) => [row.entry_id, row]));
  return (id: string, category: string) => {
    const row = byId.get(id);
    return row
      ? loadPoint(lib, row, [category], stamps).pipe(
          Effect.map(Boolean),
          Effect.orElseSucceed(() => false),
        )
      : Effect.succeed(false);
  };
});

const ranked = Effect.fn("KnowledgePoints.ranked")(function* (
  lib: Library,
  categories: Categories,
  query: string,
  relative?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const scope =
    categories === null
      ? sql`1`
      : sql`substr(f.path,1,instr(f.path,'/')-1) IN ${sql.in(categories)}`;
  const terms = tokenize(query);
  const rows = yield* sql<Entry & { alias: string | null }>`
    SELECT f.entry_id,f.path,f.digest,f.title,a.alias,
      (${terms}!='' AND instr(t.terms,${terms})>0) AS body_match
    FROM vibeboss_kb_files f
    LEFT JOIN vibeboss_kb_terms t ON f.library=t.library AND f.entry_id=t.entry_id
    LEFT JOIN vibeboss_kb_aliases a ON f.library=a.library AND f.entry_id=a.entry_id
    WHERE f.library=${lib.key} AND f.kind='point' AND ${scope}
    ORDER BY f.path`;
  const entries = new Map<string, Entry>();
  const scores = new Map<string, number>();

  for (const row of rows) {
    entries.set(row.entry_id, row);
    if (relative !== undefined && row.path !== relative) continue;
    const alias = row.alias ?? normalize(row.title);
    const score =
      !query || alias === query || normalize(row.entry_id) === query
        ? 3
        : alias.includes(query) || (alias.length > 1 && query.includes(alias))
          ? 2
          : row.body_match
            ? 1
            : 0;
    if (score > 0) scores.set(row.entry_id, Math.max(score, scores.get(row.entry_id) ?? 0));
  }
  return { entries, order: [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)!) };
});

const find = Effect.fn("KnowledgePoints.find")(function* (
  query: string | null,
  limit: number,
  categories: Categories,
  relative?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const folder = yield* readFolder();
  const results: Hit[] = [];
  if (
    !folder ||
    categories?.length === 0 ||
    (relative !== undefined && !allowed(relative, categories))
  )
    return results;
  const lib = yield* identifyLibrary(folder);
  const needle = normalize(query ?? "");
  const { entries, order } = yield* ranked(lib, categories, needle, relative);
  if (order.length === 0) return results;
  const stamps = yield* sourceStamps(lib);
  // The on-disk id is authoritative even between refreshes. Share one check
  // across all direct hits, outbound links and backlinks of this lookup.
  const { candidates } = yield* scan(lib.root);
  const load = (row: Entry) => {
    const live = candidates.get(row.entry_id);
    if (live?.path !== row.path || live.digest !== row.digest) return Effect.succeed(null);
    return loadPoint(lib, row, categories, stamps).pipe(Effect.orElseSucceed(() => null));
  };
  for (const id of order) {
    const row = entries.get(id)!;
    const point = yield* load(row);
    if (!point) continue;
    const links: Link[] = [];
    const edges = yield* sql<{ entry_id: string; relation: string; target_id: string }>`
      SELECT entry_id,relation,target_id FROM vibeboss_kb_links
      WHERE library=${lib.key} AND (entry_id=${id} OR target_id=${id}) ORDER BY relation,target_id,entry_id`;
    let replaced = false;
    for (const edge of edges) {
      const outgoing = edge.entry_id === id;
      const target = entries.get(outgoing ? edge.target_id : edge.entry_id);
      if (!target) continue;
      const other = yield* load(target);
      if (!other) continue;
      if (!outgoing && edge.relation === "取代") {
        replaced = true;
        break;
      }
      if (links.length < 20)
        links.push({
          relation: edge.relation,
          direction: outgoing ? "outgoing" : "incoming",
          id: target.entry_id,
          title: other.title,
          path: target.path,
        });
    }
    if (replaced) continue;
    const size = query === null ? 40000 : 700;
    const start = needle ? Math.max(0, normalize(point.body).indexOf(needle) - 100) : 0;
    results.push({
      path: row.path,
      file: row.path.split("/").at(-1)!,
      location: point.title,
      scope: point.scope,
      text: point.body.slice(start, start + size),
      cite: point.cite,
      links,
      truncated: point.body.length > size,
    });
    if (results.length >= limit) break;
  }
  return results;
});

// Some standalone original-document tests and transports have no SQL service.
// Those callers continue to serve originals only, never raw generated Markdown.
export const findPoints = Effect.fn("KnowledgePoints.findPoints")(function* (
  query: string | null,
  limit: number,
  categories: Categories,
  relative?: string,
) {
  const db = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(db)) return [];
  return yield* find(query, limit, categories, relative).pipe(
    Effect.provideService(SqlClient.SqlClient, db.value),
  );
}, Effect.mapError(failure));

export const readPoint = Effect.fn("KnowledgePoints.readPoint")(function* (
  path: string,
  categories: Categories,
) {
  const [hit] = yield* findPoints(null, 1, categories, path);
  if (!hit) return yield* invalid("未找到可读取的有效知识点。");
  return hit;
});
