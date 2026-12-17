import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { runServicePreflight } from "../cloud/servicePreflight.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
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
