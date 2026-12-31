import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { ensureVibeBossSchema, hasPendingVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "./TaskCardStore.ts";
import * as Model from "./TaskCardModel.ts";

const seed = {
  id: "test-card",
  stage: "active",
  origin: "lead",
  leadThreadId: ThreadId.make("lead"),
  projectId: ProjectId.make("p"),
  projectTitle: "Test",
  title: "Card",
  description: "Description",
  size: "medium",
  kind: "feature",
} as const;
const request = { id: seed.id, clientRequestId: "update", expectedRevision: 1 };
const change = { kind: "rename", input: { ...request, title: "New title" } };
const db = NodeSqliteClient.layer({ filename: ":memory:" });

it.effect("upgrades an existing database once and preserves its data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* ensureVibeBossSchema();
    yield* sql`INSERT INTO vibeboss_memory_outbox VALUES ('pending','{}')`;
    yield* sql`DROP TABLE IF EXISTS vibeboss_task_cards`;
    expect(yield* hasPendingVibeBossSchema()).toBe(true);
    yield* ensureVibeBossSchema();
    expect(yield* hasPendingVibeBossSchema()).toBe(false);
    expect(yield* sql`SELECT id FROM vibeboss_memory_outbox`).toEqual([{ id: "pending" }]);
    const [tables] = yield* sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM sqlite_schema WHERE type='table' AND (name LIKE 'vibeboss_task_card%' OR name='vibeboss_super_agent')`;
    expect(tables?.count).toBe(6);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "replays the original response before revision checking and rejects changed or stale requests",
  () =>
    Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      const store = yield* Store.make;
      yield* store.create(seed);
      const updated = yield* store.change(change, (card) => ({ ...card, title: "New title" }));
      expect(updated.revision).toBe(2);
      expect(
        yield* store.change(change, () => {
          throw new Error("replayed the mutation");
        }),
      ).toEqual(updated);
      const other = yield* Effect.flip(
        store.change({ ...change, input: { ...change.input, title: "Other" } }, (card) => card),
      );
      expect(other.code).toBe("conflict");
      expect(
        (yield* Effect.flip(
          store.change(
            { kind: "rename", input: { ...request, clientRequestId: "next" } },
            (card) => card,
          ),
        )).code,
      ).toBe("conflict");
      expect((yield* store.get(seed.id)).title).toBe("New title");
    }).pipe(Effect.provide(db)),
);

it.effect("only one concurrent write at the same revision wins, with its one delivery", () =>
  Effect.gen(function* () {
    yield* ensureVibeBossSchema();
    const store = yield* Store.make;
    yield* store.create(seed);
    const results = yield* Effect.forEach(
      ["a", "b"],
      (id) =>
        Effect.result(
          store.change(
            {
              kind: "edit",
              input: { ...request, clientRequestId: id },
              delivery: { id, target: "lead", body: { text: id } },
            },
            (card) => ({ ...card, title: id }),
          ),
        ),
      { concurrency: 2 },
    );
    expect(results.map((r) => r._tag).sort()).toEqual(["Failure", "Success"]);
    const card = yield* store.get(seed.id);
    expect(card.revision).toBe(2);
    const { deliveries } = yield* store.recover();
    expect(deliveries.map((d) => d.id)).toEqual([card.title]);
    expect((yield* store.thread(seed.leadThreadId)).cardIds).toEqual([seed.id]);
  }).pipe(Effect.provide(db)),
);

it.effect(
  "reopens a file after 91 days, keeps unfinished work and dispatch IDs, and acknowledges only once",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const open = () => NodeSqliteClient.layer({ filename: root + "/cards.db" });
      yield* Effect.gen(function* () {
        yield* ensureVibeBossSchema();
        const store = yield* Store.make;
        yield* store.create(seed);
        yield* store.change(change, (c) => ({ ...c, title: "First" }));
        yield* store.change(
          {
            kind: "dispatch",
            input: { ...request, clientRequestId: "dispatch:1", expectedRevision: 2 },
          },
          (c) => ({ ...c, followed: true }),
        );
        yield* store.change(
          {
            kind: "plan",
            input: { ...request, clientRequestId: "pending", expectedRevision: 3 },
            pending: true,
            delivery: { id: "msg", target: "lead", body: { text: "One" } },
          },
          (c) => ({ ...c, unread: true }),
        );
        yield* store.attempt("msg");
      }).pipe(Effect.provide(open()));
      yield* TestClock.adjust("91 days");
      yield* Effect.gen(function* () {
        const store = yield* Store.make;
        const sql = yield* SqlClient.SqlClient;
        const rows =
          yield* sql`SELECT request_id FROM vibeboss_task_card_log WHERE request_id IS NOT NULL ORDER BY seq`;
        expect(rows).toEqual([{ request_id: "dispatch:1" }, { request_id: "pending" }]);
        const recovered = yield* store.recover();
        expect(recovered.operations).toMatchObject([{ requestId: "pending", kind: "plan" }]);
        expect(recovered.deliveries).toMatchObject([
          { id: "msg", attempts: 1, body: { text: "One" } },
        ]);
        yield* store.complete("pending", { sent: true });
        yield* store.ack("msg");
        expect(yield* store.recover()).toEqual({ operations: [], deliveries: [] });
        expect((yield* store.get(seed.id)).revision).toBe(4);
      }).pipe(Effect.provide(open()));
    }).pipe(Effect.provide(NodeServices.layer)),
);
it.effect(
  "retries creation with the same card and clears pending approval and its message on a new plan",
  () =>
    Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      const store = yield* Store.make;
      const first = yield* store.create(seed, "open");
      expect(yield* store.create({ ...seed, id: "unused" }, "open")).toEqual(first);
      yield* store.change(
        {
          kind: "answer",
          input: request,
          pending: true,
          delivery: { id: "answer", target: "lead", body: { text: "approved" } },
        },
        (c) => c,
      );
      yield* store.change({ kind: "plan", input: { id: first.id } }, (c) => ({
        ...c,
        planVersion: c.planVersion + 1,
      }));
      expect(yield* store.recover()).toEqual({ operations: [], deliveries: [] });
    }).pipe(Effect.provide(db)),
);

it.effect("cancels the unsent operation as well as its delivery on undo", () =>
  Effect.gen(function* () {
    yield* ensureVibeBossSchema();
    const store = yield* Store.make;
    yield* store.create(seed);
    yield* store.change(
      {
        kind: "rework",
        input: request,
        pending: true,
        delivery: { id: "queued", target: "lead", body: { text: "One" } },
      },
      (c, at) => Model.withUndo(c, { ...c, reworkCount: 1 }, at, "queued"),
    );
    const undone = yield* store.change(
      { kind: "undo", input: { ...request, clientRequestId: "undo", expectedRevision: 2 } },
      Model.undo,
    );
    expect(undone.reworkCount).toBe(0);
    expect(yield* store.recover()).toEqual({ operations: [], deliveries: [] });
  }).pipe(Effect.provide(db)),
);
