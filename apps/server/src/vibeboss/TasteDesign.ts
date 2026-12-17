// oxlint-disable effecttsgo/node-builtin-import -- invalidate unconsumed plans on disable or restart.
import * as NodeCrypto from "node:crypto";
import type { RunId, ThreadId, TasteEntry } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { TurnContext } from "./TasteContext.ts";
import { NOTE_BUDGET, packPicks, qualifiesDesign } from "./TastePicks.ts";
import * as Store from "./TasteEntries.ts";

type Db = SqlClient.SqlClient;
type Stop = Deferred.Deferred<void>;
const cycles = new WeakMap<Stop, string>();
function cycle(stop: Stop) {
  let id = cycles.get(stop);
  if (!id) {
    id = NodeCrypto.randomUUID();
    cycles.set(stop, id);
  }
  return id;
}
const plan = Schema.Struct({
  cycle: Schema.String,
  ui: Schema.Number,
  entries: Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.Number })),
  retiredIds: Schema.Array(Schema.String),
});
export type Plan = typeof plan.Type;
const decode = Schema.decodeEffect(Schema.fromJsonString(plan));
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

// Check only a verb followed by an exact phrase from the rule. Paraphrases
// and scope belong to the separate conflict question in the prepared pair.
const requires =
  /(?:必须|一定要|务必|明确要求|请|坚持|就要|改成|改为|我要|一律|需要|\bmust|\bplease|\buse)(?:使用|用|采用|保留|做成|改用|是| use)?\s*$/iu;
const rejects =
  /(?:不要|不用|避免|别|禁止|不允许|不能|不得|无需|不需要|不必|\bdo not|\bdon't|\bnever|\bavoid)(?:使用|用|采用|保留|做成| use)?\s*$/iu;

export function conflicts(text: string, entry: Pick<TasteEntry, "want" | "avoid">) {
  function directed(phrase: string, negative: boolean) {
    const target = phrase.trim();
    if (target.length < 2) return false;
    for (let i = text.indexOf(target); i >= 0; i = text.indexOf(target, i + target.length)) {
      const prefix = text.slice(Math.max(0, i - 32), i);
      if (rejects.test(prefix) ? negative : !negative && requires.test(prefix)) return true;
    }
    return false;
  }
  return directed(entry.avoid, false) || directed(entry.want, true);
}

export function forTools(
  stop: Stop,
  ui: number,
  entries: readonly TasteEntry[],
  present: Set<string>,
  retiredIds: Set<string>,
): Plan | undefined {
  const missing = entries
    .filter((entry) => !present.has(entry.id))
    .map(({ id, version }) => ({ id, version }));
  if (!missing.length) return undefined;
  return { cycle: cycle(stop), ui, entries: missing, retiredIds: [...retiredIds] };
}

export const assigned = Effect.fn("TasteDesign.assigned")(
  function* (db: Db, threadId: ThreadId, assignment: TurnContext["designAssignment"]) {
    if (!assignment) return false;
    const [reservation] = yield* db<{
      task_id: string;
    }>`SELECT task_id FROM vibeboss_demo_reservations
    WHERE child_id=${threadId} AND parent_id=${assignment.parentId} AND state='reserved'`;
    // Older assignment records have no task id. The real parent-child binding is still required.
    return !!reservation && (!assignment.taskId || assignment.taskId === reservation.task_id);
  },
  Effect.orElseSucceed(() => false),
);

export type ToolSignal = "demo_open" | "demo_progress";

// Read only the accepted attempt for the caller's live run. A restarted, reset, compacted
// or replaced conversation cannot redeem an old plan, even if its run id was reused.
const attempt = Effect.fn("TasteDesign.attempt")(function* (
  db: Db,
  stop: Stop,
  threadId: ThreadId,
  runId: RunId,
  via: ToolSignal,
) {
  if (Deferred.isDoneUnsafe(stop)) return;
  const [row] = yield* db<{
    delivery_id: string;
    design: string;
    used: number;
  }>`SELECT t.delivery_id,
    json_extract(t.selection_meta,'$.design') design, json_extract(t.selection_meta,'$.noteChars') used
    FROM vibeboss_taste_runs t JOIN orchestration_v2_projection_runs r
      ON t.thread_id=r.thread_id AND t.run_id=r.run_id
    JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id=r.provider_thread_id
    WHERE t.thread_id=${threadId} AND t.run_id=${runId} AND t.delivered=1 AND t.delivery_id IS NOT NULL
      AND r.status='running' AND p.thread_id=t.thread_id AND design IS NOT NULL
      AND json_extract(t.selection_meta,'$.target.attemptId')=json_extract(r.payload_json,'$.activeAttemptId')
      AND json_extract(t.selection_meta,'$.target.providerThreadId')=p.provider_thread_id
      AND (json_extract(t.selection_meta,'$.target.nativeThreadId') IS NULL OR
        json_extract(t.selection_meta,'$.target.nativeThreadId')=json_extract(p.payload_json,'$.nativeThreadRef.nativeId'))
      AND json_extract(t.selection_meta,'$.target.resetRunId') IS json_extract(p.payload_json,'$.nativeMetadata.claudeConversationResetRunId')
      AND json_extract(t.selection_meta,'$.target.compactionId') IS (
        SELECT i.turn_item_id FROM orchestration_v2_projection_turn_items i
        WHERE i.thread_id=t.thread_id AND i.provider_thread_id=p.provider_thread_id
          AND i.type='compaction' AND i.status='completed'
        ORDER BY i.updated_at DESC, i.turn_item_id DESC LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM vibeboss_taste_design_attempts a
        WHERE a.thread_id=t.thread_id AND a.run_id=t.run_id AND a.delivery_id=t.delivery_id)`;
  if (!row || row.used >= NOTE_BUDGET) return;
  const pending = yield* decode(row.design);
  if (pending.cycle !== cycle(stop) || !qualifiesDesign(pending.ui)) return;
  const picks: { entry: TasteEntry }[] = [];
  const retired = new Map<string, string[]>();
  for (const { id, version } of pending.entries) {
    const [current] = yield* db<{
      body: string;
      scene_checked: number;
    }>`SELECT body,scene_checked FROM vibeboss_taste_entries
      WHERE id=${id} AND json_type(body,'$.judgment.generalUi')='true'
      AND json_extract(body,'$.judgment.entryVersion')=${version}`;
    if (!current) continue;
    const entry = yield* Store.decodeRow(current);
    if (
      entry.version !== version ||
      entry.scene !== "ui" ||
      entry.supersededBy ||
      entry.exception?.trim()
    )
      continue;
    picks.push({ entry });
    if (pending.retiredIds.length) {
      const prior = (yield* Store.readLegacy(current.body)).retired ?? [];
      retired.set(
        id,
        prior.filter((item) => pending.retiredIds.includes(item.id)).map((item) => item.title),
      );
    }
  }
  const { note, selected } = packPicks(picks, new Set(), NOTE_BUDGET - row.used, retired);
  if (!note || Deferred.isDoneUnsafe(stop)) return;
  const versions = Object.fromEntries(
    picks
      .filter(({ entry }) => selected.includes(entry.id))
      .map(({ entry }) => [entry.id, entry.version]),
  );
  const at = DateTime.formatIso(yield* DateTime.now);
  const recorded = yield* db`INSERT OR IGNORE INTO vibeboss_taste_design_attempts
    (thread_id,run_id,delivery_id,via,at,entry_versions,note_chars)
    VALUES(${threadId},${runId},${row.delivery_id},${via},${at},${encode(versions)},${note.length}) RETURNING via`;
  if (recorded.length) return note;
});

export function supplement(db: Db, stop: Stop, threadId: ThreadId, runId: RunId, via: ToolSignal) {
  return db.withTransaction(attempt(db, stop, threadId, runId, via)).pipe(
    Effect.raceFirst(Deferred.await(stop)),
    Effect.orElseSucceed(() => undefined),
    Effect.map((note) => (Deferred.isDoneUnsafe(stop) ? undefined : note)),
  );
}
