// oxlint-disable effecttsgo/node-builtin-import -- offline CLI accepts a private, read-only snapshot only.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import * as DateTime from "effect/DateTime";
import { isSlashCommandMessage } from "../../apps/server/src/orchestration-v2/ContextHandoffDelivery.ts";
import {
  bucket,
  directory,
  hash,
  history,
  home,
  read,
  samplePool,
  save,
  type Turn,
} from "./sample.ts";
import { reconstruct, sensitive } from "./replay.ts";

type Previous = { id: string; group: string };
type Family = { thread: string; parent: string | null; root: string | null };

// Old projections may have only a parent, or a stale root. Exclude the entire
// connected family even when the archived turn moved or its message was deleted.
export function excludedThreads(
  families: readonly Family[],
  rows: readonly Pick<Turn, "thread" | "id" | "group">[],
  old: readonly Previous[],
) {
  const groups = new Set(old.map((t) => t.group));
  const cases = new Set(old.map((t) => t.id));
  const edges = new Map<string, Set<string>>();
  const connect = (a: string, b: string) => {
    const peers = edges.get(a) ?? new Set<string>();
    peers.add(b);
    edges.set(a, peers);
  };
  for (const { thread, parent, root } of families) {
    for (const id of [parent, root])
      if (id) {
        connect(thread, id);
        connect(id, thread);
      }
  }
  const excluded = new Set<string>();
  for (const row of rows) if (groups.has(row.group) || cases.has(row.id)) excluded.add(row.thread);
  for (const id of edges.keys()) if (groups.has(hash(id))) excluded.add(id);
  for (const thread of excluded) for (const peer of edges.get(thread) ?? []) excluded.add(peer);
  return excluded;
}

function draw(
  db: NodeSqlite.DatabaseSync,
  old: Previous[],
  since: string,
  cutoff: string,
  size: number,
  previous: Record<string, number>,
) {
  const families = db
    .prepare(`SELECT thread_id thread,json_extract(payload_json,'$.lineage.parentThreadId') parent,
    json_extract(payload_json,'$.lineage.rootThreadId') root FROM orchestration_v2_projection_threads`)
    .all() as Family[];
  const rows = history(db, since, cutoff);
  const excluded = excludedThreads(families, rows, old);
  const counts = { old: 0, skipped: 0, missing: 0, sensitive: 0 };
  const pool = rows.filter((t) => {
    if (excluded.has(t.thread)) {
      counts.old++;
      return false;
    }
    if (
      t.source === "notification" ||
      !t.text?.trim() ||
      isSlashCommandMessage({ role: "user", text: t.text })
    ) {
      counts.skipped++;
      return false;
    }
    const { input, legacy } = reconstruct(db, t);
    if ((t.source === "return" || t.source === "question") && !input.delegatedTasks.length) {
      counts.missing++;
      return false;
    }
    if (
      [
        t.text,
        legacy.text,
        ...legacy.recent,
        input.previousUser,
        input.previousAssistant,
        ...input.delegatedTasks.flatMap((task) => [task.prompt, task.result]),
      ].some((s) => s && sensitive(s))
    ) {
      counts.sensitive++;
      return false;
    }
    return true;
  });
  const selected = samplePool(pool, size, previous).sort((a, b) => a.at.localeCompare(b.at));
  const before = Object.groupBy(pool, bucket);
  const after = Object.groupBy(selected, bucket);
  const cases = selected.map((t) => ({
    id: t.id,
    group: t.group,
    weight: before[bucket(t)]!.length / after[bucket(t)]!.length,
  }));
  const strata = Object.fromEntries(
    ["user", "assignment", "return", "discussion", "hard"].map((k) => [k, after[k]?.length ?? 0]),
  );
  const summary = {
    oldGroups: new Set(old.map((x) => x.group)).size,
    oldTurns: new Set(old.map((x) => x.id)).size,
    reconstructable: rows.length,
    excluded: counts,
    pool: pool.length,
    sampled: cases.length,
    roots: new Set(cases.map((t) => t.group)).size,
    projects: new Set(selected.map((t) => t.project)).size,
    strata,
  };
  return { summary, cases };
}

export function openSnapshot(name: string | undefined) {
  const file = NodePath.join(directory(name), "snapshot", "statev2.sqlite");
  const stat = NodeFS.lstatSync(file);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    (stat.mode & 0o222) !== 0 ||
    NodeFS.realpathSync(file) !==
      NodePath.join(NodeFS.realpathSync(home), NodePath.relative(home, file))
  )
    throw Error("Use a separate read-only snapshot in the private run directory.");
  const url = NodeURL.pathToFileURL(file);
  url.searchParams.set("mode", "ro");
  const db = new NodeSqlite.DatabaseSync(url.href, { readOnly: true });
  db.exec("PRAGMA query_only=ON; BEGIN");
  return db;
}

export function fresh(
  dir: string,
  opts: {
    snapshot?: string | undefined;
    complement?: string | undefined;
    baseline?: string | undefined;
    since?: string | undefined;
    cutoff?: string | undefined;
    samples?: string | undefined;
  },
) {
  const previous = opts.complement
    ? read<{ strata: Record<string, number> }>(directory(opts.complement), "summary.json").strata
    : {};
  const archives = (opts.baseline ?? "").split(",");
  if (opts.complement) archives.push(opts.complement);
  const old = archives.flatMap((name) => {
    const { cases } = read<{ cases: Previous[] }>(directory(name), "sample.json");
    if (
      !cases.length ||
      cases.some(
        (t) => ![t.id, t.group].every((id) => typeof id === "string" && /^[0-9a-f]{24}$/u.test(id)),
      )
    )
      throw Error("Invalid exclusion manifest.");
    if (name === opts.complement) {
      const counts = Object.values(previous);
      if (
        !counts.every((n) => Number.isSafeInteger(n) && n >= 0) ||
        counts.reduce((a, b) => a + b, 0) !== cases.length
      )
        throw Error("Invalid stratum counts in the first sample.");
    }
    return cases;
  });
  const since = DateTime.formatIso(DateTime.makeUnsafe(opts.since ?? "1970-01-01"));
  const cutoff = DateTime.formatIso(
    opts.cutoff ? DateTime.makeUnsafe(opts.cutoff) : DateTime.nowUnsafe(),
  );
  const size = Number(opts.samples ?? "400");
  if (!Number.isSafeInteger(size) || size <= 0 || since > cutoff)
    throw Error("Invalid fresh sample parameters.");
  const db = openSnapshot(opts.snapshot);
  try {
    const { cases, summary } = draw(db, old, since, cutoff, size, previous);
    save(dir, "sample.json", { split: "fresh", snapshot: opts.snapshot, since, cutoff, cases });
    save(dir, "summary.json", summary);
    return summary;
  } finally {
    db.close();
  }
}
