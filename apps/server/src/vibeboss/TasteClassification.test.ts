import { assert, expect, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Links from "./TasteLinks.ts";
import { backfillQuestions } from "./TasteQuestions.ts";
import * as Recall from "./TasteRecall.ts";
import * as Store from "./TasteStore.ts";
import { classifyPending, settle } from "./TasteWorker.ts";
import { ensureVibeBossSchema } from "./VibeBossSchema.ts";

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
        expect((yield* Effect.result(classifyPending(db, () => reply, 0, "unused")))._tag).toBe(
          "Failure",
        );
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

it.effect("weekly observation keeps repeatedly corrected entries and skips unclassified rows", () =>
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
    yield* db`UPDATE vibeboss_taste_entries SET body=${JSON.stringify(history)} WHERE id=${entry.id}`;
    const revised = { ...history, id: "twice", revisions: 2 };
    yield* db`INSERT INTO vibeboss_taste_entries(id,scene_checked,body) VALUES('twice',1,${JSON.stringify(revised)})`;
    for (const [id, checked] of [
      ["pending", 0],
      ["unclassified", 1],
    ] as const) {
      yield* db`INSERT INTO vibeboss_taste_entries(id,scene_checked,body) VALUES(${id},${checked},${JSON.stringify({ ...history, id, scene: null, revisions: 2 })})`;
    }
    yield* settle(db);
    yield* settle(db);
    expect(yield* Store.get(db, entry.id)).toEqual(history);
    expect(yield* Store.get(db, revised.id)).toEqual(revised);
    const observed = yield* db`SELECT entry_id,rewritten FROM vibeboss_taste_settlements`;
    expect(observed).toHaveLength(2);
    expect(observed).toEqual(
      expect.arrayContaining([
        { entry_id: entry.id, rewritten: 0 },
        { entry_id: "twice", rewritten: 0 },
      ]),
    );
    expect(yield* Store.entries(db)).toHaveLength(4);
  }).pipe(Effect.provide(services)),
);

it.effect(
  "backfills 43 classified rules in six batches without disclosing questions or changing content",
  () =>
    Effect.gen(function* () {
      const { db, entry, legacy } = yield* fixture;
      yield* legacy("old", "diagram");
      const exception = "原样引用";
      for (let i = 1; i < 43; i++)
        yield* Store.create(db, { ...fields, title: "Rule " + i, exception });
      const before = yield* Store.list(db, true, true);
      const sizes: number[] = [];
      const ask = (prompt: string) =>
        Effect.sync(() => {
          const batch = JSON.parse(prompt.split("\n").at(-1)!) as {
            id: string;
            exception?: string;
          }[];
          sizes.push(batch.length);
          expect(prompt).not.toContain(source.quote);
          for (const row of batch) if (row.id !== entry.id) expect(row.exception).toBe(exception);
          return JSON.stringify({
            questions: batch.map(({ id }) => ({ id, question: "Is this a new diagram?" })),
          });
        });
      yield* backfillQuestions(db, ask);
      yield* Store.save(db, Store.counted(entry, "2026-11-02", { tasks: 1 }));
      yield* backfillQuestions(db, ask);
      expect(sizes).toEqual([8, 8, 8, 8, 8, 3]);
      const rows =
        yield* db`SELECT id FROM vibeboss_taste_entries WHERE json_extract(body,'$.judgment.entryVersion')=1 AND json_extract(body,'$.judgment.ruleVersion')=1`;
      expect(rows).toHaveLength(43);
      expect(
        (yield* Store.list(db, true, true)).entries.map((e) => ({ ...e, weeklyHits: [] })),
      ).toEqual(before.entries);
      expect(JSON.stringify(yield* Store.list(db, false, false))).not.toContain("judgment");
      const edited = yield* Store.change(db, {
        id: entry.id,
        expectedVersion: 1,
        fields: { ...fields, exception },
      });
      expect(edited.exception).toBe(exception);
      expect(edited).not.toHaveProperty("judgment");
      yield* backfillQuestions(db, ask);
      expect(sizes.at(-1)).toBe(1);
      const preserved = yield* Store.change(db, { id: entry.id, expectedVersion: 2, fields });
      expect(preserved.exception).toBe(exception);
      const cleared = yield* Store.change(db, {
        id: entry.id,
        expectedVersion: 3,
        fields: { ...fields, exception: "" },
      });
      expect(cleared.exception).toBe("");
    }).pipe(Effect.provide(services)),
);

it.effect("retries missing or stale questions and never restores deleted or edited content", () =>
  Effect.gen(function* () {
    const { db, entry } = yield* fixture;
    const removed = yield* Store.create(db, fields);
    const duplicate = yield* Store.create(db, fields);
    const valid = yield* Store.create(db, fields);
    const question = "Is this a new diagram?";
    yield* backfillQuestions(db, () =>
      Effect.gen(function* () {
        yield* Store.change(db, {
          id: entry.id,
          expectedVersion: 1,
          fields: { ...fields, exception: "only a draft" },
        });
        yield* Store.change(db, { id: removed.id, expectedVersion: 1 });
        return JSON.stringify({
          questions: [
            { id: entry.id, question },
            { id: removed.id, question },
            { id: "unknown", question },
            { id: valid.id, question },
            { id: duplicate.id, question },
            { id: duplicate.id, question },
            null,
          ],
        });
      }).pipe(Effect.orDie),
    );
    const done = db`SELECT id FROM vibeboss_taste_entries WHERE json_extract(body,'$.judgment.question') IS NOT NULL`;
    expect(yield* done).toEqual([{ id: valid.id }]);
    yield* backfillQuestions(db, () => Effect.succeed("{")).pipe(Effect.ignore);
    yield* backfillQuestions(db, (prompt) =>
      Effect.sync(() => {
        expect(prompt).toContain("only a draft");
        expect(prompt).not.toContain(valid.id);
        expect(prompt).not.toContain(removed.id);
        return JSON.stringify({
          questions: [
            { id: entry.id, question },
            { id: duplicate.id, question },
          ],
        });
      }),
    );
    expect(yield* done).toHaveLength(3);
    yield* db`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.judgment.ruleVersion',0) WHERE id=${entry.id}`;
    yield* backfillQuestions(db, (prompt) =>
      Effect.sync(() => {
        expect(prompt).toContain(entry.id);
        expect(prompt).not.toContain(duplicate.id);
        return JSON.stringify({ questions: [{ id: entry.id, question }] });
      }),
    );
    expect(
      yield* db`SELECT id FROM vibeboss_taste_entries WHERE json_extract(body,'$.judgment.entryVersion')=2 AND json_extract(body,'$.judgment.ruleVersion')=1`,
    ).toEqual([{ id: entry.id }]);
  }).pipe(Effect.provide(services)),
);

type Batch = { batch: { id: string }[] };
const batchOf = (prompt: string) => (JSON.parse(prompt.split("\n").at(-1)!) as Batch).batch;
it.effect(
  "records empty results, retries only missing batches and honors manual disconnections in both directions",
  () =>
    Effect.gen(function* () {
      const { db, entry } = yield* fixture;
      const second = yield* Store.create(db, { ...fields, title: "Second" });
      const relation = {
        id: entry.id,
        relatedId: second.id,
        expectedVersion: 1,
        expectedRelatedVersion: 1,
        connected: false,
      };
      yield* Links.setRelation(db, relation);
      expect(
        (yield* Effect.result(
          Links.setRelation(db, { ...relation, relatedId: entry.id, connected: true }),
        ))._tag,
      ).toBe("Failure");
      expect(
        (yield* Effect.result(
          Links.setRelation(db, { ...relation, expectedRelatedVersion: 2, connected: true }),
        ))._tag,
      ).toBe("Failure");
      for (let i = 0; i < 41; i++) yield* Store.create(db, { ...fields, title: "Extra-" + i });
      const before = yield* Store.entries(db);
      const calls: number[] = [];
      const ask = (prompt: string) =>
        Effect.sync(() => {
          const batch = batchOf(prompt);
          calls.push(batch.length);
          return JSON.stringify({
            results: batch.map(({ id }) => ({
              id,
              related:
                id === entry.id || id === second.id
                  ? [{ id: id === entry.id ? second.id : entry.id, reason: "same diagram" }]
                  : [],
            })),
          });
        });
      let count = 0;
      yield* Effect.result(
        Links.backfill(db, (prompt) =>
          ++count === 2 ? Effect.fail(new VibeBossError({ detail: "offline" })) : ask(prompt),
        ),
      );
      expect(calls).toEqual([8]);
      yield* Links.backfill(db, ask);
      yield* Links.backfill(db, ask);
      expect(calls).toEqual([8, 8, 8, 8, 8, 3]);
      expect(yield* Store.entries(db)).toEqual(before);
      expect(yield* Links.detail(db, second.id, false)).toMatchObject({
        relations: [],
        entry: { sources: [] },
      });
      expect(yield* db`SELECT origin FROM vibeboss_taste_links`).toEqual([{ origin: "blocked" }]);
      yield* Links.setRelation(db, { ...relation, connected: true, reason: "shared" });
      expect((yield* Links.detail(db, second.id, true)).relations).toEqual([
        { id: entry.id, version: 1, title: fields.title, origin: "manual", reason: "shared" },
      ]);
      yield* Store.change(db, {
        id: entry.id,
        expectedVersion: 1,
        fields: { ...fields, title: "Edited" },
      });
      yield* Links.backfill(db, ask);
      expect(calls.at(-1)).toBe(1);
      expect(yield* db`SELECT origin FROM vibeboss_taste_links`).toEqual([{ origin: "manual" }]);
      yield* Store.change(db, { id: second.id, expectedVersion: 1 });
      expect(yield* db`SELECT origin FROM vibeboss_taste_links`).toEqual([]);
    }).pipe(Effect.provide(services)),
);
it.effect(
  "never connects a stale peer or an invented id, and recalculates only incident automatic edges after edits",
  () =>
    Effect.gen(function* () {
      const { db, entry } = yield* fixture;
      const b = yield* Store.create(db, fields);
      const c = yield* Store.create(db, fields);
      const results = (id: string) =>
        JSON.stringify({ results: [{ id: entry.id, related: [{ id, reason: "same workflow" }] }] });
      yield* Links.backfill(db, () =>
        Store.change(db, { id: b.id, expectedVersion: 1, fields }).pipe(
          Effect.orDie,
          Effect.as(results(b.id)),
        ),
      );
      yield* Links.backfill(db, () => Effect.succeed(results("missing")));
      yield* Links.backfill(db, () => Effect.succeed(results(entry.id)));
      expect(
        yield* db`SELECT id FROM vibeboss_taste_entries WHERE json_extract(body,'$.linksChecked') IS NOT NULL`,
      ).toEqual([]);
      const pair = (id: string) => ({ id, reason: "same workflow" });
      yield* Links.backfill(db, () =>
        Effect.succeed(
          JSON.stringify({
            results: [
              { id: entry.id, related: [pair(b.id)] },
              { id: b.id, related: [pair(entry.id), pair(c.id)] },
              { id: c.id, related: [pair(b.id)] },
            ],
          }),
        ),
      );
      expect(yield* db`SELECT * FROM vibeboss_taste_links`).toHaveLength(2);
      expect((yield* Links.detail(db, entry.id, true)).relations.map((r) => r.id)).toEqual([b.id]);
      yield* Store.change(db, {
        id: entry.id,
        expectedVersion: 1,
        fields: { ...fields, title: "Other" },
      });
      expect((yield* Links.detail(db, b.id, true)).relations.map((r) => r.id)).toEqual([c.id]);
    }).pipe(Effect.provide(services)),
);
