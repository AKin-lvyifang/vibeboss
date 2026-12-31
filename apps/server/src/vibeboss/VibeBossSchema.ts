import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { ensurePluginSchema } from "./plugins/PluginStore.ts";
import { ensureSyncSchema } from "./SyncSchema.ts";
import ensureTasteLinks from "./TasteLinksSchema.ts";
import ensureTasteDesignAttempts from "./TasteDesignAttemptsSchema.ts";
import * as KnowledgeFiles164 from "./knowledge/164_KnowledgeFiles.ts";
import * as KnowledgePoints165 from "./knowledge/165_KnowledgePoints.ts";
import * as KnowledgeChunks166 from "./knowledge/166_KnowledgeChunks.ts";
import * as KnowledgeSeeds167 from "./knowledge/167_KnowledgeSeeds.ts";
import * as KnowledgeSchedule168 from "./knowledge/168_KnowledgeSchedule.ts";
import * as KnowledgeTopics169 from "./knowledge/169_KnowledgeTopics.ts";
import * as KnowledgeDeliveries170 from "./knowledge/170_KnowledgeDeliveries.ts";
import * as TurnReceipts171 from "./171_TurnReceipts.ts";
import * as KnowledgeReplies172 from "./knowledge/172_KnowledgeReplies.ts";

// Match both fields so upstream migrations with the same numbers are never removed.
// 0.1.40 used 126/127. Memory builds used 152/153 before release and 162/163 through 0.1.93.
const RELEASED_MIGRATIONS = [
  [126, "VibeBossTaste"],
  [127, "VibeBossTasteDelivery"],
  [152, "VibeBossTasteLinks"],
  [153, "VibeBossTasteDesignAttempts"],
  [162, "VibeBossTasteLinks"],
  [163, "VibeBossTasteDesignAttempts"],
] as const;

export const isVibeBossLegacyMigration = (id: number, name: string) =>
  RELEASED_MIGRATIONS.some(([legacyId, legacyName]) => id === legacyId && name === legacyName);

const vibeBossLegacyMigrationPredicate = (sql: SqlClient.SqlClient) =>
  sql.or(RELEASED_MIGRATIONS.map(([id, name]) => sql`(migration_id = ${id} AND name = ${name})`));

export const releaseVibeBossMigrationIds = Effect.fn("VibeBossSchema.releaseMigrationIds")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const ledger = yield* sql`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
    `;
    if (ledger.length === 0) return;
    const rows = yield* sql<{ readonly migration_id: number }>`
      SELECT migration_id FROM effect_sql_migrations
      WHERE ${vibeBossLegacyMigrationPredicate(sql)}
    `;
    if (rows.length === 0) return;
    yield* sql`DELETE FROM effect_sql_migrations WHERE ${vibeBossLegacyMigrationPredicate(sql)}`;
  },
);

export const hasPendingVibeBossSchema = Effect.fn("VibeBossSchema.hasPending")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [schema] = yield* sql<{
    readonly tableCount: number;
    readonly hasDeliveryId: number;
    readonly hasSelectionMeta: number;
    readonly hasSceneChecked: number;
  }>`
    SELECT
      (SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN (
        'vibeboss_web_push_subscriptions',
        'vibeboss_demo_reservations',
        'vibeboss_taste_entries',
        'vibeboss_taste_links',
        'vibeboss_taste_design_attempts',
        'vibeboss_taste_runs',
        'vibeboss_taste_messages',
        'vibeboss_taste_retries',
        'vibeboss_taste_state',
        'vibeboss_task_cards','vibeboss_task_card_threads','vibeboss_task_card_log',
        'vibeboss_task_card_outbox','vibeboss_task_card_prefs','vibeboss_super_agent','vibeboss_super_agent_peer',
        'vibeboss_memory_proposals','vibeboss_memory_actions','vibeboss_memory_outbox',
        'vibeboss_taste_settlements',
        'vibeboss_sync_group','vibeboss_sync_items','vibeboss_sync_log',
        'vibeboss_service_plugins','vibeboss_plugins','vibeboss_plugin_files','vibeboss_plugin_data','vibeboss_plugin_catalog'
      )) AS tableCount,
      EXISTS (SELECT 1 FROM pragma_table_info('vibeboss_taste_runs') WHERE name = 'delivery_id')
        AS hasDeliveryId,
      EXISTS (SELECT 1 FROM pragma_table_info('vibeboss_taste_runs') WHERE name = 'selection_meta') AS hasSelectionMeta,
      EXISTS (SELECT 1 FROM pragma_table_info('vibeboss_taste_entries') WHERE name = 'scene_checked')
        AS hasSceneChecked
  `;
  if (
    schema?.tableCount !== 28 ||
    schema.hasDeliveryId !== 1 ||
    schema.hasSelectionMeta !== 1 ||
    schema.hasSceneChecked !== 1
  )
    return true;
  if (yield* KnowledgeFiles164.pending) return true;
  if (yield* KnowledgePoints165.pending) return true;
  if (yield* KnowledgeChunks166.pending) return true;
  if (yield* KnowledgeSeeds167.pending) return true;
  if (yield* KnowledgeSchedule168.pending) return true;
  if (yield* KnowledgeTopics169.pending) return true;
  if (yield* KnowledgeDeliveries170.pending) return true;
  if (yield* TurnReceipts171.pending) return true;
  if (yield* KnowledgeReplies172.pending) return true;
  return false;
});

export const ensureVibeBossSchema = Effect.fn("VibeBossSchema.ensure")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_web_push_subscriptions (
        endpoint TEXT PRIMARY KEY NOT NULL, session_id TEXT NOT NULL, p256dh TEXT NOT NULL,
        auth TEXT NOT NULL, created_at TEXT NOT NULL, locale TEXT NOT NULL DEFAULT 'zh'
      )`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_task_cards (
        id TEXT PRIMARY KEY NOT NULL, number INTEGER UNIQUE NOT NULL, project_id TEXT, lead_thread_id TEXT,
        stage TEXT NOT NULL, settled_at TEXT, updated_at TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL
      )`;
      yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_cards_lead ON vibeboss_task_cards(lead_thread_id)`;
      yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_cards_settled ON vibeboss_task_cards(settled_at)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_task_card_threads (
        task_id TEXT PRIMARY KEY NOT NULL, card_id TEXT NOT NULL, thread_id TEXT, environment_id TEXT,
        step_id TEXT, role TEXT NOT NULL, ended_at TEXT, created_at TEXT NOT NULL
      )`;
      yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_card_threads_by_thread ON vibeboss_task_card_threads(thread_id)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_task_card_log (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, card_id TEXT, at TEXT NOT NULL, kind TEXT NOT NULL,
        request_id TEXT UNIQUE, fingerprint TEXT, state TEXT NOT NULL, result TEXT, body TEXT NOT NULL
      )`;
      yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_card_log_state ON vibeboss_task_card_log(state,at)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_task_card_outbox (
        id TEXT PRIMARY KEY NOT NULL, card_id TEXT NOT NULL, target TEXT NOT NULL, body TEXT NOT NULL,
        not_before TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      )`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_task_card_prefs (scope TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_super_agent_peer (
        peer TEXT PRIMARY KEY, sent INTEGER NOT NULL DEFAULT 0, received INTEGER NOT NULL DEFAULT 0,
        replica TEXT, linked_at TEXT, decision TEXT, pending TEXT
      )`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_super_agent (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_memory_proposals (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, body TEXT NOT NULL, pending INTEGER NOT NULL, revision INTEGER NOT NULL)`;
      yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_memory_proposals_thread ON vibeboss_memory_proposals(thread_id,pending)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_memory_actions (id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, body TEXT NOT NULL, done INTEGER NOT NULL)`;
      yield* sql`CREATE INDEX IF NOT EXISTS vibeboss_memory_actions_pending ON vibeboss_memory_actions(proposal_id) WHERE done=0`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_memory_outbox (id TEXT PRIMARY KEY, body TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_demo_reservations(task_id TEXT PRIMARY KEY, child_id TEXT UNIQUE NOT NULL, parent_id TEXT NOT NULL, root TEXT NOT NULL,slot INTEGER NOT NULL,round_id TEXT NOT NULL,agent TEXT NOT NULL,state TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_entries (id TEXT PRIMARY KEY, body TEXT NOT NULL, scene_checked INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_runs (thread_id TEXT NOT NULL, run_id TEXT NOT NULL, matched TEXT NOT NULL, selected TEXT NOT NULL, latency_ms INTEGER NOT NULL, at TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, delivery_id TEXT, selection_meta TEXT, PRIMARY KEY(thread_id, run_id))`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_messages (message_id TEXT PRIMARY KEY, at TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_retries (message_id TEXT PRIMARY KEY, retry_at TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_state (id INTEGER PRIMARY KEY CHECK(id=1), since TEXT NOT NULL, enabled INTEGER NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS vibeboss_taste_settlements (entry_id TEXT NOT NULL, week TEXT NOT NULL, rewritten INTEGER NOT NULL, PRIMARY KEY(entry_id, week))`;
      yield* ensureTasteLinks;

      yield* ensureTasteDesignAttempts;

      const entryColumns = yield* sql<{
        readonly name: string;
      }>`PRAGMA table_info(vibeboss_taste_entries)`;
      if (!entryColumns.some((column) => column.name === "scene_checked")) {
        yield* sql`ALTER TABLE vibeboss_taste_entries ADD COLUMN scene_checked INTEGER NOT NULL DEFAULT 0`;
      }
      // 0.1.40 builds that only ran migration 126 have vibeboss_taste_runs without delivery_id.
      const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(vibeboss_taste_runs)`;
      if (!columns.some((column) => column.name === "delivery_id")) {
        yield* sql`ALTER TABLE vibeboss_taste_runs ADD COLUMN delivery_id TEXT`;
      }
      if (!columns.some((column) => column.name === "selection_meta")) {
        yield* sql`ALTER TABLE vibeboss_taste_runs ADD COLUMN selection_meta TEXT`;
      }

      yield* ensureSyncSchema(sql);
      yield* ensurePluginSchema;
      yield* KnowledgeFiles164.ensure;
      yield* KnowledgePoints165.ensure;
      yield* KnowledgeChunks166.ensure;
      yield* KnowledgeSeeds167.ensure;
      yield* KnowledgeSchedule168.ensure;
      yield* KnowledgeTopics169.ensure;
      yield* KnowledgeDeliveries170.ensure;
      yield* TurnReceipts171.ensure;
      yield* KnowledgeReplies172.ensure;
    }),
  );
});
