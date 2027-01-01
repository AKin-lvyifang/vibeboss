import {
  TaskCardError,
  type TaskCardKind,
  type TaskCardStats,
} from "@t3tools/contracts/vibebossTaskCards";
import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";
import { ownerMessageFilter } from "../ownerMessages.ts";
import { namedMember } from "../SyncMembers.ts";

const MINUTE = 60_000;
const DAY = 1440;
const minute = (ms: number) => Math.floor(ms / MINUTE);
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const date = (day: number) => iso(day * DAY * MINUTE).slice(0, 10);
type Query = { days: TaskCardStats["days"]; utcOffsetMinutes: number };
class Key extends Data.Class<{ utcOffsetMinutes: number; today: number }> {}

type Message = { thread: string; at: number };
type Finish = {
  kind: TaskCardKind;
  at: number;
  since: number | null;
  thread: string | null;
  touches: number;
};
type Assignment = {
  at: number;
  thread: string | null;
  role: string | null;
  title: string | null;
  model: string | null;
  driver: string | null;
  reworked: number;
};
type Share = {
  name: string;
  driver?: string;
  assigned: number;
  threads: Set<string>;
  reworked: Set<string>;
};

function addShare(groups: Map<string, Share>, name: string, row: Assignment) {
  let group = groups.get(name);
  if (!group) {
    group = {
      name,
      ...(row.driver ? { driver: row.driver } : {}),
      assigned: 0,
      threads: new Set(),
      reworked: new Set(),
    };
    groups.set(name, group);
  }
  group.assigned++;
  if (row.thread) {
    group.threads.add(row.thread);
    if (row.reworked) group.reworked.add(row.thread);
  }
}

function shares(groups: Map<string, Share>) {
  return Array.from(groups.values(), ({ threads, reworked, ...group }) => ({
    ...group,
    threads: threads.size,
    reworked: reworked.size,
  })).sort((a, b) => b.assigned - a.assigned);
}

// The forge's live viewer lookup can start a network request. Local creations identify
// an account on that host even if the PR being counted was linked afterwards.
function merged(sql: SqlClient.SqlClient, start: string, end: string) {
  return sql<{ key: string; at: number }>`
    WITH links AS MATERIALIZED (
      SELECT lower(pr.value->>'host') AS host, lower(pr.value->>'repository') AS repo,
        pr.value->>'number' AS number, lower(pr.value->>'$.snapshot.author.login') AS author,
        pr.value->>'source' AS source, pr.value->>'$.snapshot.mergedAt' AS merged
      FROM orchestration_v2_projection_threads t, json_each(t.payload_json,'$.pullRequests') pr
      WHERE t.deleted_at IS NULL
        AND (CASE WHEN json_valid(t.payload_json) THEN json_type(t.payload_json,'$.pullRequests[0]') END) IS NOT NULL
        AND pr.value->>'source' != 'stack-dismissed'
    )
    SELECT host || '/' || repo || '#' || number AS key, min(unixepoch(merged)) AS at FROM links
    WHERE (host,author) IN (SELECT host,author FROM links WHERE source='created' AND author!='')
      AND julianday(merged) BETWEEN julianday(${start}) AND julianday(${end})
    GROUP BY key ORDER BY key`;
}

function finishes(sql: SqlClient.SqlClient, since: string, end: string) {
  // Find each card's first finish before applying either period's lower bound.
  return sql<Finish>`
    WITH first AS (
      SELECT card_id, min(at) FILTER (WHERE kind='done') AS done,
        min(at) FILTER (WHERE kind IN ('dispatch','start')) AS sent
      FROM vibeboss_task_card_log
      WHERE state='done' AND kind IN ('done','dispatch','start') AND at<=${end}
      GROUP BY card_id HAVING done>=${since}
    ), cards AS (
      SELECT f.card_id, f.done, c.body->>'kind' AS kind, c.lead_thread_id AS thread,
        min(coalesce(f.sent,f.done),coalesce(c.body->>'startedAt',f.done)) AS started
      FROM first f JOIN vibeboss_task_cards c ON c.id=f.card_id
    )
    SELECT c.kind,c.thread,unixepoch(c.started,'subsec')*1000 AS since,
      unixepoch(c.done,'subsec')*1000 AS at,count(l.seq) AS touches
    FROM cards c LEFT JOIN vibeboss_task_card_log l ON l.card_id=c.card_id
      AND l.state='done' AND l.at BETWEEN c.started AND c.done
      -- The executor records moves by destination and verified tells as 'forward'.
      -- An RPC receipt and the matching 'apply:' entry describe one user action.
      AND l.kind IN ('dispatch','start','answer','apply-answer','comment','rework','move','later',
        'resume','recall','drop','restore','setAsk','follow','pullRequest','tell','forward')
      AND NOT EXISTS (SELECT 1 FROM vibeboss_task_card_log receipt
        WHERE l.request_id GLOB 'apply:*' AND receipt.request_id=substr(l.request_id,length('apply:')+1))
      AND coalesce(l.body->>'by','user')='user'
    GROUP BY c.card_id`;
}

function assignments(sql: SqlClient.SqlClient, start: string, end: string) {
  // The binding is a fallback only for missing records. Older bindings stored the full title.
  return sql<Assignment>`
    WITH events AS (
      SELECT card_id, kind, at, lead(at) OVER (PARTITION BY card_id ORDER BY at,seq) AS until
      FROM vibeboss_task_card_log WHERE state='done' AND kind IN ('done','rework')
    )
    SELECT unixepoch(coalesce(b.created_at,s.started_at),'subsec')*1000 AS at,
      coalesce(b.thread_id,s.child_thread_id,CASE WHEN s.started_at>=${start}
        THEN s.payload_json->>'$.remoteChild.threadId' END) AS thread,
      CASE WHEN s.subagent_id IS NULL THEN b.role END AS role,
      coalesce(s.driver,s.provider,member.value->>'driver') AS driver,
      CASE WHEN coalesce(b.created_at,s.started_at)>=${start} THEN s.payload_json->>'title' END AS title,
      CASE WHEN coalesce(b.created_at,s.started_at)>=${start} THEN
        coalesce(s.payload_json->>'executedModel',s.payload_json->>'model',
          s.payload_json->>'$.modelSelection.model',member.value->>'model') END AS model,
      EXISTS (SELECT 1 FROM events e JOIN vibeboss_task_card_threads prior
        ON prior.thread_id=b.thread_id AND prior.card_id=b.card_id AND prior.created_at<e.at
        WHERE e.card_id=b.card_id AND e.kind='rework' AND e.at<b.created_at
          AND (e.until IS NULL OR b.created_at<e.until)) AS reworked
    FROM orchestration_v2_projection_subagents s
    FULL JOIN vibeboss_task_card_threads b ON b.task_id=s.subagent_id
    LEFT JOIN vibeboss_task_cards c ON s.subagent_id IS NULL AND c.id=b.card_id
    LEFT JOIN json_each(c.body,'$.roles') member ON member.value->>'taskId'=b.task_id
    LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=coalesce(s.thread_id,c.lead_thread_id)
    LEFT JOIN orchestration_v2_projection_threads child ON child.thread_id=coalesce(b.thread_id,s.child_thread_id)
    WHERE (s.origin='app_owned' OR s.subagent_id IS NULL)
      AND (b.task_id IS NULL OR b.task_id NOT LIKE 'lead:%')
      AND t.deleted_at IS NULL AND child.deleted_at IS NULL
      AND coalesce(b.created_at,s.started_at)<=${end}
    ORDER BY at`;
}

const compute = Effect.fn("TaskCardStats.compute")(function* (sql: SqlClient.SqlClient, key: Key) {
  const { today, utcOffsetMinutes: offset } = key;
  const now = yield* Clock.currentTimeMillis;
  const computedAt = iso(now);
  const startOf = (days: number) => (today - days + 1) * DAY - offset;
  const startIso = iso(startOf(30) * MINUTE);
  const dayOf = (m: number) => Math.floor((m + offset) / DAY);

  const [first] = yield* sql<{ at: number | null }>`
    SELECT unixepoch(min(created_at)) AS at FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL`;
  const firstDay = first?.at == null ? today + 1 : dayOf(Math.floor(first.at / 60));
  const trail = Array.from({ length: today - firstDay + 1 }, (_, i) => ({
    date: date(firstDay + i),
    messages: 0,
    assigned: 0,
    agentMinutes: 0,
  }));
  const messages: number[] = [];
  const byThread = new Map<string, number[]>();
  const authored = yield* sql<Message>`
    SELECT m.thread_id AS thread, unixepoch(m.created_at,'subsec')*1000 AS at
    FROM orchestration_v2_projection_messages m
    JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id
    WHERE json_valid(m.payload_json) AND ${ownerMessageFilter(sql)}
      AND json_extract(m.payload_json,'$.creationSource') IS NOT 'server'
      AND m.created_at<=${computedAt}
    ORDER BY m.created_at`;
  for (const { thread, at } of authored) {
    const m = minute(at);
    const day = trail[dayOf(m) - firstDay];
    if (day) day.messages++;
    if (m >= startOf(30)) messages.push(m);
    const times = byThread.get(thread);
    if (times) times.push(at);
    else byThread.set(thread, [at]);
  }

  // Each run contributes independently, including simultaneous lead and member work.
  // Use startedAt, not workStartedAt (a continuation can inherit an earlier run's start).
  const runs = yield* sql<{ begin: number | null; end: number | null }>`
    SELECT unixepoch(r.payload_json->>'startedAt') AS begin, unixepoch(r.completed_at) AS end
    FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t USING(thread_id)
    WHERE t.deleted_at IS NULL AND r.status NOT IN ('queued','rolled_back')
      AND (r.completed_at IS NOT NULL OR r.status IN ('preparing','starting','running','waiting'))
    ORDER BY begin`;
  const agentSpans: [number, number][] = [];
  for (const run of runs) {
    if (run.begin === null) continue;
    const begin = Math.floor(run.begin / 60);
    const end = Math.min(minute(now), run.end === null ? minute(now) : Math.floor(run.end / 60));
    if (end <= begin) continue;
    if (end > startOf(30)) agentSpans.push([begin, end]);
    for (let d = Math.max(firstDay, dayOf(begin)); d <= dayOf(end - 1); d++) {
      const row = trail[d - firstDay];
      const midnight = d * DAY - offset;
      if (row) row.agentMinutes += Math.min(end, midnight + DAY) - Math.max(begin, midnight);
    }
  }

  // Both ranges need the entire calendar. A single snapshot avoids reading it twice
  // and keeps the totals consistent when the viewer switches ranges.
  const completed = yield* finishes(sql, iso(startOf(60) * MINUTE), computedAt);
  const tasks = yield* assignments(sql, startIso, computedAt);
  for (const task of tasks) {
    const day = trail[dayOf(minute(task.at)) - firstDay];
    if (day) day.assigned++;
  }
  const prs = yield* merged(sql, startIso, computedAt);
  function period(days: Query["days"]): TaskCardStats {
    const from = today - days + 1;
    const start = startOf(days);
    const finished = Array.from({ length: days }, (_, i) => ({
      date: date(from + i),
      counts: { bug: 0, improve: 0, feature: 0, doc: 0, research: 0 },
    }));
    let hasFinished = false;
    let finishedBefore = 0;
    let touches = 0;
    for (const card of completed) {
      const day = finished[dayOf(minute(card.at)) - from];
      if (!day) {
        if (card.at >= startOf(days * 2) * MINUTE) finishedBefore++;
        continue;
      }
      hasFinished = true;
      day.counts[card.kind]++;
      touches += card.touches;
      if (card.thread && card.since !== null) {
        for (const at of byThread.get(card.thread) ?? []) {
          if (at >= card.since && at <= card.at) touches++;
        }
      }
    }

    const roles = new Map<string, Share>();
    const models = new Map<string, Share>();
    for (const task of tasks) {
      if (task.at < start * MINUTE) continue;
      addShare(roles, task.role ?? namedMember(task.title ?? undefined) ?? "other", task);
      addShare(models, task.model ?? "other", task);
    }
    return {
      days,
      computedAt,
      finished: hasFinished ? finished : [],
      finishedBefore,
      touches,
      mergedPullRequests: prs.filter((row) => row.at >= start * 60).map((row) => row.key),
      agentSpans: agentSpans
        .filter(([, end]) => end > start)
        .map(([begin, end]) => [Math.max(begin, start), end]),
      messages: messages.filter((m) => m >= start),
      roles: shares(roles),
      models: shares(models),
      trail,
    };
  }
  return { 7: period(7), 30: period(30) };
});

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const cache = yield* Cache.makeWith(
    (key: Key) =>
      sql.withTransaction(compute(sql, key)).pipe(
        readOnly,
        Effect.tapError((cause) => Effect.logError("TaskCardStats read failed", cause)),
        Effect.mapError(
          () => new TaskCardError({ code: "failed", detail: "任务卡统计读取失败。" }),
        ),
      ),
    { capacity: 8, timeToLive: (exit) => (Exit.isSuccess(exit) ? "5 minutes" : 0) },
  );
  return Effect.fn("TaskCardStats.read")(function* ({ days, utcOffsetMinutes }: Query) {
    if (Math.abs(utcOffsetMinutes) > 14 * 60)
      return yield* new TaskCardError({ code: "invalid_action", detail: "时区偏移无效。" });
    const today = Math.floor((minute(yield* Clock.currentTimeMillis) + utcOffsetMinutes) / DAY);
    return (yield* Cache.get(cache, new Key({ utcOffsetMinutes, today })))[days];
  });
});
