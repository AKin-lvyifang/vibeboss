import { type KnowledgePointFields, type VibeBossKnowledgeState } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { getIndexSnapshot } from "../Knowledge.ts";
import { extensionOf, GENERATED_DIR, sanitizeSegment } from "../KnowledgeNaming.ts";
import { supportsBody } from "../KnowledgeText.ts";
import { confirms } from "./Confirmation.ts";
import { type Ask, extract, type Proposal, type Source } from "./DocumentChunks.ts";
import {
  type Header,
  digest,
  parseGenerated,
  plainBody,
  renderGenerated,
} from "./GeneratedFormat.ts";
import { canReplace, identifyLibrary, rebuild } from "./GeneratedIndex.ts";
import {
  type Change,
  conflict,
  currentLibrary,
  exclusive,
  factKeys,
  failure,
  inspect,
  invalid,
  type Library,
  type Progress,
  publish,
  quoteKey,
  resume,
} from "./GeneratedJournal.ts";
import { verifyDocument } from "./Inventory.ts";
import { linkTargets } from "./PointSearch.ts";

// Bound the number of originals per organizer request. The page already uses
// automaticKey to continue the next batch. Each document has a separate call budget.
const BATCH = 3;
type Retry = { path: string; stamp: string; attempts: number; retry_at: number };
const backoff = [60_000, 300_000, 1_800_000, 7_200_000];
const eligible = Effect.fn("KnowledgePoints.eligible")(function* (lib: Library, manual = false) {
  const sql = yield* SqlClient.SqlClient;
  const { state, files } = yield* getIndexSnapshot();
  if (
    state.scanStatus !== "complete" ||
    !state.config.folder ||
    (yield* identifyLibrary(state.config.folder)).key !== lib.key
  )
    return { candidates: [], retryAfterMs: undefined };
  const failed =
    yield* sql<Retry>`SELECT path,stamp,attempts,retry_at FROM vibeboss_kb_split_retries WHERE library=${lib.key}`;
  const retries = new Map(failed.map((row) => [row.path, row]));
  const now = yield* Clock.currentTimeMillis;
  const completed = yield* sql<{
    path: string;
    stamp: string;
  }>`SELECT path,stamp FROM vibeboss_kb_sources WHERE library=${lib.key} AND status!='deferred'`;
  const done = new Map(completed.map((row) => [row.path, row.stamp]));
  const stamps = new Map(files.map((file) => [file.path, file.stamp]));
  const pending: (Source & { retry?: Retry })[] = [];
  let retryAfterMs: number | undefined;
  for (const doc of state.docs) {
    const stamp = stamps.get(doc.path);
    const extension = extensionOf(doc.name);
    if (
      !doc.organized ||
      doc.held ||
      !stamp ||
      done.get(doc.path) === stamp ||
      !supportsBody(extension, doc.size) ||
      doc.path.split("/")[0] !== doc.category ||
      doc.category === GENERATED_DIR
    )
      continue;
    const previous = retries.get(doc.path);
    const retry = previous?.stamp === stamp ? previous : undefined;
    if (retry && !manual && retry.retry_at > now) {
      retryAfterMs = Math.min(retryAfterMs ?? Infinity, retry.retry_at - now);
      continue;
    }
    pending.push({
      path: doc.path,
      stamp,
      category: doc.category,
      extension,
      ...(retry ? { retry } : {}),
    });
  }
  // New originals always go first. A failed file only competes with other retries.
  pending.sort((a, b) => (a.retry?.retry_at ?? 0) - (b.retry?.retry_at ?? 0));
  return { candidates: pending.slice(0, BATCH), retryAfterMs };
});

export const withPending = Effect.fn("KnowledgePoints.withPending")(function* (
  state: VibeBossKnowledgeState,
) {
  if (
    !state.config.folder ||
    state.scanStatus !== "complete" ||
    !state.summary ||
    state.summary.automaticKey
  )
    return state;
  const { candidates: pending, retryAfterMs } = yield* eligible(
    yield* identifyLibrary(state.config.folder),
  );
  if (!pending.length)
    return retryAfterMs === undefined
      ? state
      : { ...state, summary: { ...state.summary, splitRetryAfterMs: retryAfterMs } };
  const automaticKey = digest(
    pending
      .map((source) => source.path + "\0" + source.stamp + "\0" + (source.retry?.retry_at ?? 0))
      .join("\n"),
  );
  return { ...state, summary: { ...state.summary, automaticKey } };
}, Effect.mapError(failure));

// Index both the current names and the last published names. Renaming a point in
// another editor must not let an automatic update recreate it under its old name.
type ConversationQuote = Extract<Header["sources"][number], { kind: "conversation" }>;
export type ConversationPoint = Omit<Proposal, "sources" | "relations"> & {
  topic?: string;
  coverage: readonly Proposal["sources"][number][];
  relations: readonly { relation: string; id: string }[];
  seedIds: readonly number[];
  sources: [ConversationQuote, ...ConversationQuote[]];
  target: { id: string; digest: string } | null;
};
type Candidate = Proposal | ConversationPoint;

const matchFacts = Effect.fn("KnowledgePoints.matchFacts")(function* (lib: Library) {
  const sql = yield* SqlClient.SqlClient;
  const matches = new Map<string, Set<string>>();
  const remember = (
    category: string,
    fields: Pick<KnowledgePointFields, "title" | "scope" | "aliases">,
    id: string,
  ) => {
    for (const key of factKeys(fields)) {
      const name = category + "/" + key;
      const ids = matches.get(name) ?? new Set<string>();
      ids.add(id);
      matches.set(name, ids);
    }
  };
  const names = yield* sql<{ entry_id: string; scope: string; path: string; alias: string }>`
    SELECT f.entry_id,f.path,f.scope,a.alias FROM vibeboss_kb_files f JOIN vibeboss_kb_aliases a
      ON f.library=a.library AND f.entry_id=a.entry_id WHERE f.library=${lib.key} AND f.kind='point'`;
  for (const row of names)
    remember(
      row.path.split("/")[0]!,
      { title: row.alias, scope: row.scope, aliases: [] },
      row.entry_id,
    );
  const previous = yield* sql<{ entry_id: string; path: string; after_text: string }>`
    SELECT entry_id,path,after_text FROM (
      SELECT c.entry_id,c.path,c.after_text,ROW_NUMBER() OVER(PARTITION BY c.entry_id ORDER BY u.seq DESC) AS position
      FROM vibeboss_kb_changes c JOIN vibeboss_kb_updates u ON c.library=u.library AND c.update_id=u.id
      WHERE c.library=${lib.key} AND u.status='committed'
    ) WHERE position=1 AND after_text IS NOT NULL`;
  for (const row of previous) {
    const parsed = parseGenerated(row.after_text);
    if (parsed?.header.kind === "point")
      remember(row.path.split("/")[0]!, parsed.header, row.entry_id);
  }
  return {
    remember,
    find: (point: Candidate) =>
      new Set(
        factKeys(point).flatMap((key) => [...(matches.get(point.category + "/" + key) ?? [])]),
      ),
  };
});

export const plan = Effect.fn("KnowledgePoints.plan")(function* (
  lib: Library,
  points: Candidate[],
) {
  const retained = new Set<number>();
  const staged = new Map<string, Change>();
  const result = () => ({ changes: [...staged.values()], retained });
  if (!points.length) return result();
  const sql = yield* SqlClient.SqlClient;
  yield* rebuild(lib.root);
  const facts = yield* matchFacts(lib);
  const links = new Map<string, Candidate>();
  for (const point of points) {
    // Older versions also stored hashes of confirmation text. Ignore them
    // for paired replies, including when a different rule reuses the wording.
    const quotes = point.sources.map((s) =>
      point.sources.some((e) => confirms(s, e)) ? null : quoteKey(s.quote),
    );
    const blocked = yield* sql<{
      quote_digest: string;
    }>`SELECT DISTINCT quote_digest FROM vibeboss_kb_exclusions WHERE library=${lib.key}
      AND fact IN ${sql.in(factKeys(point))} AND quote_digest IN ${sql.in(quotes.filter((q) => q !== null))}`;
    if (blocked.length) {
      // A synthesized paragraph cannot safely be split by dropping its citation.
      // Keep just the new sentences for the next pass, without the undone wording.
      if ("seedIds" in point) {
        const excluded = new Set(blocked.map((r) => r.quote_digest));
        point.seedIds.forEach((seq, i) => {
          const key = quotes[i];
          if (
            key
              ? !excluded.has(key)
              : point.sources.some(
                  (e, j) => confirms(point.sources[i]!, e) && !excluded.has(quotes[j]!),
                )
          )
            retained.add(seq);
        });
      }
      continue;
    }
    const ids = facts.find(point);
    const [id] = ids;
    const prior = id ? staged.get(id) : undefined;
    if (prior?.skip) continue;
    const [current] =
      id && !prior
        ? yield* sql<{ path: string; digest: string }>`
      SELECT path,digest FROM vibeboss_kb_files WHERE library=${lib.key} AND entry_id=${id}`
        : [];
    const file = current ? yield* inspect(lib, current.path) : null;
    const previous = prior?.after ?? file?.text ?? null;
    const parsed = previous ? parseGenerated(previous) : null;
    const { category, body, sources, relations, title, type, scope, aliases } = point;
    const origin = sources[0];
    const topic = ("target" in point ? point.topic : undefined) ?? parsed?.header.topic;
    const fields = { title, type, scope, aliases, ...(topic ? { topic } : {}) };
    if ("target" in point && point.target && point.target.id !== id)
      return yield* invalid("知识点对应关系已变化，请重新整理。");
    // A previous citation supports a fallback only for unchanged wording.
    const earlier =
      parsed && plainBody(parsed.body) === body.trim()
        ? parsed.header.sources.filter(
            (s) => origin.kind !== "document" || s.kind !== "document" || s.path !== origin.path,
          )
        : [];
    const next = renderGenerated(
      {
        ...fields,
        kind: "point",
        ...(id ? { id } : {}),
        revision: (parsed?.header.revision ?? 0) + (prior ? 0 : 1),
        sources: [
          ...sources,
          ...("coverage" in point
            ? point.coverage.filter(
                (c) =>
                  !earlier.some(
                    (s) => s.kind === "document" && s.path === c.path && s.revision === c.revision,
                  ),
              )
            : []),
          ...earlier,
        ],
      },
      body,
    );
    const filename = (sanitizeSegment(fields.title) || "知识点").replace(/^\.+/, "");
    const path =
      prior?.path ??
      current?.path ??
      `${category}/${GENERATED_DIR}/知识点/${filename}-${next.id}.md`;
    const item = { id: next.id, path, before: prior ? prior.before : previous, after: next.text };
    if (
      ids.size > 1 ||
      ("target" in point && id && (!point.target || point.target.digest !== current?.digest)) ||
      (id &&
        !prior &&
        (!current ||
          !file?.text ||
          !parsed ||
          parsed.header.id !== id ||
          digest(file.text) !== current.digest ||
          !(yield* canReplace(lib.root, id, current))))
    ) {
      staged.set(next.id, { ...item, skip: conflict });
      continue;
    }
    if (
      parsed &&
      origin.kind === "document" &&
      parsed.header.sources.some((s) => s.kind === "conversation") &&
      plainBody(parsed.body) !== plainBody(body)
    ) {
      staged.set(next.id, { ...item, skip: "原件与对话中的口径不一致，已保留对话口径。" });
      continue;
    }
    if (
      parsed &&
      !prior &&
      origin.kind === "document" &&
      parsed.header.sources.some(
        (s) => s.kind === "document" && s.path === origin.path && s.revision === origin.revision,
      )
    )
      continue;
    staged.set(next.id, item);
    if (relations.length) links.set(next.id, point);
    else if (!earlier.length) links.delete(next.id);
    facts.remember(category, point, next.id);
  }
  // Allocate the whole batch first so a reference to a later item resolves too.
  if (!links.size) return result();
  const valid = yield* linkTargets(lib);
  for (const [id, point] of links) {
    const item = staged.get(id);
    if (!item?.after || item.skip) continue;
    const lines = new Set<string>();
    for (const link of point.relations) {
      // Inherited links keep their original id. Never redirect a missing target by name.
      const ids =
        "id" in link
          ? new Set([link.id])
          : facts.find({
              ...point,
              title: link.title,
              aliases: [],
              scope: link.scope ?? point.scope,
            });
      const [target] = ids;
      if (!target || target === id || ids.size !== 1) continue;
      const upcoming = staged.get(target);
      if ((!upcoming || upcoming.skip) && !(yield* valid(target, point.category))) continue;
      lines.add(`${link.relation} → [[${target}]]`);
    }
    if (lines.size) item.after += "\n" + [...lines].join("\n") + "\n";
  }
  return result();
});

// Avoid holding a file or database lock while waiting for the model. Re-read the
// source and latest point version after the wait, while serializing only the writes.
const run = Semaphore.makeUnsafe(1).withPermits(1);
export const split = Effect.fn("KnowledgePoints.split")(
  function* (folder: string, ask: Ask, manual = false) {
    const lib = yield* identifyLibrary(folder);
    yield* exclusive(resume(lib));
    const sql = yield* SqlClient.SqlClient;
    const { candidates } = yield* eligible(lib, manual);
    const results = yield* Effect.forEach(candidates, (source) =>
      Effect.gen(function* () {
        const result = yield* extract(lib, source, ask).pipe(Effect.option);
        if (Option.isNone(result)) {
          const attempts = (source.retry?.attempts ?? 0) + 1;
          const due =
            (yield* Clock.currentTimeMillis) + backoff[Math.min(attempts, backoff.length) - 1]!;
          yield* sql`INSERT INTO vibeboss_kb_split_retries(library,path,stamp,attempts,retry_at)
        VALUES(${lib.key},${source.path},${source.stamp},${attempts},${due})
        ON CONFLICT(library,path) DO UPDATE SET stamp=excluded.stamp,attempts=excluded.attempts,retry_at=excluded.retry_at`;
        }
        return result;
      }),
    );
    return yield* exclusive(
      Effect.gen(function* () {
        if ((yield* currentLibrary()).key !== lib.key)
          return yield* invalid("知识库已切换，未写入。");
        yield* resume(lib);
        const sources: Progress[] = [];
        const points: Proposal[] = [];
        for (const result of results) {
          if (Option.isNone(result)) continue;
          const { progress, points: items } = result.value;
          const file = yield* verifyDocument(lib.root, progress.path);
          if (file.status !== "found" || file.file.stamp !== progress.stamp) continue;
          sources.push(progress);
          points.push(...items);
        }
        if (sources.length) yield* publish(lib, (yield* plan(lib, points)).changes, sources);
        if (sources.length)
          yield* sql`DELETE FROM vibeboss_kb_split_retries WHERE library=${lib.key} AND path IN ${sql.in(sources.map((source) => source.path))}`;
        return { failed: candidates.length - sources.length };
      }),
    );
  },
  run,
  Effect.mapError(failure),
);
