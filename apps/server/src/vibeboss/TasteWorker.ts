import { ownerMessageFilter } from "./ownerMessages.ts";
import * as DateTime from "effect/DateTime";
import {
  TasteFields,
  isTasteScene,
  type TasteEntry,
  type ThreadId,
  VibeBossError,
  type ServerSettings,
} from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as ServerConfig from "../config.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import { memoryModelAsk } from "./ProjectMemoryTidyWorker.ts";
import { backfillQuestions } from "./TasteQuestions.ts";
import { automaticPitfall } from "./VibeBossMemoryProposals.ts";
import type { NodeId, ProjectId, RunId } from "@t3tools/contracts";
import * as VibeBoss from "./VibeBoss.ts";
import * as Store from "./TasteStore.ts";
import * as Recall from "./TasteRecall.ts";
import * as Judge from "./JudgeModel.ts";

type Ask = (prompt: string) => Effect.Effect<string, VibeBossError>;
import { CLASSIFY, EXTRACT, SCREEN_CORRECTION } from "./TastePrompts.ts";
const quote = Schema.NonEmptyString.check(Schema.isMaxLength(300));
const scriptable = Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(300)));
const extractedFields = TasteFields.mapFields(({ scene: _scene, ...fields }) => fields);
const decodeClassification = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ scene: Schema.NullOr(Schema.String) })),
);
const Result = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("skip") }),
  Schema.Struct({ kind: Schema.Literal("match"), id: Schema.NonEmptyString, quote }),
  Schema.Struct({
    kind: Schema.Literal("new"),
    fields: Schema.Struct({ ...extractedFields.fields, scene: Schema.optionalKey(Schema.Unknown) }),
    scriptable,
    quote,
  }),
]);
const readResult = Schema.decodeEffect(Schema.fromJsonString(Result));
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
  const found = providers
    .filter((p) => p.enabled)
    .flatMap((p) => p.skills)
    .filter(
      (skill) =>
        skill.enabled &&
        text.toLowerCase().includes(skill.name.toLowerCase()) &&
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
export const extract = Effect.fn("TasteWorker.extract")(function* (
  db: SqlClient.SqlClient,
  settings: ServerSettings,
  ask: Ask,
  r: Row,
) {
  if ((yield* db`SELECT 1 FROM vibeboss_taste_messages WHERE message_id=${r.message_id}`).length)
    return;
  // ownerMessageFilter selects the original user projection, before prompt injection.
  // Keep markup and trailing qualifiers, even on long messages.
  const cleaned = r.text.trim();
  const catalog = yield* Store.entries(db);
  const classified = catalog.filter(Store.isClassified);
  let result: typeof Result.Type = { kind: "skip" };
  let usedCatalog = false;
  if (cleaned && cleaned !== CUT_OFF && !cleaned.startsWith("/")) {
    const screen = settings.judgeModel
      ? yield* Judge.judge(settings, cleaned, { correction: SCREEN_CORRECTION }, true)
      : null;
    if (!screen || !("scores" in screen) || (screen.scores.correction ?? 0) >= 0.7) {
      const config = yield* VibeBoss.readConfig();
      usedCatalog = true;
      result = yield* readResult(
        yield* ask(
          EXTRACT +
            "\n" +
            encodeJson({
              user: cleaned,
              previous: r.previous,
              existing: classified.map((e) => ({ id: e.id, title: e.title, scene: e.scene })),
              rules: config.leadRules.slice(0, 6000),
              skills: yield* relatedSkills(cleaned + " " + (r.previous ?? "")),
              personal: config.sharedRules?.slice(0, 3000),
            }),
        ),
      );
    }
  }
  const decision = result;
  yield* db.withTransaction(
    Effect.gen(function* () {
      // Claim once in this transaction. A stale decision must roll back this claim
      // so extractOrDefer can retry the original message with a fresh catalog.
      const inserted =
        yield* db`INSERT OR IGNORE INTO vibeboss_taste_messages(message_id,at) VALUES(${r.message_id},${r.created_at}) RETURNING message_id`;
      if (!inserted.length) return;
      // Even "skip" and "duplicate" depend on the other candidates. Roll back the claim
      // before interpreting any model response if its comparison set has changed.
      if (usedCatalog) {
        const now = yield* Store.entries(db);
        const versions = new Map(catalog.map((e) => [e.id, e.version]));
        if (now.length !== catalog.length || now.some((e) => versions.get(e.id) !== e.version))
          return yield* new VibeBossError({ detail: "避坑记忆在提炼期间已更改，需要重新判断。" });
      }
      if (
        decision.kind === "skip" ||
        !cleaned.includes(decision.quote) ||
        !r.text.includes(decision.quote)
      )
        return;
      const source = {
        quote: decision.quote,
        threadId: r.thread_id,
        threadTitle: r.title,
        at: r.created_at,
      };
      if (decision.kind === "new") {
        const { scene } = decision.fields;
        if (!isTasteScene(scene)) return;
        if (r.project_id && r.run_id && r.node_id) {
          yield* automaticPitfall(
            {
              threadId: r.thread_id,
              projectId: r.project_id,
              title: r.title,
              runId: r.run_id,
              nodeId: r.node_id,
            },
            {
              kind: "add",
              fields: { ...decision.fields, scene },
              source,
              scriptable: decision.scriptable,
            },
            r.message_id,
          ).pipe(Effect.provideService(SqlClient.SqlClient, db));
        } else yield* Store.create(db, { ...decision.fields, scene }, source, decision.scriptable);
        return;
      }
      const candidate = classified.find((e) => e.id === decision.id);
      if (!candidate) return;
      const current = yield* Store.get(db, decision.id);
      if (!current || current.version !== candidate.version)
        return yield* new VibeBossError({ detail: "匹配的避坑记忆已经改变，需要重新判断。" });
      yield* Store.save(db, {
        ...Store.counted(current, Store.weekOf(r.created_at), { corrections: 1 }),
        updatedAt: r.created_at,
        sources: [...current.sources, source].slice(-5),
      });
    }),
  );
});
export const extractOrDefer = (
  db: SqlClient.SqlClient,
  settings: ServerSettings,
  ask: Ask,
  row: Row,
) =>
  extract(db, settings, ask, row).pipe(
    Effect.catch(() =>
      Effect.gen(function* () {
        const next = DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 10 }));
        yield* db`INSERT INTO vibeboss_taste_retries(message_id,retry_at) VALUES(${row.message_id},${next}) ON CONFLICT(message_id) DO UPDATE SET retry_at=excluded.retry_at`;
        yield* Effect.logWarning("Taste memory message deferred");
      }),
    ),
  );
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
      e.scene === null ||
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
    yield* Effect.gen(function* () {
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
    }).pipe(Effect.catch(() => Effect.logWarning("Taste memory classification deferred")));
  }
  return rows.at(-1)?.row_id ?? 0;
});
export const pendingMessages = Effect.fn("TasteWorker.pendingMessages")(function* (
  db: SqlClient.SqlClient,
) {
  const now = yield* DateTime.now;
  const cutoff = DateTime.formatIso(DateTime.subtract(now, { days: 180 }));
  const rows =
    yield* db<Row>`SELECT m.message_id,m.thread_id,t.title,t.project_id,r.run_id,json_extract(r.payload_json,'$.rootNodeId') AS node_id,m.created_at,json_extract(m.payload_json,'$.text') AS text,
 (SELECT substr(json_extract(a.payload_json,'$.text'),-1500) FROM orchestration_v2_projection_messages a WHERE a.thread_id=m.thread_id AND a.role='assistant' AND a.created_at<m.created_at ORDER BY a.created_at DESC LIMIT 1) AS previous
 FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_threads t ON t.thread_id=m.thread_id
 JOIN orchestration_v2_projection_runs r ON r.run_id=m.run_id
 WHERE r.status='completed' AND ${ownerMessageFilter(db)}
 AND NOT EXISTS(SELECT 1 FROM vibeboss_taste_retries f WHERE f.message_id=m.message_id AND f.retry_at>${DateTime.formatIso(now)})
 AND m.created_at>=(SELECT since FROM vibeboss_taste_state WHERE id=1) AND m.created_at>=${cutoff}
 AND NOT EXISTS(SELECT 1 FROM vibeboss_taste_messages seen WHERE seen.message_id=m.message_id) ORDER BY m.created_at,m.message_id LIMIT 32`;
  return { rows, cutoff };
});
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
      prev.settings = cfg;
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
  let classificationCursor = 0;
  const cycle = Effect.gen(function* () {
    const state = Recall.active(root);
    if (!state || !ask) return;
    const work = Effect.gen(function* () {
      const { rows, cutoff } = yield* pendingMessages(db);
      for (const row of rows)
        yield* extractOrDefer(db, state.settings, ask, row).pipe(
          Effect.provideService(SecretResolver.SecretResolver, resolver),
        );
      if (rows.length < 32) yield* settle(db);
      yield* db`DELETE FROM vibeboss_taste_retries WHERE retry_at<${cutoff} OR message_id IN (SELECT message_id FROM vibeboss_taste_messages)`;
      yield* db`DELETE FROM vibeboss_taste_messages WHERE at<${cutoff}`;
      yield* db`DELETE FROM vibeboss_taste_runs WHERE at<${cutoff}`;
      yield* db`DELETE FROM vibeboss_taste_settlements WHERE week<${cutoff.slice(0, 10)}`;
      yield* Recall.refresh(root, false);
      if (rows.length === 32) yield* Queue.offer(wake, undefined);
      else {
        // A newly completed turn takes priority over an outstanding legacy classification.
        classificationCursor = yield* classifyPending(db, ask, classificationCursor, root).pipe(
          Effect.raceFirst(Queue.peek(wake).pipe(Effect.as(classificationCursor))),
        );
        yield* backfillQuestions(db, ask).pipe(
          Effect.raceFirst(Queue.peek(wake)),
          Effect.catch(() => Effect.logWarning("Taste question generation deferred")),
        );
      }
    });
    yield* Effect.raceFirst(work, Deferred.await(state.stop));
  });
  yield* forkParked(
    Effect.forever(
      Queue.take(wake).pipe(
        Effect.andThen(
          cycle.pipe(Effect.catch(() => Effect.logWarning("Taste memory worker round deferred"))),
        ),
      ),
    ),
  );
});

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
