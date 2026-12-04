import { assert, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, RunId, ThreadId, VibeBossError } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { ensureVibeBossSchema } from "./VibeBossSchema.ts";
import * as Store from "./TasteStore.ts";
import * as Recall from "./TasteRecall.ts";
import { classifyPending, settle } from "./TasteWorker.ts";

const services = Layer.merge(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Layer.mock(SecretResolver.SecretResolver)({}),
);
const fields = {
  scene: "diagram" as const,
  title: "Lanes",
  avoid: "wrap",
  want: "vertical lanes",
  recallWhen: "draw swimlanes",
};
const source = {
  quote: "vertical please",
  threadId: ThreadId.make("t"),
  threadTitle: "diagrams",
  at: "2026-10-10",
};
const fixture = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const db = yield* SqlClient.SqlClient;
  const entry = yield* Store.create(db, fields, source);
  const legacy = (id: string, scene: string) =>
    db`INSERT INTO vibeboss_taste_entries(id,body) VALUES(${id},${JSON.stringify({ ...entry, id, scene })})`;
  return { db, entry, legacy };
});

it.effect(
  "hides legacy strings even when they collide with a category and protects owner sources",
  () =>
    Effect.gen(function* () {
      const { db, entry, legacy } = yield* fixture;
      yield* legacy("old", "code");
      expect((yield* Store.get(db, "old"))?.scene).toBeNull();
      expect((yield* Store.list(db, false, true)).entries).toEqual([entry]);
      expect(yield* Store.list(db, true, false)).toMatchObject({
        scenes: ["diagram"],
        entries: [
          { id: "old", scene: null, sources: [] },
          { id: entry.id, scene: "diagram", sources: [] },
        ],
      });
      const old = yield* Store.get(db, "old");
      assert.isNotNull(old);
      expect(
        yield* Recall.forTurn(
          {
            db,
            entries: [old],
            resolver: yield* SecretResolver.SecretResolver,
            settings: DEFAULT_SERVER_SETTINGS,
            stop: yield* Deferred.make<void>(),
          },
          ThreadId.make("t"),
          RunId.make("r"),
          fields.recallWhen,
          [],
        ),
      ).toBeNull();
      const edited = yield* Store.change(db, {
        id: "old",
        expectedVersion: 1,
        fields: { ...fields, scene: "doc" },
      });
      expect(edited).toMatchObject({ version: 2, editedByUser: true, scene: "doc" });
      expect(yield* Store.pendingScenes(db, 0)).toEqual([]);
    }).pipe(Effect.provide(services)),
);

it.effect(
  "classifies a bounded batch, preserves live counters, and refreshes the recall cache",
  () =>
    Effect.gen(function* () {
      const { db, legacy } = yield* fixture;
      yield* legacy("one", "old swimlane style");
      yield* legacy("two", "code");
      yield* legacy("three", "custom");
      yield* legacy("four", "other");
      const root = "classify-pending-test";
      Recall.activate(root, {
        db,
        entries: yield* Store.entries(db),
        resolver: yield* SecretResolver.SecretResolver,
        stop: yield* Deferred.make<void>(),
        settings: DEFAULT_SERVER_SETTINGS,
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => Recall.deactivate(root)));
      const replies = ['{"scene":"diagram"}', '{"scene":null}', '{"scene":"other"}'];
      let calls = 0;
      const cursor = yield* classifyPending(
        db,
        (prompt) =>
          Effect.gen(function* () {
            const index = calls++;
            if (index === 0) {
              expect(prompt).toContain("old swimlane style");
              const current = yield* Store.get(db, "one");
              assert.isNotNull(current);
              yield* Store.save(db, Store.counted(current, "2026-11-02", { tasks: 1 }));
            }
            return replies[index]!;
          }).pipe(Effect.orDie),
        0,
        root,
      );
      expect(calls).toBe(3);
      expect((yield* Store.pendingScenes(db, cursor)).map((r) => JSON.parse(r.body).id)).toEqual([
        "four",
      ]);
      expect(Recall.active(root)?.entries.find((e) => e.id === "one")).toMatchObject({
        scene: "diagram",
        version: 2,
        editedByUser: false,
        author: "model",
        sources: [source],
        weeklyHits: [{ tasks: 1 }],
      });
      for (const id of ["two", "three"])
        expect(yield* Store.get(db, id)).toMatchObject({ scene: null, version: 1 });
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
  "retries transport and parse failures without overwriting a concurrent user edit or deletion",
  () =>
    Effect.gen(function* () {
      const { db, legacy } = yield* fixture;
      yield* legacy("old", "old text");
      for (const reply of [
        Effect.fail(new VibeBossError({ detail: "unavailable" })),
        Effect.succeed("broken json"),
        Effect.succeed("{}"),
      ]) {
        yield* classifyPending(db, () => reply, 0, "unused");
        expect(yield* Store.pendingScenes(db, 0)).toHaveLength(1);
      }
      yield* classifyPending(
        db,
        () =>
          Store.change(db, {
            id: "old",
            expectedVersion: 1,
            fields: { ...fields, scene: "image" },
          }).pipe(Effect.orDie, Effect.as('{"scene":"diagram"}')),
        0,
        "unused",
      );
      expect(yield* Store.get(db, "old")).toMatchObject({
        version: 2,
        scene: "image",
        editedByUser: true,
      });
      yield* legacy("removed", "old text");
      yield* classifyPending(
        db,
        () =>
          Store.change(db, { id: "removed", expectedVersion: 1 }).pipe(
            Effect.orDie,
            Effect.as('{"scene":"diagram"}'),
          ),
        0,
        "unused",
      );
      expect(yield* Store.get(db, "removed")).toBeNull();
    }).pipe(Effect.provide(services)),
);

it.effect(
  "weekly rewrite preserves the category and never settles a pending or unclassified row",
  () =>
    Effect.gen(function* () {
      const { db, entry } = yield* fixture;
      yield* TestClock.setTime(Date.parse("2026-12-01T04:00:00Z"));
      const history = {
        ...entry,
        createdAt: "2026-11-01T12:00:00Z",
        weeklyHits: ["2026-11-16", "2026-11-23"].map((week) => ({
          week,
          tasks: 2,
          injections: 2,
          corrections: 1,
        })),
      };
      yield* Store.save(db, history);
      for (const [id, checked] of [
        ["pending", 0],
        ["unclassified", 1],
      ] as const) {
        yield* db`INSERT INTO vibeboss_taste_entries(id,scene_checked,body) VALUES(${id},${checked},${JSON.stringify({ ...history, id, scene: null, revisions: 2 })})`;
      }
      let attempts = 0;
      yield* settle(db, () =>
        Effect.sync(() => {
          attempts++;
          return JSON.stringify({
            fields: { ...fields, scene: "code", title: "Revised" },
            scriptable: null,
          });
        }),
      );
      expect(attempts).toBe(1);
      expect(yield* Store.get(db, entry.id)).toMatchObject({
        title: "Revised",
        scene: "diagram",
        version: 2,
      });
      expect(yield* db`SELECT entry_id FROM vibeboss_taste_settlements`).toEqual([
        { entry_id: entry.id },
      ]);
      expect(yield* Store.entries(db)).toHaveLength(3);
    }).pipe(Effect.provide(services)),
);
