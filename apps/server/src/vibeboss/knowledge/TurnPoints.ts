import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { tokenize } from "../KnowledgeIndex.ts";
import { scan } from "./GeneratedIndex.ts";
import { type Header } from "./GeneratedFormat.ts";
import { type Library, normalize } from "./GeneratedJournal.ts";
import { loadPoint, sourceStamps } from "./PointSearch.ts";

type Entry = {
  entry_id: string;
  path: string;
  title: string;
  scope: string;
  revision: number;
  digest: string;
};
type Term = Entry & { alias: string; terms: string };
export type Point = Entry & {
  body: string;
  cite: string;
  root: string;
  evidence: string;
};
export const evidence = (header: Header, links: unknown) =>
  JSON.stringify([header.id, header.title, header.scope, header.aliases, header.sources, links]);
export type Group = {
  id: string;
  name: string;
  matched: boolean;
  replaced: boolean;
  points: Point[];
};
type Grant = { library: Library; categories: readonly string[] };
const generic = new Set([
  "规则",
  "定义",
  "流程",
  "计算",
  "口径",
  "例外",
  "指标",
  "说明",
  "业务",
  "通用",
]);
const fold = (s: string) => normalize(s).replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, "");
const edge = (s: string) => /[a-z0-9_]/iu.test(s);

function mention(text: string, name: string) {
  if (name.length < 2 || generic.has(name)) return 0;
  let found = 0;
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + name.length)) {
    if (
      (edge(name[0]!) && edge(text[i - 1] ?? "")) ||
      (edge(name.at(-1)!) && edge(text[i + name.length] ?? ""))
    )
      continue;
    const before = text.slice(Math.max(0, i - 24), i);
    if (
      /(?:不(?:用|再|要|看|考虑|涉及|含|算|问|谈|是)|无需|别|排除|跳过|忽略|不要用|不讨论|without\b|exclude\b|ignore\b)[^，,。.!?！？、；;\n]{0,8}$/iu.test(
        before,
      ) ||
      /^(?:先)?(?:不看|不算|不用|除外|暂不考虑)/u.test(text.slice(i + name.length))
    )
      return -1;
    found = name.length;
  }
  return found;
}

// Exact names win over weak text overlap. The latter is only a shortlist for
// the optional judge. Without a judge no body-only result can reach the prompt.
function rank(rows: readonly Term[], query: string, previous: string, judge: boolean) {
  const text = fold(query),
    prior = fold(previous);
  const tokens = new Set(
    tokenize(text)
      .split(" ")
      .filter((t) => t.length >= 2),
  );
  const all = new Map<
    string,
    { row: Entry; name: string; match: number; scope: number; overlap: number }
  >();
  for (const row of rows) {
    let item = all.get(row.entry_id);
    if (!item) {
      const scope = [row.path.split("/")[0]!, row.scope]
        .map(fold)
        .filter((s) => s.length >= 2 && !generic.has(s));
      const overlap = judge
        ? new Set(
            (row.terms + " " + tokenize(row.scope + " " + row.title))
              .split(" ")
              .filter((t) => tokens.has(t)),
          ).size
        : 0;
      item = {
        row,
        name: "",
        match: 0,
        scope: scope.some((s) => text.includes(s))
          ? 2
          : scope.some((s) => prior.includes(s))
            ? 1
            : 0,
        overlap,
      };
      all.set(row.entry_id, item);
    }
    const name = fold(row.alias);
    const strength = mention(text, name);
    if (strength < 0 || (item.match >= 0 && strength > item.match)) {
      item.name = name;
      item.match = strength;
    }
  }
  const pool = [...all.values()].filter((p) => p.match > 0 || (p.match === 0 && p.overlap > 0));
  const names = new Map<string, number[]>();
  for (const p of pool) if (p.match > 0) names.set(p.name, [...(names.get(p.name) ?? []), p.scope]);
  const ranked = pool
    .flatMap((p) => {
      const others = names.get(p.name) ?? [];
      const matched = p.match > 0 && others.filter((score) => score >= p.scope).length === 1;
      return matched || judge ? [{ ...p, matched }] : [];
    })
    .sort(
      (a, b) =>
        b.match - a.match ||
        b.scope - a.scope ||
        b.overlap - a.overlap ||
        a.row.entry_id.localeCompare(b.row.entry_id),
    );
  return { all, ranked };
}

export const candidates = Effect.fn("KnowledgeTurn.candidates")(function* (
  { library: lib, categories }: Grant,
  query: string,
  previous: string,
  judge: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  if (!categories.length || !query.trim()) return [];
  const rows =
    yield* sql<Term>`SELECT f.entry_id,f.path,f.title,f.scope,f.digest,f.revision,a.alias,
    ${judge ? sql`coalesce(t.terms,'')` : sql`''`} AS terms FROM vibeboss_kb_files f
    JOIN vibeboss_kb_aliases a ON f.library=a.library AND f.entry_id=a.entry_id
    ${judge ? sql`LEFT JOIN vibeboss_kb_terms t ON f.library=t.library AND f.entry_id=t.entry_id` : sql``}
    WHERE f.library=${lib.key} AND f.kind='point'
    AND NOT EXISTS (SELECT 1 FROM vibeboss_kb_changes c JOIN vibeboss_kb_updates u
      ON u.library=c.library AND u.id=c.update_id WHERE c.library=f.library
      AND c.entry_id=f.entry_id AND u.status='pending')
    AND NOT EXISTS (SELECT 1 FROM vibeboss_kb_conflicts c WHERE c.library=f.library AND c.entry_id=f.entry_id)
    AND substr(f.path,1,instr(f.path,'/')-1) IN ${sql.in(categories)}`;
  const { all, ranked } = rank(rows, query, previous, judge);
  const result: Group[] = [];
  if (!ranked.length) return result;
  const stamps = yield* sourceStamps(lib);
  const { candidates: live } = yield* scan(lib.root);
  const replacements = new Map<string, string[]>();
  const incoming = yield* sql<{ entry_id: string; target_id: string }>`SELECT entry_id,target_id
    FROM vibeboss_kb_links WHERE library=${lib.key} AND relation='取代'`;
  for (const { entry_id: id, target_id: target } of incoming)
    replacements.set(target, [...(replacements.get(target) ?? []), id]);

  const loaded = new Map<string, Point | null>();
  const read = Effect.fn("KnowledgeTurn.read")(function* (id: string) {
    if (loaded.has(id)) return loaded.get(id);
    const row = all.get(id)?.row;
    const current = live.get(id);
    if (
      !row ||
      !current ||
      current.path !== row.path ||
      current.header.title !== row.title ||
      current.header.scope !== row.scope
    )
      return null;
    const snapshot = {
      ...row,
      digest: current.digest,
      revision: Math.max(
        current.header.revision,
        row.revision + Number(current.digest !== row.digest),
      ),
      root: lib.root,
      evidence: evidence(current.header, current.links),
    };
    const point = yield* loadPoint(lib, snapshot, categories, stamps).pipe(
      Effect.orElseSucceed(() => null),
    );
    const valid = point?.body ? { ...snapshot, ...point } : null;
    loaded.set(id, valid);
    return valid;
  });
  const distinct = new Set<string>();
  for (const { row, name, matched } of ranked) {
    const from = row.entry_id;
    const source = live.get(from);
    if (
      !source ||
      (name &&
        ![source.header.title, ...source.header.aliases].some((alias) => fold(alias) === name))
    )
      continue;
    const newer = replacements.get(from) ?? [];
    if (newer.length > 1) continue;
    const id = newer[0] ?? from;
    if (distinct.has(id) || replacements.has(id)) continue;
    if (
      id !== from &&
      (!(yield* read(from)) ||
        !live.get(id)?.links.some((link) => link.relation === "取代" && link.targetId === from))
    )
      continue;
    const main = yield* read(id);
    if (!main) continue;
    const constraints = (key: string) =>
      live
        .get(key)!
        .links.filter((l) => l.relation === "约束")
        .map((l) => l.targetId);
    const required = constraints(id);
    if (required.length > 4) continue;
    const points = [main];
    for (const constraint of required) {
      const point = yield* read(constraint);
      // A missing, ambiguous or deeper dependency is unsafe to flatten.
      if (!point || replacements.has(constraint) || constraints(constraint).length) break;
      points.push(point);
    }
    if (points.length !== required.length + 1) continue;
    distinct.add(id);
    result.push({ id, name: name || main.title, matched, points, replaced: id !== from });
    if (result.length >= 12) break;
  }
  return result;
});

export function pack(
  groups: Iterable<Group>,
  present: ReadonlyMap<string, ReadonlySet<string>>,
  chars: number,
  bytes: number,
) {
  const selected: Point[] = [];
  const seen = new Set<string>();
  let direct = 0,
    note = "";
  for (const group of groups) {
    const added = group.points.filter(
      (p) => !seen.has(p.entry_id) && !present.get(p.entry_id)?.has(p.digest),
    );
    if (!added.length || selected.length + added.length > 5) continue;
    const lines = added.map((p) => {
      const label = p !== group.points[0] ? "约束 · " : group.replaced ? "现行口径 · " : "";
      return `${label}${p.title}（${p.scope}）\n${p.body}\n出处　${p.cite}`;
    });
    const next = [note || "## 知识库（本轮相关）", ...lines].join("\n\n");
    if (next.length > chars || new TextEncoder().encode(next).length > bytes) continue;
    note = next;
    direct++;
    for (const p of added) seen.add(p.entry_id);
    selected.push(...added);
    if (direct === 3 || selected.length === 5) break;
  }
  return { note, selected };
}
