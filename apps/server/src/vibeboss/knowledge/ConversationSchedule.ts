import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const minute = 60_000;
const idle = 30 * minute;
const delays = [10 * minute, 30 * minute, 120 * minute];
export type Job = {
  library: string;
  thread_id: string;
  newest_seq: number;
  attempts: number;
  next_at: number;
};
export const cutoff = Effect.map(DateTime.now, (now) =>
  DateTime.formatIso(DateTime.subtract(now, { days: 7 })),
);

export const enqueue = Effect.fn("KnowledgeSchedule.enqueue")(function* (
  sql: SqlClient.SqlClient,
  library: string,
  thread: string,
  at: string,
) {
  const due = Date.parse(at) + idle;
  yield* sql`INSERT INTO vibeboss_kb_schedule(library,thread_id,newest_seq,next_at)
    SELECT ${library},${thread},seq,${due} FROM vibeboss_kb_seeds
    WHERE library=${library} AND thread_id=${thread} ORDER BY seq DESC LIMIT 1
    ON CONFLICT(library,thread_id) DO UPDATE SET newest_seq=excluded.newest_seq,attempts=0,next_at=excluded.next_at
    WHERE excluded.newest_seq>vibeboss_kb_schedule.newest_seq`;
});

// Poll only indexed deadlines. No projection, folder, model or settings access here.
export const poll = Effect.fn("KnowledgeSchedule.poll")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const until = yield* cutoff;
  // A queued message can be discarded without a terminal run event.
  const [stale] =
    yield* sql`SELECT 1 FROM vibeboss_kb_reply_grants WHERE created_at<=${until} LIMIT 1`;
  if (stale) yield* sql`DELETE FROM vibeboss_kb_reply_grants WHERE created_at<=${until}`;
  const [expired] = yield* sql`SELECT 1 FROM vibeboss_kb_seeds WHERE deferred_at<=${until} LIMIT 1`;
  if (expired) yield* sql`DELETE FROM vibeboss_kb_seeds WHERE deferred_at<=${until}`;
  const now = yield* Clock.currentTimeMillis;
  return yield* sql<Job>`SELECT library,thread_id,newest_seq,attempts,next_at FROM vibeboss_kb_schedule
    WHERE next_at<=${now} ORDER BY next_at`;
});

// Only inspect activity for a due conversation. Title and project changes do not
// restart the clock. The queue version also detects new speech at the same timestamp.
export const ready = Effect.fn("KnowledgeSchedule.ready")(function* (job: Job) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* Clock.currentTimeMillis;
  const thread = job.thread_id;
  const [row] = yield* sql<{ message: string | null; finished: string | null; active: number }>`
    SELECT (SELECT max(updated_at) FROM orchestration_v2_projection_messages WHERE thread_id=${thread} AND role IN ('user','assistant')) AS message,
      (SELECT max(completed_at) FROM orchestration_v2_projection_runs WHERE thread_id=${thread}) AS finished,
      EXISTS(SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=${thread}
        AND status IN ('preparing','queued','starting','running','waiting')) AS active
    FROM vibeboss_kb_schedule q JOIN orchestration_v2_projection_threads t ON t.thread_id=q.thread_id
    WHERE q.library=${job.library} AND q.thread_id=${thread} AND t.deleted_at IS NULL AND q.newest_seq=${job.newest_seq}
      AND q.next_at=${job.next_at} AND q.next_at<=${now} AND q.attempts=${job.attempts}`;
  if (!row || !row.message) return false;
  const latest = Math.max(Date.parse(row.message), row.finished ? Date.parse(row.finished) : 0);
  return row.active === 0 && latest + idle <= now;
});

export const failed = Effect.fn("KnowledgeSchedule.failed")(function* (job: Job) {
  const sql = yield* SqlClient.SqlClient;
  const delay = delays[job.attempts];
  const next = delay === undefined ? null : (yield* Clock.currentTimeMillis) + delay;
  yield* sql`UPDATE vibeboss_kb_schedule SET attempts=attempts+1,next_at=${next}
    WHERE library=${job.library} AND thread_id=${job.thread_id} AND newest_seq=${job.newest_seq}
    AND attempts=${job.attempts} AND next_at=${job.next_at}`;
});

// Only retire raw input in the transaction which publishes the final file index.
// A shutdown during a write leaves both the seeds and the replayable journal.
export const settle = Effect.fn("KnowledgeSchedule.settle")(function* (
  library: string,
  update: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    thread_id: string;
  }>`SELECT thread_id FROM vibeboss_kb_conversations WHERE library=${library} AND update_id=${update}
      AND EXISTS(SELECT 1 FROM vibeboss_kb_seed_receipts WHERE library=${library} AND update_id=${update})`;
  if (!row) return;
  const thread = row.thread_id;
  yield* sql`DELETE FROM vibeboss_kb_seeds WHERE library=${library} AND thread_id=${thread} AND seq IN (
    SELECT seq FROM vibeboss_kb_seed_receipts WHERE library=${library} AND update_id=${update} AND deferred_at IS NULL)`;
  yield* sql`UPDATE vibeboss_kb_seeds AS s SET deferred_at=r.deferred_at FROM vibeboss_kb_seed_receipts r
    WHERE r.library=${library} AND r.update_id=${update} AND r.seq=s.seq AND r.deferred_at IS NOT NULL
      AND s.library=r.library AND s.thread_id=${thread} AND s.deferred_at IS NULL`;
  yield* sql`DELETE FROM vibeboss_kb_seed_receipts WHERE library=${library} AND update_id=${update}`;
  yield* sql`DELETE FROM vibeboss_kb_schedule WHERE library=${library} AND thread_id=${thread} AND NOT EXISTS(
    SELECT 1 FROM vibeboss_kb_seeds WHERE library=${library} AND thread_id=${thread} AND deferred_at IS NULL)`;
  yield* sql`UPDATE vibeboss_kb_schedule SET attempts=0,next_at=0 WHERE library=${library} AND thread_id=${thread} AND attempts>0`;
});
