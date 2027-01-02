import * as Model from "./TaskCardModel.ts";
import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  TASK_CARD_METHODS as M,
  TaskCard,
  TaskCardError,
} from "@t3tools/contracts/vibebossTaskCards";
import {
  SUPER_AGENT_METHODS as A,
  superAgentProjectId,
  superAgentThreadId,
  DEFAULT_SUPER_AGENT_AUTO_START,
  SuperAgentState,
} from "@t3tools/contracts/vibebossSuperAgent";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Agent from "../superAgent/SuperAgent.ts";
import * as Store from "./TaskCardStore.ts";
import { layerMemory } from "../../persistence/Sqlite.ts";
import * as Cards from "./TaskCards.ts";

const db = NodeSqliteClient.layer({ filename: ":memory:" });
const projectId = ProjectId.make("p");
const threadId = ThreadId.make("t");
const data = {
  id: "card",
  title: "Build",
  description: "Ship",
  projectId,
  projectTitle: "Product",
  kind: "feature",
  size: "medium",
  origin: "superAgent",
  stage: "draft",
} as const;
const fixture = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const store = yield* Store.make;
  const rpc = Cards.connection(store, {
    canMerge: false,
    lead: () => Effect.succeed({ projectId, title: "Task" }),
    projectTitle: () => Effect.succeed("Product"),
  });
  return { store, rpc };
});
it.effect("settles the lead's thread with its last listed task and brings it back", () =>
  Effect.gen(function* () {
    const { store } = yield* fixture;
    const calls: Array<readonly [string, boolean]> = [];
    const rpc = Cards.connection(
      store,
      {
        canMerge: false,
        lead: () => Effect.succeed({ projectId, title: "Task" }),
        projectTitle: () => Effect.succeed("Product"),
      },
      {
        card: () => Effect.die("unused"),
        record: () => Effect.die("unused"),
        recover: () => Effect.void,
        settleThread: (id, settled) =>
          Effect.sync(() => {
            calls.push([id, settled]);
          }).pipe(
            Effect.andThen(
              new TaskCardError({ code: "failed", detail: "The thread was deleted." }),
            ),
          ),
      },
    );
    for (const id of ["first", "second"]) {
      yield* store.create({ ...data, id });
      yield* store.change({ kind: "finish", input: { id } }, (c) => ({
        ...c,
        stage: "done",
        leadThreadId: threadId,
      }));
    }
    yield* rpc[M.vibebossTaskCardsSettle]({ ids: ["first"], settled: true });
    expect(calls).toEqual([]);
    yield* rpc[M.vibebossTaskCardsSettle]({ ids: ["second"], settled: true });
    expect(calls).toEqual([[threadId, true]]);
    const [back] = yield* rpc[M.vibebossTaskCardsSettle]({ ids: ["second"], settled: false });
    expect(back?.settledAt).toBeNull();
    expect(calls.at(-1)).toEqual([threadId, false]);
  }).pipe(Effect.provide(db)),
);
it.effect(
  "archives by completion month in the viewer's time, including settled cards but not rework",
  () =>
    Effect.gen(function* () {
      const { store, rpc } = yield* fixture;
      const archive = (month?: string, utcOffsetMinutes = 480) =>
        rpc[M.vibebossTaskCardsFinished]({ ...(month ? { month } : {}), utcOffsetMinutes });
      expect(yield* archive()).toEqual({ month: null, months: [], cards: [] });
      for (const [id, finishedAt] of [
        ["first", "2026-12-31T15:59:59.999Z"],
        ["second", "2026-12-31T16:00:00.000Z"],
        ["deleted", "2026-12-31T17:00:00.000Z"],
        ["dropped", "2026-12-31T17:00:00.000Z"],
        ["missing", null],
      ] as const) {
        yield* store.create({ ...data, id });
        yield* store.change({ kind: "finish", input: { id } }, (c) => ({
          ...c,
          stage: id === "dropped" ? "dropped" : "done",
          finishedAt,
          removed: id === "deleted",
        }));
      }
      yield* store.settle(["first"], true);
      expect(yield* archive()).toMatchObject({
        month: "2027-01",
        months: [
          { month: "2027-01", count: 1 },
          { month: "2026-12", count: 1 },
        ],
        cards: [{ id: "second" }],
      });
      expect((yield* archive(undefined, 0)).cards.map((c) => c.id)).toEqual(["second", "first"]);
      expect((yield* archive("2026-12")).cards[0]?.settledAt).toBeTruthy();
      expect(yield* archive("2027-02")).toMatchObject({ month: "2027-02", cards: [] });
      yield* store.change({ kind: "rework", input: { id: "first" } }, (c, at) =>
        Model.rework(c, at),
      );
      expect((yield* archive()).months).toEqual([{ month: "2027-01", count: 1 }]);
      yield* store.change({ kind: "finish", input: { id: "first" } }, (c) => ({
        ...c,
        stage: "done",
        finishedAt: "2027-02-01T04:00:00.000Z",
      }));
      expect(yield* archive()).toMatchObject({ month: "2027-02", cards: [{ id: "first" }] });
      expect((yield* store.recent).cards.map((c) => c.id)).toEqual(["first", "second"]);
    }).pipe(Effect.provide(db)),
);

it.effect("lists earlier conversations on a non-host, paging ties without gaps", () =>
  Effect.gen(function* () {
    const { store } = yield* fixture;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY,title TEXT,deleted_at TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY,project_id TEXT,title TEXT,created_at TEXT,deleted_at TEXT,archived_at TEXT,payload_json TEXT)`;
    yield* sql`INSERT INTO projection_projects VALUES('p','Product',NULL),('gone','Removed','x'),(${superAgentProjectId},'Agent',NULL)`;
    const before = "2027-01-01T00:00:00.000Z";
    const created = "2026-12-31T23:59:59.999Z";
    const ids = Array.from({ length: 22 }, (_, i) => "thread-" + (i + 10));
    for (const id of ids)
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES(${id},'p',${id},${created},NULL,NULL,'{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES
      ('sub','p','',${created},NULL,NULL,'{"lineage":{"relationshipToParent":"subagent"}}'),
      ('side','p','',${created},NULL,NULL,'{"lineage":{"sideChat":true}}'),
      ('arch','p','',${created},NULL,'x','{}'),
      ('del','p','',${created},'x',NULL,'{}'),
      ('orphan','gone','',${created},NULL,NULL,'{}'),
      (${superAgentThreadId},${superAgentProjectId},'',${created},NULL,NULL,'{}'),
      ('late','p','',${before},NULL,NULL,'{}')`;
    const earlier = (yield* Agent.make(store)).handlers[A.vibebossSuperAgentEarlierThreads];
    expect((yield* earlier({ before })).projects).toEqual([
      { projectId, title: "Product", count: 22 },
    ]);
    const one = yield* earlier({ before, projectId });
    expect(one.threads).toHaveLength(20);
    const two = yield* earlier({ before, projectId, cursor: one.nextCursor! });
    expect(two.nextCursor).toBeNull();
    expect([...one.threads, ...two.threads].map((t) => t.threadId)).toEqual(ids.reverse());
  }).pipe(Effect.provide(db)),
);

const request = (revision: number) => ({
  id: data.id,
  expectedRevision: revision,
  clientRequestId: "request-" + revision,
});
const isCard = Schema.is(TaskCard);
const isAgent = Schema.is(SuperAgentState);
const isCardError = Schema.is(TaskCardError);

it.effect(
  "lets a lead decline and then opt in once, pins a gate, follows, marks read and restores a paused card",
  () =>
    Effect.gen(function* () {
      const { store, rpc } = yield* fixture;
      yield* rpc[M.vibebossTaskCardsSaveSettings]({
        kind: "gate",
        gate: "merge",
        projectId,
        size: "small",
        ask: true,
      });
      expect((yield* rpc[M.vibebossTaskCardsSettings]()).projects).toHaveLength(1);
      const choice = rpc[M.vibebossTaskCardsThreadChoice];
      expect((yield* choice({ threadId, create: false })).choice).toBe("declined");
      expect((yield* store.choose(threadId, "asking")).choice).toBe("declined");
      const opted = yield* choice({ threadId, create: true });
      expect(yield* choice({ threadId, create: true })).toEqual(opted);
      const id = opted.cardIds[0]!;
      const card = yield* rpc[M.vibebossTaskCardsGet]({ id });
      expect(isCard(card)).toBe(true);
      expect(card).toMatchObject({
        title: "Task",
        provisional: true,
        asksAt: expect.arrayContaining(["merge"]),
      });
      const pinned = yield* rpc[M.vibebossTaskCardsSetAsk]({
        ...request(1),
        id,
        target: { gate: "check" },
        ask: false,
      });
      expect(pinned.asksAt).not.toContain("check");
      const followed = yield* rpc[M.vibebossTaskCardsFollow]({ ...request(2), id, followed: true });
      expect(followed.followed).toBe(true);
      const waiting = yield* rpc[M.vibebossTaskCardsMove]({ ...request(3), id, to: "later" });
      expect(waiting.waiting).toMatchObject({ reason: "paused", autoStart: false });
      expect((yield* rpc[M.vibebossTaskCardsUndo]({ ...request(4), id })).status).toBe("running");
      yield* store.change({ kind: "notify", input: { id } }, (c) => ({ ...c, unread: true }));
      const read = yield* rpc[M.vibebossTaskCardsMarkRead]({ id });
      expect(read.unread).toBe(false);
      expect(yield* rpc[M.vibebossTaskCardsMarkRead]({ id })).toEqual(read);
      const later = yield* rpc[M.vibebossTaskCardsMove]({
        ...request(read.revision),
        id,
        to: "later",
      });
      expect(
        (yield* rpc[M.vibebossTaskCardsMove]({ ...request(later.revision), id, to: "resume" }))
          .status,
      ).toBe("running");
    }).pipe(Effect.provide(db)),
);

it.effect(
  "preserves an idea through edit, removal, restoration and a round trip through waiting",
  () =>
    Effect.gen(function* () {
      const { store, rpc } = yield* fixture;
      const created = yield* store.create({ ...data, stage: "idea" });
      expect(created.idea).toMatchObject({
        priorityPinned: false,
        findings: [],
        mentionedAt: created.createdAt,
      });
      const edited = yield* rpc[M.vibebossTaskCardsSaveIdea]({
        ...request(1),
        priority: "high",
        title: "Next",
        size: "large",
      });
      expect(edited.idea).toMatchObject({ priority: "high", priorityPinned: true });
      const removed = yield* rpc[M.vibebossTaskCardsRemoveIdea](request(2));
      expect(removed.revision).toBe(3);
      expect(
        (yield* Effect.flip(
          rpc[M.vibebossTaskCardsRestoreIdea]({ ...request(1), clientRequestId: "stale" }),
        )).code,
      ).toBe("conflict");
      expect((yield* Effect.flip(store.get(data.id))).code).toBe("not_found");
      const restored = yield* rpc[M.vibebossTaskCardsRestoreIdea](request(removed.revision));
      expect(restored).toMatchObject({ title: "Next", revision: 4, idea: edited.idea });
      const waiting = yield* rpc[M.vibebossTaskCardsMove]({ ...request(4), to: "later" });
      expect(waiting.waiting).toMatchObject({ autoStart: true, reason: "user" });
      expect(
        (yield* Effect.flip(
          rpc[M.vibebossTaskCardsMove]({ ...request(5), clientRequestId: "start", to: "start" }),
        )).code,
      ).toBe("unavailable");
      expect((yield* store.get(data.id)).stage).toBe("waiting");
      expect((yield* rpc[M.vibebossTaskCardsMove]({ ...request(5), to: "recall" })).status).toBe(
        "idea",
      );
    }).pipe(Effect.provide(db)),
);

it.effect(
  "pushes the snapshot and one coalesced update, then lists and restores a bulk settlement",
  () =>
    Effect.gen(function* () {
      const { store, rpc } = yield* fixture;
      yield* store.create(data);
      const ready = yield* Deferred.make<void>();
      const stream = yield* rpc[M.vibebossTaskCardsSubscribe]().pipe(
        Stream.tap(() => Deferred.succeed(ready, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(ready);
      yield* store.change({ kind: "plan", input: { id: data.id } }, (c) => ({
        ...c,
        description: "Changed",
      }));
      expect((yield* store.get(data.id)).planVersion).toBe(2);
      yield* store.change({ kind: "finish", input: { id: data.id } }, (c) => ({
        ...c,
        stage: "done",
        finishedAt: "2027-01-01T00:00:00.000Z",
        unread: true,
      }));
      yield* TestClock.adjust("100 millis");
      expect(yield* Fiber.join(stream)).toMatchObject([
        { kind: "snapshot", cards: [{ revision: 1 }] },
        { kind: "changed", cards: [{ revision: 3, status: "done" }] },
      ]);
      yield* store.create({ ...data, id: "other" });
      yield* store.change({ kind: "finish", input: { id: "other" } }, (c) => ({
        ...c,
        stage: "done",
        finishedAt: "2027-01-01T00:00:00.000Z",
      }));
      const ids = ["other", data.id];
      yield* rpc[M.vibebossTaskCardsSettle]({ ids, settled: true });
      const page = yield* rpc[M.vibebossTaskCardsFinished]({ utcOffsetMinutes: 0 });
      expect(page.cards.map((c) => c.id)).toEqual(ids);
      const restored = yield* rpc[M.vibebossTaskCardsSettle]({ ids, settled: false });
      expect(restored[1]).toMatchObject({ unread: true, settledAt: null });
    }).pipe(Effect.provide(db)),
);

it.effect(
  "rejects missing executors without claiming success or silently scheduling work on upgrade",
  () =>
    Effect.gen(function* () {
      const { store, rpc } = yield* fixture;
      yield* store.create(data);
      const dispatch = rpc[M.vibebossTaskCardsDispatch];
      const error = yield* Effect.flip(dispatch(request(1)));
      expect(isCardError(error)).toBe(true);
      expect(error.code).toBe("unavailable");
      expect((yield* Effect.flip(dispatch(request(1)))).code).toBe("unavailable");
      expect((yield* store.get(data.id)).stage).toBe("draft");
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql`SELECT kind,state FROM vibeboss_task_card_log WHERE request_id IS NOT NULL`,
      ).toEqual([{ kind: "dispatch", state: "failed" }]);
      expect(yield* store.recover()).toEqual({ operations: [], deliveries: [] });
      yield* store.change({ kind: "ask", input: { id: data.id } }, (c) => ({
        ...c,
        stage: "active",
        ask: { id: "merge", gate: "merge", question: null, askedAt: c.updatedAt, options: [] },
      }));
      expect(
        (yield* Effect.flip(
          rpc[M.vibebossTaskCardsAnswer]({ ...request(2), askId: "merge", optionId: "merge" }),
        )).code,
      ).toBe("forbidden");
    }).pipe(Effect.provide(db)),
);

it.effect("persists configuration and pushes levels once per finished card even after rework", () =>
  Effect.gen(function* () {
    const { store } = yield* fixture;
    const agent = yield* Agent.make(store);
    const saved = yield* agent.handlers[A.vibebossSuperAgentConfigure]({ robot: "nightcap" });
    expect(isAgent(saved)).toBe(true);
    expect(saved).toMatchObject({
      revision: 1,
      robotChosen: true,
      robot: "nightcap",
      autoStart: DEFAULT_SUPER_AGENT_AUTO_START,
      finishedCards: 0,
    });
    expect(yield* (yield* Agent.make(store)).state).toEqual(saved);
    const ready = yield* Deferred.make<void>();
    const updates = yield* agent.handlers[A.vibebossSuperAgentSubscribe]().pipe(
      Stream.tap(() => Deferred.succeed(ready, undefined)),
      Stream.take(2),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* Deferred.await(ready);
    yield* store.create(data);
    yield* store.change({ kind: "finish", input: { id: data.id } }, (c) => ({
      ...c,
      stage: "done",
    }));
    expect((yield* Fiber.join(updates))[1]).toMatchObject({
      level: { level: 2, points: 0 },
      finishedCards: 1,
    });
    yield* store.change({ kind: "rework", input: { id: data.id } }, (c) => ({
      ...c,
      stage: "active",
    }));
    yield* store.change({ kind: "finish", input: { id: data.id } }, (c) => ({
      ...c,
      stage: "done",
    }));
    yield* store.create({ ...data, id: "other", size: "small" });
    yield* store.change({ kind: "finish", input: { id: "other" } }, (c) => ({
      ...c,
      stage: "done",
    }));
    expect(yield* agent.state).toMatchObject({ finishedCards: 2, level: { level: 2, points: 10 } });
    expect((yield* Effect.flip(agent.handlers[A.vibebossSuperAgentOpen]())).code).toBe(
      "unavailable",
    );
  }).pipe(Effect.provide(db)),
);
it.effect("replays an answered question after it disappeared without sending twice", () =>
  Effect.gen(function* () {
    const { store } = yield* fixture;
    yield* store.create(data);
    yield* store.change({ kind: "ask", input: { id: data.id } }, (c) => ({
      ...c,
      stage: "active",
      ask: {
        id: "question",
        gate: "question",
        question: "Which?",
        options: [],
        askedAt: c.updatedAt,
      },
    }));
    const rpc = Cards.connection(
      store,
      {
        canMerge: true,
        lead: () => Effect.succeed({ projectId, title: "Task" }),
        projectTitle: () => Effect.succeed("Product"),
      },
      {
        card: () =>
          store
            .change({ kind: "sent", input: { id: data.id } }, (c) => ({ ...c, ask: null }))
            .pipe(Effect.map(Model.toCard)),
        record: () => Effect.die("not a record"),
        recover: () => Effect.void,
      },
    );
    const answer = () =>
      rpc[M.vibebossTaskCardsAnswer]({ ...request(2), askId: "question", text: "A" });
    const sent = yield* answer();
    expect(yield* answer()).toEqual(sent);
    expect((yield* store.get(data.id)).revision).toBe(4);
  }).pipe(Effect.provide(db)),
);

const access = {
  canMerge: true,
  lead: () => Effect.succeed({ projectId, title: "Task" }),
  projectTitle: () => Effect.succeed("Product"),
};
it.effect("only one of two distinct simultaneous dispatch requests runs", () =>
  Effect.gen(function* () {
    const { store } = yield* fixture;
    const c = yield* store.create(data);
    let runs = 0;
    const rpc = Cards.connection(store, access, {
      card: () =>
        Effect.sync(() => {
          runs++;
          return Model.toCard(c);
        }),
      record: () => Effect.die("unexpected"),
      recover: () => Effect.void,
    });
    const outcomes = yield* Effect.forEach(
      ["a", "b"],
      (clientRequestId) =>
        rpc[M.vibebossTaskCardsDispatch]({ ...request(1), clientRequestId }).pipe(
          Effect.match({ onSuccess: () => "sent", onFailure: (e) => e.code }),
        ),
      { concurrency: 2 },
    );
    expect(outcomes.sort()).toEqual(["conflict", "sent"]);
    expect(runs).toBe(1);
  }).pipe(Effect.provide(db)),
);
it.effect("retains a definite error on replay without adding work to recovery", () =>
  Effect.gen(function* () {
    const { store } = yield* fixture;
    yield* store.create(data);
    const rpc = Cards.connection(store, access, {
      card: () => Effect.fail(new TaskCardError({ code: "not_found", detail: "project gone" })),
      record: () => Effect.die("unexpected"),
      recover: () => Effect.void,
    });
    for (let i = 0; i < 2; i++)
      expect(yield* Effect.flip(rpc[M.vibebossTaskCardsDispatch](request(1)))).toMatchObject({
        code: "not_found",
        detail: "project gone",
      });
    expect((yield* store.recover()).operations).toEqual([]);
  }).pipe(Effect.provide(db)),
);
it.effect(
  "protects the merge gate and a ship step from clients without source control permission",
  () =>
    Effect.gen(function* () {
      const { store, rpc } = yield* fixture;
      yield* store.create(data);
      yield* store.change({ kind: "steps", input: { id: data.id } }, (c) => ({
        ...c,
        steps: [{ id: "s1", title: "Ship", gate: "ship", state: "todo", ask: true }],
      }));
      for (const target of [{ gate: "merge" as const }, { stepId: "s1" }]) {
        expect(
          (yield* Effect.flip(
            rpc[M.vibebossTaskCardsSetAsk]({ ...request(2), target, ask: false }),
          )).code,
        ).toBe("forbidden");
      }
    }).pipe(Effect.provide(db)),
);
it.effect("reads task statistics through a connected client", () =>
  Effect.gen(function* () {
    const { store } = yield* Cards.make();
    const rpc = Cards.connection(store, {
      canMerge: false,
      lead: () => Effect.succeed({ projectId, title: "Task" }),
      projectTitle: () => Effect.succeed("Product"),
    });
    expect((yield* rpc[M.vibebossTaskCardsStats]({ days: 7, utcOffsetMinutes: 480 })).days).toBe(7);
  }).pipe(Effect.provide(layerMemory)),
);
