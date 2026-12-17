// oxlint-disable effecttsgo/node-builtin-import -- offline CLI reads a local SQLite snapshot and writes private files.
import * as DateTime from "effect/DateTime";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

export const home = NodePath.join(
  NodeOS.homedir(),
  "Desktop",
  "VibeBoss",
  ".vibeboss",
  "taste-recall-eval",
);
export function directory(name: string | undefined) {
  if (!name || !/^[a-zA-Z0-9_-]+$/.test(name)) throw Error("Supply --out <private run name>.");
  return NodePath.join(home, name);
}

export const hash = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 24);

export function read<T>(dir: string, file: string): T {
  return JSON.parse(NodeFS.readFileSync(NodePath.join(dir, file), "utf8")) as T;
}

export function save(dir: string, file: string, data: unknown) {
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(NodePath.join(dir, file), JSON.stringify(data, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
}

export function database() {
  const url = NodeURL.pathToFileURL(
    NodePath.join(NodeOS.homedir(), ".vibeboss", "userdata", "statev2.sqlite"),
  );
  url.searchParams.set("mode", "ro");
  const db = new NodeSqlite.DatabaseSync(url.href, { readOnly: true });
  db.exec("PRAGMA query_only=ON; BEGIN");
  return db;
}

type Row = {
  thread: string;
  project: string;
  root: string;
  run: string;
  ordinal: number;
  at: string;
  message: string;
  text: string;
  startedAt: string;
  source: string;
  latency: number;
  tasks: string | null;
  event: string | null;
};
type Split = "tune" | "accept" | "notifications";
type Manifest = {
  cutoff: string;
  since: string;
  split: Split;
  cases: Array<{ id: string; group: string; weight: number }>;
};

export function history(db: NodeSqlite.DatabaseSync, since: string, cutoff: string) {
  const rows = db
    .prepare(`
    SELECT t.thread_id AS thread, t.run_id AS run,t.at,t.latency_ms AS latency,r.ordinal,
      h.project_id AS project, coalesce(json_extract(h.payload_json,'$.lineage.rootThreadId'),
        json_extract(h.payload_json,'$.lineage.parentThreadId'),t.thread_id) AS root,
      json_extract(r.payload_json,'$.startedAt') AS startedAt, m.message_id AS message,json_extract(m.payload_json,'$.text') AS text,
      coalesce(json_extract(m.payload_json,'$.delegatedCompletion.taskIds'),
        json_extract(m.payload_json,'$.notification.source.taskIds')) AS tasks,
      CASE WHEN json_extract(m.payload_json,'$.notification.source.kind') IN ('monitor','background_command','background_task','system','command','subagent') THEN json_extract(m.payload_json,'$.notification.source.kind') END AS event,
      CASE WHEN json_type(m.payload_json,'$.delegatedCompletion')='object' THEN 'return'
        WHEN json_extract(m.payload_json,'$.notification.source.kind')='delegated_task' THEN 'question'
        WHEN json_type(m.payload_json,'$.notification')='object' THEN 'notification'
        WHEN json_extract(h.payload_json,'$.lineage.relationshipToParent')='subagent' THEN 'assignment'
        ELSE 'user' END AS source
    FROM vibeboss_taste_runs t
    JOIN orchestration_v2_projection_threads h ON h.thread_id=t.thread_id
    JOIN orchestration_v2_projection_runs r ON r.thread_id=t.thread_id AND r.run_id=t.run_id
    JOIN orchestration_v2_projection_messages m ON m.thread_id=t.thread_id
      AND m.message_id=json_extract(r.payload_json,'$.userMessageId')
    WHERE t.delivered=1 AND t.at BETWEEN ? AND ? AND json_type(r.payload_json,'$.startedAt')='text'
      AND m.updated_at<=json_extract(r.payload_json,'$.startedAt')
    ORDER BY t.at,t.run_id`)
    .all(since, cutoff) as Row[];
  return rows.map((row) => ({
    ...row,
    id: hash(row.thread + "\0" + row.run),
    group: hash(row.root),
  }));
}
export type Turn = ReturnType<typeof history>[number];

export function loadTurns(db: NodeSqlite.DatabaseSync, dir: string) {
  const manifest = read<Manifest>(dir, "sample.json");
  const turns = new Map(history(db, manifest.since, manifest.cutoff).map((t) => [t.id, t]));
  return manifest.cases.map((item) => {
    const row = turns.get(item.id);
    if (!row || row.group !== item.group) throw Error("Sample no longer reconstructable.");
    return { ...row, weight: item.weight };
  });
}

export function bucket(t: Turn) {
  if (t.source === "notification") return "notification";
  if (t.source === "question") return "return";
  if (t.latency >= 4900 || t.text.length > 2000) return "hard";
  if (
    t.source === "user" &&
    /查一下|查询|为什么|怎么回事|只讨论|只分析|什么情况|多少|[?？]\s*$/u.test(t.text)
  )
    return "discussion";
  return t.source;
}

function topic(t: Turn) {
  if (t.source === "question") return "question";
  if (t.latency >= 4900) return "timeout";
  if (t.text.length > 2000) return "long";
  if (t.text.trim().length <= 20) return "short";
  if (/界面|页面|原型|\b(?:ui|demo)\b/iu.test(t.text)) return "ui";
  if (/文档|报告|需求|\bprd\b/iu.test(t.text)) return "doc";
  return "other";
}

// Interleave days and root conversations. Relatives stay in one split even across sampling dates.
function diverse(rows: Turn[], key: (row: Turn) => string) {
  const used = new Map<string, number>();
  return rows
    .map((row) => {
      const k = key(row);
      const n = used.get(k) ?? 0;
      used.set(k, n + 1);
      return { row, n };
    })
    .sort((a, b) => a.n - b.n)
    .map((x) => x.row);
}

export function samplePool(
  pool: Turn[],
  size: number,
  previous: Readonly<Record<string, number>> = {},
) {
  const total = size + Object.values(previous).reduce((a, b) => a + b, 0);
  const quotas = { user: 100, assignment: 120, return: 80, discussion: 50, hard: 50 };
  const picks = new Set<Turn>();
  const layers = Object.groupBy(pool, bucket);
  const rotate = (rows: Turn[]) => {
    let order = rows.toSorted((a, b) => a.id.localeCompare(b.id));
    for (const key of [
      (t: Turn) => t.thread,
      (t: Turn) => t.group,
      (t: Turn) => t.project + t.at.slice(0, 10),
      (t: Turn) => t.at.slice(0, 10),
      topic,
    ]) {
      order = diverse(order, key);
    }
    return order;
  };
  for (const [layer, quota] of Object.entries(quotas)) {
    const ordered = rotate(layers[layer] ?? []);
    const required = Math.max(0, Math.floor((total * quota) / 400) - (previous[layer] ?? 0));
    for (const row of ordered.slice(0, Math.min(required, size - picks.size))) picks.add(row);
  }
  for (const row of rotate(pool)) {
    if (picks.size >= size) break;
    picks.add(row);
  }
  return [...picks];
}

function timestamp(value: string) {
  return DateTime.formatIso(DateTime.makeUnsafe(value));
}

export function sample(
  db: NodeSqlite.DatabaseSync,
  dir: string,
  options: {
    since?: string | undefined;
    cutoff?: string | undefined;
    split?: string | undefined;
    samples?: string | undefined;
  },
) {
  const cutoff = timestamp(options.cutoff ?? DateTime.formatIso(DateTime.nowUnsafe()));
  const since = timestamp(options.since ?? "1970-01-01");
  const split = options.split ?? "tune";
  if (split !== "tune" && split !== "accept" && split !== "notifications")
    throw Error("Invalid split.");
  const size = Number(options.samples ?? (split === "tune" ? 100 : 400));
  if (!Number.isSafeInteger(size) || size <= 0 || since > cutoff)
    throw Error("Invalid sample window or size.");
  const count = (start: string) =>
    Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM vibeboss_taste_runs WHERE delivered=1 AND at BETWEEN ? AND ?",
        )
        .get(start, cutoff)!.n,
    );
  const rows = history(db, since, cutoff);
  const pool = rows.filter((t) =>
    split === "notifications"
      ? t.source === "notification"
      : t.source !== "notification" &&
        (Number.parseInt(t.group.slice(0, 8), 16) % 4 === 0) === (split === "tune"),
  );
  const picked = split === "notifications" ? pool : samplePool(pool, size);
  const layers = Object.groupBy(pool, bucket);
  const selected = Object.groupBy(picked, bucket);
  const cases = picked
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .map((t) => ({
      id: t.id,
      group: t.group,
      weight: layers[bucket(t)]!.length / selected[bucket(t)]!.length,
    }));
  save(dir, "sample.json", { cutoff, since, split, cases } satisfies Manifest);
  return {
    total: count(""),
    since: count(since),
    reconstructable: rows.length,
    pool: pool.length,
    sampled: cases.length,
    roots: new Set(cases.map((c) => c.group)).size,
    strata: Object.fromEntries(Object.entries(selected).map(([k, v]) => [k, v!.length])),
    sources: Object.fromEntries(
      Object.entries(Object.groupBy(picked, (t) => t.source)).map(([k, v]) => [k, v!.length]),
    ),
  };
}
