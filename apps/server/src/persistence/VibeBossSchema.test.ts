import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { runServicePreflight } from "../cloud/servicePreflight.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
import { ensureVibeBossSchema } from "../vibeboss/VibeBossSchema.ts";
import { databaseMigrationHead } from "./databaseMigrationHead.ts";
import { hasPendingMigrations, migrationManifest, runMigrations } from "./Migrations.ts";

const tasteTables = [
  "vibeboss_demo_reservations",
  "vibeboss_taste_entries",
  "vibeboss_taste_messages",
  "vibeboss_taste_retries",
  "vibeboss_taste_runs",
  "vibeboss_taste_settlements",
  "vibeboss_taste_state",
] as const;

const openTemporaryDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filename = path.join(yield* fs.makeTempDirectoryScoped(), "statev2.sqlite");
  return { filename, layer: NodeSqliteClient.layer({ filename }) };
});

// Keep the released schema in the fixture so a change to the new schema cannot hide an upgrade bug.
const seedLegacyDatabase = Effect.fn(function* (hasDeliveryId: boolean) {
  yield* runMigrations({ toMigrationInclusive: 125 });
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE vibeboss_demo_reservations(task_id TEXT PRIMARY KEY, child_id TEXT UNIQUE NOT NULL, parent_id TEXT NOT NULL, root TEXT NOT NULL,slot INTEGER NOT NULL,round_id TEXT NOT NULL,agent TEXT NOT NULL,state TEXT NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_entries (id TEXT PRIMARY KEY, body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_runs (thread_id TEXT NOT NULL, run_id TEXT NOT NULL, matched TEXT NOT NULL, selected TEXT NOT NULL, latency_ms INTEGER NOT NULL, at TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(thread_id, run_id))`;
  yield* sql`CREATE TABLE vibeboss_taste_messages (message_id TEXT PRIMARY KEY, at TEXT NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_retries (message_id TEXT PRIMARY KEY, retry_at TEXT NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_state (id INTEGER PRIMARY KEY CHECK(id=1), since TEXT NOT NULL, enabled INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE vibeboss_taste_settlements (entry_id TEXT NOT NULL, week TEXT NOT NULL, rewritten INTEGER NOT NULL, PRIMARY KEY(entry_id, week))`;
  yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (126, 'VibeBossTaste')`;
  yield* sql`INSERT INTO vibeboss_demo_reservations VALUES ('task', 'child', 'parent', '/project', 2, 'round', 'agent', 'submitted')`;
  yield* sql`INSERT INTO vibeboss_taste_entries VALUES ('entry', '{"rule":"saved"}')`;
  yield* sql`INSERT INTO vibeboss_taste_runs VALUES ('parent', 'run', '["entry"]', '["entry"]', 35, '2026-12-03', 1)`;
  yield* sql`INSERT INTO vibeboss_taste_messages VALUES ('message', '2026-12-03')`;
  yield* sql`INSERT INTO vibeboss_taste_retries VALUES ('retry', '2026-12-04')`;
  yield* sql`INSERT INTO vibeboss_taste_state VALUES (1, '2026-12-03', 1)`;
  yield* sql`INSERT INTO vibeboss_taste_settlements VALUES ('entry', '2026-W49', 1)`;
  if (hasDeliveryId) {
    yield* sql`ALTER TABLE vibeboss_taste_runs ADD COLUMN delivery_id TEXT`;
    yield* sql`UPDATE vibeboss_taste_runs SET delivery_id = 'delivery' WHERE run_id = 'run'`;
    yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (127, 'VibeBossTasteDelivery')`;
  }
});

const readLegacyData = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* Effect.forEach(tasteTables, (table) =>
    table === "vibeboss_taste_runs"
      ? sql`SELECT thread_id, run_id, matched, selected, latency_ms, at, delivered FROM vibeboss_taste_runs`
      : table === "vibeboss_taste_entries"
        ? sql`SELECT id,body FROM vibeboss_taste_entries`
        : sql`SELECT * FROM ${sql(table)}`,
  );
});

const expectCurrentSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  expect(yield* sql`SELECT name FROM pragma_table_info('vibeboss_web_push_subscriptions')`).toEqual(
    ["endpoint", "session_id", "p256dh", "auth", "created_at", "locale"].map((name) => ({ name })),
  );
  const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  expect(history.map(({ migration_id, name }) => [migration_id, name])).toEqual(migrationManifest);
  expect(history).toContainEqual({ migration_id: 126, name: "ScheduledTaskPendingOutcome" });
  expect(
    yield* sql`SELECT name FROM pragma_index_list('orchestration_v2_projection_runs')
      WHERE name = 'orchestration_v2_projection_runs_scheduled_prompt_idx'`,
  ).toHaveLength(1);
  const scheduledColumns = yield* sql<{
    readonly name: string;
  }>`PRAGMA table_info(scheduled_tasks)`;
  expect(scheduledColumns.map(({ name }) => name)).toEqual(
    expect.arrayContaining(["pending_outcome_thread_id", "pending_outcome_message_id"]),
  );
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ${sql.in(tasteTables)} ORDER BY name
  `;
  expect(tables.map(({ name }) => name)).toEqual(tasteTables);
  expect(
    yield* sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='vibeboss_taste_design_attempts'`,
  ).toHaveLength(1);
  expect(
    yield* sql`SELECT 1 FROM sqlite_schema WHERE type='table' AND name='vibeboss_taste_links'`,
  ).toHaveLength(1);
  const runColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(vibeboss_taste_runs)`;
  expect(runColumns.filter(({ name }) => name === "delivery_id")).toHaveLength(1);
  expect(runColumns.filter(({ name }) => name === "selection_meta")).toHaveLength(1);
  expect(
    yield* sql`SELECT name FROM pragma_table_info('vibeboss_taste_entries') WHERE name='scene_checked'`,
  ).toHaveLength(1);
  expect(yield* hasPendingMigrations()).toBe(false);
});

it.layer(NodeServices.layer)("VibeBoss schema upgrades", (it) => {
  it.effect.each([
    { version: "0.1.40 (126 and 127)", hasDeliveryId: true },
    { version: "126 only", hasDeliveryId: false },
  ])("upgrades $version with its data intact", ({ hasDeliveryId }) =>
    Effect.gen(function* () {
      const { filename, layer } = yield* openTemporaryDatabase;
      const originalData = yield* Effect.gen(function* () {
        yield* seedLegacyDatabase(hasDeliveryId);
        expect(yield* hasPendingMigrations()).toBe(true);
        return yield* readLegacyData;
      }).pipe(Effect.provide(layer));

      expect(databaseMigrationHead(filename)).toBe(migrationManifest.at(-1)?.[0]);
      expect(
        runServicePreflight({ databasePath: filename, launcherProtocol: SERVICE_LAUNCHER_PROTOCOL })
          .status,
      ).toBe("ready");
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(yield* runMigrations()).toEqual(migrationManifest.filter(([id]) => id > 125));
        yield* expectCurrentSchema;
        expect(yield* readLegacyData).toEqual(originalData);
        expect(
          yield* sql`SELECT delivery_id, selection_meta FROM vibeboss_taste_runs WHERE run_id = 'run'`,
        ).toEqual([{ selection_meta: null, delivery_id: hasDeliveryId ? "delivery" : null }]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("repairs a missing push table once without consuming a migration number", () =>
    Effect.gen(function* () {
      const { layer } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* sql`DROP TABLE vibeboss_web_push_subscriptions`;
        expect(yield* hasPendingMigrations()).toBe(true);
        expect(yield* runMigrations()).toEqual([]);
        expect(yield* runMigrations()).toEqual([]);
        yield* expectCurrentSchema;
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("initializes a blank database", () =>
    Effect.gen(function* () {
      const { layer } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        expect(yield* hasPendingMigrations()).toBe(true);
        yield* runMigrations();
        yield* expectCurrentSchema;
        expect(yield* readLegacyData).toEqual(tasteTables.map(() => []));
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "replays upstream 152 and 153 over a pre-merge memory database without losing links",
    () =>
      Effect.gen(function* () {
        const { layer, filename } = yield* openTemporaryDatabase;
        yield* Effect.gen(function* () {
          yield* runMigrations({ toMigrationInclusive: 151 });
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES
          (152, 'VibeBossTasteLinks'), (153, 'VibeBossTasteDesignAttempts')`;
          yield* sql`CREATE TABLE vibeboss_taste_links (
          left_id TEXT, right_id TEXT, origin TEXT, reason TEXT, operation_id TEXT,
          PRIMARY KEY(left_id, right_id))`;
          yield* sql`INSERT INTO vibeboss_taste_links VALUES ('a','b','manual','keep','op')`;
        }).pipe(Effect.provide(layer));
        expect(
          runServicePreflight({
            databasePath: filename,
            launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
          }).status,
        ).toBe("ready");
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect(yield* runMigrations()).toEqual(migrationManifest.filter(([id]) => id > 151));
          expect(yield* sql`SELECT reason FROM vibeboss_taste_links`).toEqual([{ reason: "keep" }]);
          expect(
            yield* sql`SELECT name FROM sqlite_schema WHERE type='index' AND name IN (
            'orchestration_v2_projection_threads_guest_share_idx',
            'orchestration_events_v2_run_updated_idx')`,
          ).toHaveLength(2);
          yield* expectCurrentSchema;
          expect(yield* runMigrations()).toEqual([]);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped),
  );

  it.effect("upgrades the 0.1.93 ledger and keeps both private tables and their data", () =>
    Effect.gen(function* () {
      const { layer, filename } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        yield* runMigrations({ toMigrationInclusive: 161 });
        yield* ensureVibeBossSchema();
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES
          (162, 'VibeBossTasteLinks'), (163, 'VibeBossTasteDesignAttempts')`;
        yield* sql`INSERT INTO vibeboss_taste_links VALUES ('a','b','manual','keep','op')`;
        yield* sql`INSERT INTO vibeboss_taste_design_attempts VALUES
          ('thread','run','delivery','demo_open','now','[]',2)`;
      }).pipe(Effect.provide(layer));
      expect(
        runServicePreflight({ databasePath: filename, launcherProtocol: SERVICE_LAUNCHER_PROTOCOL })
          .status,
      ).toBe("ready");
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect(yield* runMigrations()).toEqual(migrationManifest.filter(([id]) => id > 161));
        yield* expectCurrentSchema;
        expect(yield* sql`SELECT reason FROM vibeboss_taste_links`).toEqual([{ reason: "keep" }]);
        expect(yield* sql`SELECT delivery_id FROM vibeboss_taste_design_attempts`).toEqual([
          { delivery_id: "delivery" },
        ]);
        expect(yield* runMigrations()).toEqual([]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("detects a missing selection_meta even with a current migration ledger", () =>
    Effect.gen(function* () {
      const { layer } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* sql`DROP TABLE vibeboss_taste_design_attempts`;
        expect(yield* hasPendingMigrations()).toBe(true);
        expect(yield* runMigrations()).toEqual([]);
        yield* expectCurrentSchema;
        yield* sql`DROP TABLE vibeboss_taste_links`;
        expect(yield* hasPendingMigrations()).toBe(true);
        expect(yield* runMigrations()).toEqual([]);
        yield* expectCurrentSchema;
        yield* sql`ALTER TABLE vibeboss_taste_runs DROP COLUMN selection_meta`;
        expect(yield* hasPendingMigrations()).toBe(true);
        expect(yield* runMigrations()).toEqual([]);
        yield* expectCurrentSchema;
        expect(yield* runMigrations()).toEqual([]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("repairs knowledge index tables independently of the upstream migration ledger", () =>
    Effect.gen(function* () {
      const { layer } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        const ledger = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
        yield* sql`INSERT INTO vibeboss_kb_updates(library,id,created_at,status) VALUES ('library','one','now','pending')`;
        yield* sql`DROP TABLE vibeboss_kb_aliases`;
        expect(yield* hasPendingMigrations()).toBe(true);
        yield* runMigrations();
        expect(yield* hasPendingMigrations()).toBe(false);
        expect(yield* sql`SELECT id FROM vibeboss_kb_updates`).toEqual([{ id: "one" }]);
        expect(yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`).toEqual(
          ledger,
        );
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "upgrades the point journal at 164 without losing a pending update or claiming an upstream id",
    () =>
      Effect.gen(function* () {
        const { layer } = yield* openTemporaryDatabase;
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations();
          const ledger = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
          yield* sql`DROP TABLE vibeboss_kb_sources`;
          yield* sql`DROP TABLE vibeboss_kb_exclusions`;
          yield* sql`DROP TABLE vibeboss_kb_skips`;
          yield* sql`INSERT INTO vibeboss_kb_updates(library,id,created_at,status) VALUES ('old','kept','now','pending')`;
          expect(yield* hasPendingMigrations()).toBe(true);
          yield* runMigrations();
          expect(yield* hasPendingMigrations()).toBe(false);
          expect(yield* sql`SELECT id FROM vibeboss_kb_updates`).toEqual([{ id: "kept" }]);
          expect(yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`).toEqual(
            ledger,
          );
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped),
  );

  it.effect("adds chunk checkpoints to a 165 database without dropping deferred originals", () =>
    Effect.gen(function* () {
      const { layer } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        const ledger = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
        yield* sql`DROP TABLE vibeboss_kb_terms`;
        yield* sql`DROP TABLE vibeboss_kb_limits`;
        yield* sql`DROP TABLE vibeboss_kb_chunks`;
        yield* sql`INSERT INTO vibeboss_kb_sources(library,path,stamp,revision,status) VALUES ('old','chapters.md','a','v1','deferred')`;
        expect(yield* hasPendingMigrations()).toBe(true);
        yield* runMigrations();
        expect(yield* hasPendingMigrations()).toBe(false);
        expect(yield* sql`SELECT status FROM vibeboss_kb_sources`).toEqual([
          { status: "deferred" },
        ]);
        expect(yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`).toEqual(
          ledger,
        );
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("adds conversation history to a 166 database without losing document checkpoints", () =>
    Effect.gen(function* () {
      const { layer } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        const ledger = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
        yield* sql`DROP TABLE vibeboss_kb_corrections`;
        yield* sql`DROP TABLE vibeboss_kb_conversations`;
        yield* sql`DROP TABLE vibeboss_kb_seeds`;
        yield* sql`INSERT INTO vibeboss_kb_chunks(library,path,revision,ordinal,first_char,last_char,attempts,reply)
          VALUES ('old','chapters.md','a',0,0,12000,1,'saved')`;
        expect(yield* hasPendingMigrations()).toBe(true);
        yield* runMigrations();
        expect(yield* hasPendingMigrations()).toBe(false);
        expect(yield* sql`SELECT reply FROM vibeboss_kb_chunks`).toEqual([{ reply: "saved" }]);
        expect(yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`).toEqual(
          ledger,
        );
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("schedules only undecided work on upgrade from 167 and preserves retry deadlines", () =>
    Effect.gen(function* () {
      const { layer } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        const ledger = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
        yield* sql`DROP TABLE vibeboss_kb_schedule`;
        yield* sql`DROP TABLE vibeboss_kb_seed_receipts`;
        yield* sql`DROP INDEX vibeboss_kb_expiry`;
        yield* sql`INSERT INTO vibeboss_kb_seeds(library,thread_id,message_id,offset,text,categories,created_at,deferred_at)
          VALUES ('a','new','1',0,'hello','[]','1970-01-01T00:00:00.000Z',NULL),
                 ('a','reserved','2',0,'wait','[]','1970-01-01T00:00:00.000Z','1970-01-01T01:00:00.000Z')`;
        expect(yield* hasPendingMigrations()).toBe(true);
        yield* runMigrations();
        expect(yield* hasPendingMigrations()).toBe(false);
        expect(yield* sql`SELECT thread_id,next_at FROM vibeboss_kb_schedule`).toEqual([
          { thread_id: "new", next_at: 1800000 },
        ]);
        yield* sql`UPDATE vibeboss_kb_schedule SET attempts=3,next_at=9000000`;
        // Simulate the next (168 -> 169) upgrade with a live retry deadline.
        yield* sql`DROP TABLE vibeboss_kb_topics`;
        yield* sql`DROP TABLE vibeboss_kb_topic_exclusions`;
        expect(yield* hasPendingMigrations()).toBe(true);
        yield* runMigrations();
        expect(yield* hasPendingMigrations()).toBe(false);
        expect(yield* sql`SELECT * FROM vibeboss_kb_topics`).toEqual([]);
        expect(yield* sql`SELECT * FROM vibeboss_kb_topic_exclusions`).toEqual([]);
        expect(yield* sql`SELECT attempts,next_at FROM vibeboss_kb_schedule`).toEqual([
          { attempts: 3, next_at: 9000000 },
        ]);
        expect(yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`).toEqual(
          ledger,
        );
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect("adds knowledge deliveries without resetting either memory's existing state", () =>
    Effect.gen(function* () {
      const { layer } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        const ledger = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
        yield* sql`INSERT INTO vibeboss_kb_updates(library,id,created_at,status) VALUES('kb','one','now','committed')`;
        yield* sql`DROP TABLE vibeboss_kb_deliveries`;
        expect(yield* hasPendingMigrations()).toBe(true);
        expect(yield* runMigrations()).toEqual([]);
        yield* expectCurrentSchema;
        expect(yield* sql`SELECT entry_id FROM vibeboss_kb_deliveries`).toEqual([]);
        // A 170 database has accepted receipts, but no pending state yet.
        yield* sql`DROP INDEX vibeboss_kb_pending_run`;
        yield* sql`ALTER TABLE vibeboss_kb_deliveries DROP COLUMN delivered`;
        yield* sql`ALTER TABLE vibeboss_taste_runs DROP COLUMN pending_attempt`;
        yield* sql`INSERT INTO vibeboss_kb_deliveries(library,thread_id,run_id,attempt_id,delivery_id,provider_thread_id,boundary,entry_id,revision,digest,method,latency_ms,delivered_at)
          VALUES('kb','thread','run','attempt','delivery','provider',0,'existing',1,'digest','name',0,'now')`;
        expect(yield* hasPendingMigrations()).toBe(true);
        expect(yield* runMigrations()).toEqual([]);
        yield* expectCurrentSchema;
        expect(yield* sql`SELECT entry_id,delivered FROM vibeboss_kb_deliveries`).toEqual([
          { entry_id: "existing", delivered: 1 },
        ]);
        expect(yield* sql`SELECT id FROM vibeboss_kb_updates`).toEqual([{ id: "one" }]);
        expect(yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`).toEqual(
          ledger,
        );
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "upgrades old knowledge seeds as owner speech at 172 without changing the upstream ledger",
    () =>
      Effect.gen(function* () {
        const { layer } = yield* openTemporaryDatabase;
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations();
          const ledger = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
          yield* sql`DROP TABLE vibeboss_kb_reply_grants`;
          yield* sql`ALTER TABLE vibeboss_kb_conversations DROP COLUMN truncated_replies`;
          for (const column of ["role", "run_id", "turn_item_id", "truncated"])
            yield* sql`ALTER TABLE vibeboss_kb_seeds DROP COLUMN ${sql(column)}`;
          yield* sql`INSERT INTO vibeboss_kb_seeds(library,thread_id,message_id,offset,text,categories,created_at)
          VALUES ('lib','t','msg',0,'旧原话','[]','2026-01-02')`;
          expect(yield* hasPendingMigrations()).toBe(true);
          yield* runMigrations();
          expect(yield* hasPendingMigrations()).toBe(false);
          expect(
            yield* sql`SELECT text,role,run_id,turn_item_id,truncated FROM vibeboss_kb_seeds`,
          ).toEqual([
            { text: "旧原话", role: "user", run_id: null, turn_item_id: null, truncated: 0 },
          ]);
          expect(yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`).toEqual(
            ledger,
          );
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped),
  );

  it.effect("can restart an upgraded database without any migration writes", () =>
    Effect.gen(function* () {
      const { layer } = yield* openTemporaryDatabase;
      yield* Effect.gen(function* () {
        yield* seedLegacyDatabase(true);
        yield* runMigrations();
      }).pipe(Effect.provide(layer));
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA query_only = ON`;
        expect(yield* runMigrations()).toEqual([]);
        yield* expectCurrentSchema;
        expect(
          yield* sql`SELECT delivery_id, selection_meta FROM vibeboss_taste_runs WHERE run_id = 'run'`,
        ).toEqual([{ selection_meta: null, delivery_id: "delivery" }]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );
});
