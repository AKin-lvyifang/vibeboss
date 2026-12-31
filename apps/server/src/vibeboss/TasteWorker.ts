import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { VibeBossError } from "@t3tools/contracts/vibeboss";
import { isTasteScene, type TasteEntry } from "@t3tools/contracts/vibebossTaste";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ownerMessageFilter } from "./ownerMessages.ts";

import type { NodeId, ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Judge from "./JudgeModel.ts";
import { memoryModelAsk } from "./ProjectMemoryTidyWorker.ts";
import { bypassScreen, readResult, resolveChange, type Decision } from "./TasteDecisions.ts";
import * as Links from "./TasteLinks.ts";
import { CLASSIFY, EXTRACT, SCREEN_CORRECTION } from "./TastePrompts.ts";
import { backfillQuestions } from "./TasteQuestions.ts";
import * as Recall from "./TasteRecall.ts";
import * as Store from "./TasteStore.ts";
import * as VibeBoss from "./VibeBoss.ts";
import { automaticPitfall } from "./VibeBossMemoryProposals.ts";

type Ask = (prompt: string) => Effect.Effect<string, VibeBossError>;
const decodeClassification = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ scene: Schema.NullOr(Schema.String) })),
);
const WAIT_MS = 10 * 60_000;
const RETRY_MS = 30 * 60_000;
const MAX_RETRY_MS = 6 * 60 * 60_000;
const BACKFILL_MS = 6 * 60 * 60_000;
const SCREEN_MS = 8_000;
const BATCH_SIZE = 60;
const BATCH_CHARS = 60_000;
const CUT_OFF = "帮我梳理主控规则";
type Row = {
  project_id?: ProjectId;
  run_id?: RunId;
  node_id?: NodeId;
  message_id: string;
  thread_id: ThreadId;
  title: string;
  text: string;
  created_at: string;
  previous: string | null;
};
const relatedSkills = Effect.fn("TasteWorker.relatedSkills")(function* (text: string) {
  const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lower = text.toLowerCase();
  const found = providers
    .filter((p) => p.enabled)
    .flatMap((p) => p.skills)
    .filter(
      (skill) =>
        skill.enabled &&
        lower.includes(skill.name.toLowerCase()) &&
        path.isAbsolute(skill.path) &&
        path.basename(skill.path) === "SKILL.md",
    );
  const excerpts: string[] = [];
  for (const file of [...new Set(found.map((skill) => skill.path))].slice(0, 2)) {
    const excerpt = yield* Effect.gen(function* () {
      const stat = yield* fs.stat(file);
      if (stat.type !== "File" || Number(stat.size) > 160_000) return "";
      return (yield* fs.readFileString(file)).slice(0, 2000);
    }).pipe(Effect.orElseSucceed(() => ""));
    if (excerpt) excerpts.push(excerpt);
  }
  return excerpts;
});
const markProcessed = (db: SqlClient.SqlClient, row: Row) =>
  db`INSERT OR IGNORE INTO vibeboss_taste_messages(message_id,at)
      VALUES(${row.message_id},${row.created_at}) RETURNING message_id`;

const decodeBatch = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ results: Schema.Array(Schema.Unknown) })),
);
const readNumber = Schema.decodeUnknownOption(Schema.Struct({ n: Schema.Int }));

const extractBatch = Effect.fn("TasteWorker.extractBatch")(function* (
  db: SqlClient.SqlClient,
  ask: Ask,
  rows: readonly Row[],
  state: ReturnType<typeof initialState>,
) {
  const { retried, unreadable } = state;
  const config = yield* VibeBoss.readConfig();
  const messages = rows.map((r, i) => ({ n: i + 1, user: r.text.trim(), previous: r.previous }));
  const skills = yield* relatedSkills(
    messages.map((m) => m.user + " " + (m.previous ?? "")).join("\n"),
  );
  const catalog = yield* Store.entries(db);
  const versions = new Map(catalog.map((e) => [e.id, e.version]));
  const existing = catalog.filter(Store.isActive).map((e) => ({
    ...Links.content(e),
    editedByUser: e.editedByUser,
  }));
  const reply = yield* ask(
    EXTRACT +
      "\n" +
      encodeJson({
        existing,
        rules: config.leadRules.slice(0, 6000),
        personal: config.sharedRules?.slice(0, 3000) ?? "",
        skills,
        messages,
      }),
  );
  const decoded = yield* Effect.result(decodeBatch(reply));
  if (decoded._tag === "Failure") {
    state.limit = Math.max(1, Math.floor(state.limit / 2));
    if (rows.length === 1) {
      const row = rows[0]!;
      if (unreadable.has(row.message_id)) {
        yield* markProcessed(db, row);
        unreadable.delete(row.message_id);
        retried.delete(row.message_id);
        // The culprit is gone, so the remaining messages can use full batches again.
        state.failures = 0;
        state.limit = BATCH_SIZE;
        yield* Effect.logWarning("Skipping an unreadable single taste message after two attempts");
        return;
      }
      unreadable.add(row.message_id);
    }
    return yield* decoded.failure;
  }
  state.failures = 0;
  const { results } = decoded.success;
  // Missing means skip. A malformed or repeated answer for a known number gets one retry.
  const decisions = new Map<number, Decision | null>();
  for (const result of results) {
    const number = readNumber(result);
    if (Option.isNone(number) || number.value.n < 1 || number.value.n > rows.length) {
      yield* Effect.logWarning("Ignoring unknown taste message number");
      continue;
    }
    const { n } = number.value;
    decisions.set(n, decisions.has(n) ? null : Option.getOrNull(readResult(result)));
  }
  const retry = new Set<string>();
  yield* db.withTransaction(
    Effect.gen(function* () {
      // All decisions, including omissions, depend on this exact pre-request catalog.
      let live = yield* Store.entries(db);
      if (live.length !== versions.size || live.some((e) => versions.get(e.id) !== e.version))
        return yield* Effect.fail("catalogChanged" as const);
      const retired = new Set<string>();
      for (const [i, r] of rows.entries()) {
        const decision = decisions.get(i + 1);
        if (decision === null || (decision && "id" in decision && retired.has(decision.id))) {
          if (!retried.has(r.message_id)) {
            retry.add(r.message_id);
            continue;
          }
          yield* Effect.logWarning("Skipping an invalid taste decision after two attempts");
          yield* markProcessed(db, r);
          continue;
        }
        if (!(yield* markProcessed(db, r)).length || !decision || decision.kind === "skip")
          continue;
        const user = messages[i]!.user;
        if (!user.includes(decision.quote) || !r.text.includes(decision.quote)) continue;
        let change = resolveChange(
          decision,
          user,
          { threadId: r.thread_id, threadTitle: r.title, at: r.created_at },
          live.filter(Store.isActive),
        );
        if (!change) continue;
        if (change.kind === "merge" && change.expectedVersion !== versions.get(change.id)) {
          // The model never saw this batch's earlier additions. Regenerate from the final text.
          const {
            question: _question,
            generalUi: _generalUi,
            related: _related,
            ...delta
          } = change;
          change = delta;
        }
        const saved = yield* automaticPitfall(
          {
            threadId: r.thread_id,
            title: r.title,
            ...(r.project_id ? { projectId: r.project_id } : {}),
            ...(r.run_id ? { runId: r.run_id } : {}),
            ...(r.node_id ? { nodeId: r.node_id } : {}),
          },
          change,
          r.message_id,
        ).pipe(
          Effect.provideService(SqlClient.SqlClient, db),
          Effect.catchTags({
            VibeBossError: (error) =>
              Effect.logWarning("Taste memory write rejected", { detail: error.detail }),
          }),
        );
        if (!saved) continue;
        if (change.kind === "supersede") retired.add(change.id);
        if (i + 1 < rows.length) live = yield* Store.entries(db);
      }
    }),
  );
  // A rollback must not consume a message's remaining attempt.
  for (const { message_id } of rows) {
    unreadable.delete(message_id);
    if (retry.has(message_id)) retried.add(message_id);
    else retried.delete(message_id);
  }
});

const initialState = () => ({
  failures: 0,
  limit: BATCH_SIZE,
  retried: new Set<string>(),
  unreadable: new Set<string>(),
});
export const extract = Effect.fn("TasteWorker.extract")(function* (
  db: SqlClient.SqlClient,
  settings: ServerSettings,
  ask: Ask,
  rows: readonly Row[],
  state = initialState(),
) {
  const pending: Row[] = [];
  let busy = false;
  for (const row of rows) {
    if (
      (yield* db`SELECT 1 FROM vibeboss_taste_messages WHERE message_id=${row.message_id}`).length
    )
      continue;
    const user = row.text.trim();
    const eligible = user && user !== CUT_OFF && !user.startsWith("/");
    const screen =
      eligible && settings.judgeModel && !bypassScreen(user)
        ? yield* Judge.judge(
            settings,
            user,
            { correction: SCREEN_CORRECTION },
            true,
            (yield* Clock.currentTimeMillis) + SCREEN_MS,
          )
        : null;
    if (screen && "error" in screen && screen.error === "busy") {
      busy = true;
      continue;
    }
    if (!eligible || (screen && "scores" in screen && (screen.scores.correction ?? 0) < 0.7)) {
      yield* markProcessed(db, row);
      state.retried.delete(row.message_id);
      state.unreadable.delete(row.message_id);
      continue;
    }
    pending.push(row);
  }
  // A successful prefix does not tell us whether the unreadable message is still ahead.
  for (let i = 0; i < pending.length;) {
    const from = i;
    let size = 0;
    while (i < pending.length && i - from < state.limit) {
      const row = pending[i]!;
      const length = row.text.trim().length + (row.previous?.length ?? 0);
      if (i > from && size + length > BATCH_CHARS) break;
      size += length;
      i++;
    }
    yield* extractBatch(db, ask, pending.slice(from, i), state);
    // The last batch is refreshed after settlement. Publish earlier ones before the next request.
    if (i < pending.length)
      yield* Recall.refresh((yield* ServerConfig.ServerConfig).stateDir, false);
  }
  return { busy };
});
type WeekEvidence = { id: string; version: number; tasks: number; in_context: number };

// Shanghai week boundaries. A previously delivered rule can still be present without a fresh send.
const lastWeekEvidence = Effect.fn("TasteWorker.lastWeekEvidence")(function* (
  db: SqlClient.SqlClient,
  week: string,
) {
  const end = DateTime.subtract(DateTime.makeUnsafe(week), { hours: 8 });
  const start = DateTime.subtract(end, { days: 7 });
  const rows = yield* db<WeekEvidence>`SELECT v.key AS id, v.value AS version, count(*) AS tasks,
    sum(EXISTS (SELECT 1 FROM json_each(r.selected) WHERE value=v.key)
      OR EXISTS (SELECT 1 FROM json_each(r.selection_meta,'$.present') WHERE value=v.key)) AS in_context
    FROM vibeboss_taste_runs r JOIN json_each(r.selection_meta,'$.entryVersions') v
    WHERE r.delivered=1 AND r.at>=${DateTime.formatIso(start)} AND r.at<${DateTime.formatIso(end)}
      AND json_valid(r.selection_meta) AND json_extract(r.selection_meta,'$.schemaVersion')=2
    GROUP BY v.key,v.value`;
  return new Map(rows.map((row) => [row.id + ":" + row.version, row]));
});

export function assess(
  entry: TasteEntry,
  currentWeek: string,
  observedSince = entry.createdAt,
  evidence?: WeekEvidence,
) {
  const last = DateTime.formatIsoDateUtc(
    DateTime.subtract(DateTime.makeUnsafe(currentWeek), { days: 7 }),
  );
  const week = entry.weeklyHits.find((w) => w.week === last);
  // A mixed-version week or missing pre-upgrade evidence cannot support a conclusion.
  if (!week?.tasks || week.week <= Store.weekOf(observedSince) || evidence?.tasks !== week.tasks)
    return "watch";
  if (!evidence.in_context) return "selection";
  return week.corrections ? "watch" : "ok";
}
export const settle = Effect.fn("TasteWorker.settle")(function* (db: SqlClient.SqlClient) {
  const week = Store.weekOf(DateTime.formatIso(yield* DateTime.now));
  const evidence = yield* Effect.cached(lastWeekEvidence(db, week));
  for (const e of yield* Store.entries(db)) {
    if (
      !Store.isActive(e) ||
      !e.weeklyHits.some((w) => w.week < week) ||
      (yield* db`SELECT 1 FROM vibeboss_taste_settlements WHERE entry_id=${e.id} AND week=${week}`)
        .length
    )
      continue;
    const revisions = yield* db<{
      week: string;
    }>`SELECT week FROM vibeboss_taste_settlements WHERE entry_id=${e.id} AND rewritten=1 ORDER BY week DESC LIMIT 1`;
    const action = assess(
      e,
      week,
      revisions[0]?.week ?? e.createdAt,
      (yield* evidence).get(e.id + ":" + e.version),
    );
    yield* db.withTransaction(
      Effect.gen(function* () {
        const current = yield* Store.get(db, e.id);
        if (!current || current.version !== e.version) return;
        const inserted =
          yield* db`INSERT OR IGNORE INTO vibeboss_taste_settlements(entry_id,week,rewritten) VALUES(${e.id},${week},0) RETURNING week`;
        if (!inserted.length) return;
        yield* Store.save(db, {
          ...current,
          status: action === "ok" ? "ok" : "watch",
          selectionProblem: action === "selection",
        });
      }),
    );
  }
});
export const classifyPending = Effect.fn("TasteWorker.classifyPending")(function* (
  db: SqlClient.SqlClient,
  ask: Ask,
  afterRow: number,
  root: string,
) {
  const rows = yield* Store.pendingScenes(db, afterRow);
  for (const row of rows) {
    const entry = yield* Store.readLegacy(row.body);
    const { scene, title, avoid, want, recallWhen, sources } = entry;
    const result = yield* decodeClassification(
      yield* ask(
        CLASSIFY +
          "\n" +
          encodeJson({
            scene,
            title,
            avoid,
            want,
            recallWhen,
            quotes: sources.map((s) => s.quote),
          }),
      ),
    );
    const category = isTasteScene(result.scene) ? result.scene : null;
    yield* Store.finishClassification(db, entry.id, entry.version, category).pipe(
      Effect.flatMap((changed) => (changed ? Recall.refresh(root, false) : Effect.void)),
      Effect.uninterruptible,
    );
  }
  return rows.at(-1)?.row_id ?? 0;
});
export const pendingMessages = Effect.fn("TasteWorker.pendingMessages")(function* (
  db: SqlClient.SqlClient,
) {
  const now = yield* DateTime.now;
  const cutoff = DateTime.formatIso(DateTime.subtract(now, { days: 180 }));
  const rows = yield* db<
    Row & { completed_at: string }
  >`SELECT COALESCE(r.completed_at,m.created_at) AS completed_at,m.message_id,m.thread_id,t.title,t.project_id,r.run_id,json_extract(r.payload_json,'$.rootNodeId') AS node_id,m.created_at,json_extract(m.payload_json,'$.text') AS text,
 (SELECT substr(json_extract(a.payload_json,'$.text'),-1500) FROM orchestration_v2_projection_messages a WHERE a.thread_id=m.thread_id AND a.role='assistant' AND a.created_at<m.created_at ORDER BY a.created_at DESC LIMIT 1) AS previous
 FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id
 JOIN orchestration_v2_projection_runs r ON r.run_id=m.run_id
 WHERE r.status='completed' AND ${ownerMessageFilter(db)}
 AND m.created_at>=(SELECT since FROM vibeboss_taste_state WHERE id=1) AND m.created_at>=${cutoff}
 AND NOT EXISTS(SELECT 1 FROM vibeboss_taste_messages seen WHERE seen.message_id=m.message_id) ORDER BY m.created_at,m.message_id`;
  return { rows, cutoff };
});
const modelKey = (settings: ServerSettings) => {
  const { instanceId, model } =
    settings.memoryModelSelection ?? settings.textGenerationModelSelection;
  return encodeJson([instanceId, model]);
};

export function makeRound(db: SqlClient.SqlClient, root: string, ask: Ask) {
  const state = initialState();
  let retryAt = 0,
    lastModel = "",
    backfillAt = 0,
    classificationCursor = 0;
  return Effect.fn("TasteWorker.round")(function* (settings: ServerSettings) {
    const now = yield* Clock.currentTimeMillis;
    const model = modelKey(settings);
    if (state.failures && lastModel !== model) retryAt = 0;
    lastModel = model;
    const { rows, cutoff } = yield* pendingMessages(db);
    let next = Infinity;
    if (now < retryAt) next = retryAt;
    else if (rows.length) {
      const due =
        rows.reduce(
          (min, row) => Math.min(min, DateTime.makeUnsafe(row.completed_at).epochMilliseconds),
          Infinity,
        ) + WAIT_MS;
      if (!state.failures && now < due) next = due;
      else {
        const outcome = yield* Effect.result(extract(db, settings, ask, rows, state));
        if (outcome._tag === "Failure") {
          const conflict = outcome.failure === "catalogChanged";
          if (!conflict) state.failures++;
          const delay = conflict
            ? WAIT_MS
            : Math.min(RETRY_MS * 2 ** (state.failures - 1), MAX_RETRY_MS);
          retryAt = (yield* Clock.currentTimeMillis) + delay;
          next = retryAt;
          yield* Effect.logWarning("Taste memory extraction deferred", { conflict, delay });
        } else if (outcome.success.busy) {
          // The judge was busy. Do not retry on every new completion or count this as a failure.
          retryAt = (yield* Clock.currentTimeMillis) + WAIT_MS;
          next = retryAt;
        } else if (state.retried.size) {
          // Recheck the remaining messages' own completion times after the batch.
          next = now;
        } else state.limit = BATCH_SIZE;
      }
    } else state.limit = BATCH_SIZE;
    yield* settle(db);
    yield* db`DELETE FROM vibeboss_taste_messages WHERE at<${cutoff}`;
    yield* db`DELETE FROM vibeboss_taste_runs WHERE at<${cutoff}`;
    yield* db`DELETE FROM vibeboss_taste_design_attempts WHERE at<${cutoff}`;
    yield* db`DELETE FROM vibeboss_taste_settlements WHERE week<${cutoff.slice(0, 10)}`;
    yield* Recall.refresh(root, false);

    const started = yield* Clock.currentTimeMillis;
    if (state.failures && retryAt > started) return retryAt;
    if (started >= backfillAt) {
      yield* Effect.gen(function* () {
        classificationCursor = yield* classifyPending(db, ask, classificationCursor, root);
        yield* backfillQuestions(db, ask);
        yield* Links.backfill(db, ask);
      }).pipe(Effect.catch(() => Effect.logWarning("Taste memory backfill deferred")));
      // Disabling interrupts the effect before this point. Resume unfinished work on enable.
      backfillAt = started + BACKFILL_MS;
    }
    return Math.min(next, backfillAt);
  });
}

export const start = Effect.fn("TasteWorker.start")(function* () {
  const db = yield* SqlClient.SqlClient,
    root = (yield* ServerConfig.ServerConfig).stateDir,
    resolver = yield* SecretResolver.SecretResolver;
  const settingsService = yield* ServerSettingsService.ServerSettingsService,
    providers = yield* ProviderRegistry.ProviderRegistry;
  const generation = yield* Effect.serviceOption(TextGeneration.TextGeneration),
    orchestrator = yield* Orchestrator.OrchestratorV2;
  const changes = yield* settingsService.subscribeChanges;
  const ask = Option.isSome(generation)
    ? memoryModelAsk({
        settings: settingsService,
        providers,
        cwd: root,
        textGeneration: generation.value,
      })
    : null;
  const wake = yield* Queue.dropping<void>(1);
  let initialized = false;
  const configure = Effect.fn("TasteWorker.configure")(function* (cfg: ServerSettings) {
    const prev = Recall.active(root);
    if (initialized && !prev && !cfg.tasteMemoryEnabled) return;
    initialized = true;
    if (prev && cfg.tasteMemoryEnabled) {
      const changed = modelKey(prev.settings) !== modelKey(cfg);
      prev.settings = cfg;
      if (changed) yield* Queue.offer(wake, undefined);
      return;
    }
    if (prev) {
      Recall.deactivate(root);
    }
    if (!cfg.tasteMemoryEnabled) {
      yield* db`UPDATE vibeboss_taste_state SET enabled=0 WHERE id=1 AND enabled=1`;
      return;
    }
    const stop = yield* Deferred.make<void>();
    // A buffered "on" event may arrive after "off". Publish the new cycle under the settings lock.
    const opened = yield* settingsService.withSettingsSnapshot((current) =>
      Effect.gen(function* () {
        if (!current.tasteMemoryEnabled) return false;
        const since = DateTime.formatIso(yield* DateTime.now);
        yield* db`INSERT INTO vibeboss_taste_state(id,since,enabled) VALUES(1,${since},1) ON CONFLICT(id) DO UPDATE SET since=CASE WHEN enabled=1 THEN since ELSE excluded.since END,enabled=1`;
        Recall.activate(root, {
          db,
          resolver,
          settings: current,
          entries: yield* Store.entries(db),
          stop,
          wake: Queue.offer(wake, undefined).pipe(Effect.asVoid),
        });
        return true;
      }),
    );
    if (!opened) {
      initialized = false;
      return;
    }
    const completions = Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      event.type === "run.updated" && event.payload.status === "completed"
        ? Queue.offer(wake, undefined).pipe(Effect.asVoid)
        : Effect.void,
    );
    const daily = Effect.repeat(Queue.offer(wake, undefined), Schedule.spaced("1 day"));
    yield* forkParked(
      Effect.all([completions, daily], { concurrency: 2, discard: true }).pipe(
        Effect.raceFirst(Deferred.await(stop)),
      ),
    );
  });
  yield* configure(yield* settingsService.getSettings);
  yield* Effect.addFinalizer(() => Effect.sync(() => Recall.deactivate(root)));
  yield* forkParked(Stream.runForEach(changes, configure));
  if (!ask) return;
  const round = makeRound(db, root, ask);
  let due: number | undefined;
  yield* forkParked(
    Effect.forever(
      Effect.gen(function* () {
        const wait = due === undefined ? undefined : due - (yield* Clock.currentTimeMillis);
        if (wait === undefined) yield* Queue.take(wake);
        else if (wait > 0) yield* Queue.take(wake).pipe(Effect.timeoutOption(wait));
        due = undefined;
        const state = Recall.active(root);
        if (!state) return;
        const next = yield* round(state.settings).pipe(
          Effect.provideService(SecretResolver.SecretResolver, resolver),
          Effect.raceFirst(Deferred.await(state.stop)),
          Effect.catch(() => Effect.logWarning("Taste memory worker round deferred")),
        );
        if (typeof next === "number") due = next;
      }),
    ),
  );
});

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
