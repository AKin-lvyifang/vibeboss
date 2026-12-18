import type {
  KnowledgeConversationInput,
  KnowledgeOrganizeNowResult,
  KnowledgeOverview,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { configRevision, KNOWLEDGE_MODEL_TIMEOUT, readFolder } from "../Knowledge.ts";
import { watchSelection, withSelectionLock } from "../KnowledgeSelection.ts";
import * as Model from "./ConversationModel.ts";
import * as Schedule from "./ConversationSchedule.ts";
import type { Ask } from "./DocumentChunks.ts";
import { parseGenerated, plainBody } from "./GeneratedFormat.ts";
import { identifyLibrary } from "./GeneratedIndex.ts";
import {
  type ConversationRun,
  exclusive,
  failure,
  invalid,
  type Library,
  publish,
  reconcileTopics,
  resume,
} from "./GeneratedJournal.ts";
import { verifyDocument } from "./Inventory.ts";
import { conversationBatches, listUpdates } from "./PointHistory.ts";
import { pending, type Seed, threadAccess } from "./Seeds.ts";
import { plan } from "./ShortDocuments.ts";

let running: string | null = null;
export const isRunning = () => running !== null;
const authorized = Effect.fn("KnowledgeConversation.authorized")(function* (
  input: KnowledgeConversationInput,
) {
  if (input.threadId) return yield* threadAccess(input.threadId);
  const folder = yield* readFolder();
  return folder ? { library: yield* identifyLibrary(folder), categories: null } : null;
});

export const getOverview = Effect.fn("KnowledgeConversation.getOverview")(function* (
  input: KnowledgeConversationInput,
) {
  const sql = yield* SqlClient.SqlClient;
  const grant = yield* authorized(input);
  if (!grant)
    return {
      enabled: false,
      pendingCount: 0,
      deferredCount: 0,
      running: false,
      lastUpdate: null,
      totals: { points: 0, topics: 0, updates: 0 },
    } satisfies KnowledgeOverview;
  const { library: lib, categories } = grant;
  const visible = categories
    ? sql`substr(f.path,1,instr(f.path,'/')-1) IN ${sql.in(categories)}`
    : sql`1`;
  const seeds = yield* pending(lib, input.threadId);
  const recent = yield* listUpdates({ ...input, limit: 1 });
  const thread = input.threadId;
  const conversations = conversationBatches(sql);
  const byThread = thread
    ? sql`JOIN ${conversations} c ON c.library=u.library AND c.update_id=u.id AND c.thread_id=${thread}`
    : sql``;
  const [counts] = yield* sql<{ points: number; topics: number; updates: number }>`SELECT
    (SELECT count(*) FROM vibeboss_kb_updates u ${byThread}
       WHERE u.library=${lib.key} AND u.status='committed') AS updates,
    count(*) FILTER(WHERE kind='point') AS points,
    count(*) FILTER(WHERE kind='topic' AND EXISTS(
      SELECT 1 FROM vibeboss_kb_topics t WHERE t.library=f.library AND t.entry_id=f.entry_id
    )) AS topics
    FROM vibeboss_kb_files f WHERE f.library=${lib.key} AND ${visible} AND (${thread ?? null} IS NULL OR EXISTS(
      SELECT 1 FROM ${conversations} c JOIN vibeboss_kb_changes h ON c.library=h.library AND c.update_id=h.update_id
       WHERE c.library=f.library AND c.thread_id=${thread ?? null} AND h.entry_id=f.entry_id AND h.after_digest=f.digest))`;
  return {
    enabled: true,
    pendingCount: seeds.filter((s) => !s.deferred_at).length,
    deferredCount: seeds.filter((s) => s.deferred_at).length,
    running: running === lib.key,
    lastUpdate: recent.updates[0] ?? null,
    totals: counts!,
  } satisfies KnowledgeOverview;
}, Effect.mapError(failure));

const rawBudget = 8000;
const costOf = (seeds: Seed[]) => seeds.reduce((sum, s) => sum + s.text.length + 64, 0);

function batches(seeds: Seed[]) {
  // Keep the sentence ids for citations, but reserve space for a whole
  // message before deciding whether its reply/confirmation pair fits.
  const groups = new Map<string, Map<string, Seed[]>>();
  for (const seed of seeds) {
    const thread = groups.get(seed.thread_id) ?? new Map<string, Seed[]>();
    const id = seed.role === "assistant" ? "reply:" + seed.turn_item_id : "user:" + seed.message_id;
    const message = thread.get(id) ?? [];
    message.push(seed);
    thread.set(id, message);
    groups.set(seed.thread_id, thread);
  }
  const batches: Seed[][] = [];
  for (const messages of groups.values()) {
    let batch: Seed[] = [];
    let size = 0;
    const waiting: Seed[][] = [];
    for (const message of messages.values()) {
      const seed = message[0]!;
      if (seed.role === "assistant") {
        waiting.push(message);
        continue;
      }
      let cost = costOf(message);
      let categories = seed.categories;
      const unit = [...message];
      for (let i = waiting.length - 1; i >= 0; i--) {
        const reply = waiting[i]!;
        const head = reply[0]!;
        if (head.created_at >= seed.created_at) continue;
        const shared = categories.filter((c) => head.categories.includes(c));
        if (!shared.length) continue;
        const extra = costOf(reply);
        if (cost + extra > rawBudget && unit.length > message.length) break;
        categories = shared;
        cost += extra;
        unit.unshift(...reply);
        waiting.splice(i, 1);
      }
      if (
        batch.length &&
        (size + cost > rawBudget ||
          JSON.stringify(categories) !== JSON.stringify(batch[0]!.categories))
      ) {
        batches.push(batch);
        batch = [];
        size = 0;
      }
      batch.push(...unit.map((s) => ({ ...s, categories })));
      size += cost;
    }
    if (batch.length) batches.push(batch);
  }
  return batches.filter((batch) => batch.some((s) => !s.deferred_at));
}

const organizeBatch = Effect.fn("KnowledgeConversation.organizeBatch")(function* (
  lib: Library,
  seeds: Seed[],
  ask: Ask,
  changed: ReadonlySet<string>,
  job?: Schedule.Job,
) {
  const first = seeds[0]!;
  const scope = { threadId: first.thread_id, projectId: first.project_id };
  const allowed = Effect.gen(function* () {
    if (changed.has(scope.threadId) || (job && !(yield* Schedule.ready(job)))) return false;
    const current = yield* pending(lib, first.thread_id);
    return (
      !changed.has(scope.threadId) &&
      seeds.every((s) =>
        current.some((c) => c.seq === s.seq && s.categories.every((k) => c.categories.includes(k))),
      )
    );
  });
  if (!(yield* allowed)) return null;
  // An individual message (or pair) larger than the entire budget cannot
  // safely be split. Defer it without sending a partial or oversized prompt.
  let parsed: NonNullable<ReturnType<typeof Model.validate>>;
  if (costOf(seeds) > rawBudget) {
    parsed = {
      points: [],
      reworded: false,
      conflicts: new Map(),
      deferred: seeds.map((s) => s.seq),
      completed: [],
    };
  } else {
    const known = yield* Model.context(lib, seeds);
    const topics = yield* Model.topics(lib, first.categories);
    if (!(yield* allowed)) return null;
    const result = yield* ask(Model.prompt(seeds, known, topics)).pipe(
      Effect.timeout(KNOWLEDGE_MODEL_TIMEOUT),
      Effect.result,
    );
    if (!(yield* allowed)) return null;
    if (result._tag === "Failure") return yield* result.failure;
    const valid = Model.validate(result.success, seeds, known);
    if (!valid) return yield* invalid("整理结果无法对应原话，已保留原话。");
    parsed = valid;
  }
  return yield* exclusive(
    Effect.gen(function* () {
      yield* resume(lib, job?.thread_id);
      const { changes, retained } = yield* plan(lib, parsed.points);
      const corrections: Array<ConversationRun["corrections"][number]> = [];
      for (const change of changes) {
        const correction = parsed.conflicts.get(change.id);
        if (!correction || change.skip || !change.after) continue;
        const replacement = plainBody(parseGenerated(change.after)!.body);
        for (const doc of correction.originals) {
          const source = yield* verifyDocument(lib.root, doc.path);
          if (source.status !== "found" || source.file.stamp !== doc.stamp)
            return yield* invalid("原件已变更，已保留原话。");
          corrections.push({
            entryId: change.id,
            path: doc.path,
            revision: doc.revision,
            original: doc.original,
            replacement,
            changedAt: correction.changedAt,
          });
        }
      }
      return yield* withSelectionLock(
        Effect.gen(function* () {
          if (!(yield* allowed)) return null;
          return yield* publish(lib, changes, [], {
            ...scope,
            ...(job ? { job } : {}),
            threadTitle: first.thread_title,
            projectTitle: first.project_title,
            reworded: parsed.reworded,
            truncatedReplies: new Set(seeds.filter((s) => s.truncated).map((s) => s.turn_item_id))
              .size,
            deferred: parsed.deferred,
            completed: parsed.completed.filter((seq) => !retained.has(seq)),
            corrections,
          });
        }),
      );
    }),
  );
});

export const organizeNow = Effect.fn("KnowledgeConversation.organizeNow")(function* (
  input: KnowledgeConversationInput,
  ask: Ask | null,
  job?: Schedule.Job,
) {
  const initialConfig = configRevision;
  const lib = (yield* authorized(input))?.library;
  const updateIds: string[] = [];
  let failedCount = 0;
  const result = (
    status: KnowledgeOrganizeNowResult["status"],
    pendingCount = 0,
  ): KnowledgeOrganizeNowResult => ({ status, updateIds, pendingCount, failedCount });
  if (!lib || (job && (lib.key !== job.library || input.threadId !== job.thread_id)))
    return result("disabled");
  // No wait queue: a second click observes the existing run instead of resubmitting its input.
  if (running)
    return result(
      "running",
      (yield* pending(lib, input.threadId)).filter((s) => !s.deferred_at).length,
    );
  const changed = new Set<string>();
  const retry = Effect.gen(function* () {
    if (
      job &&
      initialConfig === configRevision &&
      !changed.has(job.thread_id) &&
      (yield* Schedule.ready(job))
    )
      yield* Schedule.failed(job);
  });
  running = lib.key;
  return yield* Effect.gen(function* () {
    const restored = yield* exclusive(
      Effect.gen(function* () {
        const recovered = yield* resume(lib, job?.thread_id, job ? retry : undefined);
        if (!job && !input.threadId) {
          const topics = yield* reconcileTopics(lib);
          if (topics) updateIds.push(topics);
        }
        return recovered;
      }),
    );
    // Manual recovery covers the entire library. Only return this caller's visible
    // conversation updates, never a document job or a manual undo.
    for (const { id } of restored) {
      const [batch] = (yield* listUpdates({ ...input, updateId: id })).updates;
      if (batch?.source === "conversation" && batch.items.length) updateIds.push(id);
    }
    const groups = batches(yield* pending(lib, input.threadId));
    if (!groups.length) return result(updateIds.length ? "committed" : "empty");
    if (!ask) return yield* invalid("未配置可用的整理模型，已保留原话。");
    const interrupted = new Set<string>();
    yield* watchSelection((test) =>
      Effect.sync(() => {
        for (const [first] of groups) {
          if (first && test({ threadId: first.thread_id, projectId: first.project_id }))
            changed.add(first.thread_id);
        }
      }),
    );
    for (const group of groups) {
      const threadId = group[0]!.thread_id;
      if (interrupted.has(threadId)) continue;
      // Reading the shared index may fail before this conversation has made an attempt.
      let attempted = false;
      const request: Ask = (prompt) => {
        attempted = true;
        return ask(prompt);
      };
      const attempt = yield* organizeBatch(lib, group, request, changed, job).pipe(Effect.result);
      if (attempt._tag === "Failure" || attempt.success === null) {
        if (attempt._tag === "Failure") {
          if (attempted) yield* retry;
          failedCount++;
        }
        interrupted.add(threadId);
      } else updateIds.push(attempt.success);
      // Give other due conversations a turn before the next chunk.
      if (job) break;
    }
    const count = (yield* pending(lib, input.threadId)).filter((s) => !s.deferred_at).length;
    if (!updateIds.length) return result(failedCount ? "failed" : "disabled", count);
    return result(interrupted.size ? "partial" : "committed", count);
  }).pipe(
    Effect.scoped,
    Effect.ensuring(
      Effect.sync(() => {
        running = null;
      }),
    ),
  );
}, Effect.mapError(failure));
