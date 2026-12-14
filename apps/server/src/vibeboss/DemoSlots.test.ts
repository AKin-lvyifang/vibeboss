import { expect, it } from "@effect/vitest";
import {
  CommandId,
  demoStatusPath,
  NodeId,
  ThreadId,
  type ProjectReadFileInput,
  type VibeBossDemoSnapshot,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import { ensureVibeBossSchema } from "./VibeBossSchema.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as DemoStatus from "./VibeBossDemoStatus.ts";
import * as DemoDelegation from "./DemoDelegation.ts";
import * as Slots from "./DemoSlots.ts";
import { settle } from "./DemoWorker.ts";

const demoTest = Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" }));
const design = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const db = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const child = yield* fs.makeTempDirectoryScoped();
  const parent = ThreadId.make("parent");
  const panel = Slots.panelAt(root, parent, "codex", fs, path);
  const reserve = (id: string) =>
    Slots.reserve(db, panel, NodeId.make(id), ThreadId.make("child-" + id), parent);
  return { db, fs, path, root, child, panel, parent, reserve };
});

it.effect(
  "allocates simultaneous tasks once; handles full, cancelled, manually submitted, stale and restarted tasks",
  () =>
    Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      const db = yield* SqlClient.SqlClient,
        fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped(),
        child = yield* fs.makeTempDirectoryScoped(),
        parent = ThreadId.make("parent");
      const panel = Slots.panelAt(root, parent, "codex", fs, path);
      const reserve = (i: number) =>
        Slots.reserve(db, panel, NodeId.make("task" + i), ThreadId.make("child" + i), parent);
      const [first, second, third] = yield* Effect.all(
        [reserve(1), reserve(2), reserve(3)] as const,
        { concurrency: 3 },
      );
      expect(new Set([first.slot, second.slot, third.slot]).size).toBe(3);
      expect(yield* reserve(1)).toEqual(first);
      expect((yield* reserve(4)).slot).toBe(0);
      yield* fs.makeDirectory(path.join(child, ".vibeboss/demo-out"), { recursive: true });
      const source = { cwd: child, file: Slots.outputFile(first.task_id) };
      yield* fs.writeFileString(path.join(child, source.file), "  ");
      expect((yield* Effect.result(Slots.submit(panel, first.slot, source)))._tag).toBe("Failure");
      yield* fs.writeFileString(path.join(child, source.file), "<title>First</title><p>First</p>");
      yield* settle(db, first, "waiting", child);
      expect((yield* Slots.readStatus(panel, first.slot))?.progress).toBe(0);
      yield* settle(db, first, "completed", child);
      expect(
        yield* fs.readFileString(path.join(panel.folder, String(first.slot), "index.html")),
      ).toContain("First");
      yield* fs.writeFileString(path.join(child, Slots.outputFile(second.task_id)), "partial");
      yield* settle(db, second, "cancelled", child);
      expect((yield* Slots.readStatus(panel, second.slot))?.failed).toBe(true);
      yield* fs.writeFileString(
        path.join(child, Slots.outputFile(third.task_id)),
        "<title>Manual</title>",
      );
      yield* Slots.submit(panel, third.slot, { cwd: child, file: Slots.outputFile(third.task_id) });
      yield* settle(db, third, "completed", child);
      expect((yield* Slots.readStatus(panel, third.slot))?.title).toBe("Manual");
      const fresh = yield* Slots.open(panel, { newRound: true });
      yield* settle(db, first, "completed", child);
      expect((yield* Slots.readStatus(panel, fresh!.slot))?.progress).toBe(0);
      expect((yield* Effect.result(Slots.owns(panel, first, first.slot)))._tag).toBe("Failure");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" })),
      ),
    ),
);

it("hands back the actual percent-encoded task ID in a local member's filename", () => {
  const id = "node:delegated-task:command%3Amcp%3Aexample%3Adelegate-task%3Afirst";
  expect(Slots.outputFile(id)).toBe(".vibeboss/demo-out/" + id + ".html");
  expect(Slots.outputFile(id, "\\")).toBe(
    ".vibeboss/demo-out/" + id.replaceAll("%", "%25").replaceAll(":", "%3A") + ".html",
  );
  expect(Slots.outputFile("../outside")).toMatch(/^\.vibeboss\/demo-out\/[0-9a-f]{64}\.html$/);
});

it.effect("releases a failed design reservation only when dispatch did not commit", () =>
  Effect.gen(function* () {
    yield* ensureVibeBossSchema();
    const db = yield* SqlClient.SqlClient;
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const prepare = yield* DemoDelegation.make;
    const demo = yield* prepare({
      root,
      parentId: ThreadId.make("parent"),
      commandId: CommandId.make("cmd"),
      providers: [],
      instanceId: "codex",
    });
    const rows = db<{ task_id: string }>`SELECT task_id FROM vibeboss_demo_reservations`;
    const [bound] = yield* rows;
    expect(demo.instructions).toContain(Slots.outputFile(bound!.task_id, (yield* Path.Path).sep));
    expect(demo.receipt({ taskId: bound!.task_id })).toEqual({
      taskId: bound!.task_id,
      demo: "reserved",
    });
    yield* demo.onFailure(Effect.succeed(true));
    expect(yield* rows).toHaveLength(1);
    yield* demo.onFailure(Effect.succeed(false));
    expect(yield* rows).toHaveLength(0);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" })),
    ),
  ),
);

it.effect("pushes changed slots, picks up direct edits, and releases the closed subscription", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const otherCwd = yield* fs.makeTempDirectoryScoped();
    const threadId = ThreadId.make("thread:status");
    const panel = Slots.panelAt(cwd, threadId, "codex", fs, path);
    const otherPanel = Slots.panelAt(otherCwd, threadId, "claude", fs, path);
    let inaccessible: string | undefined;
    const reads: ProjectReadFileInput[] = [];
    const workspace = WorkspaceFileSystem.WorkspaceFileSystem.of({
      getMetadata: () => Effect.die("Unexpected metadata lookup"),
      writeFile: () => Effect.die("Expected a read-only subscription"),
      readFile: (input) =>
        input.relativePath === inaccessible
          ? Effect.fail(
              new WorkspaceFileSystem.WorkspacePathNotFileError({
                workspaceRoot: input.cwd,
                relativePath: input.relativePath,
                resolvedPath: path.join(input.cwd, input.relativePath),
              }),
            )
          : Effect.gen(function* () {
              reads.push(input);
              const file = path.join(input.cwd, input.relativePath);
              const exists = yield* fs.exists(file);
              const contents = exists ? yield* fs.readFileString(file) : "";
              return {
                relativePath: input.relativePath,
                contents,
                byteLength: contents.length,
                truncated: false,
                exists,
              };
            }).pipe(Effect.orDie),
    });
    const snapshots = yield* Queue.unbounded<VibeBossDemoSnapshot>();
    const forward = DemoStatus.subscribe({ cwd, threadId }).pipe(
      Stream.runForEach((value) => Queue.offer(snapshots, value)),
      Effect.provideService(WorkspaceFileSystem.WorkspaceFileSystem, workspace),
    );
    const watcher = yield* Effect.forkScoped(forward);
    expect((yield* Queue.take(snapshots)).slots).toEqual([]);
    expect(reads).toHaveLength(3);
    expect(reads.every((read) => read.cwd === cwd && read.allowMissing === true)).toBe(true);

    yield* Slots.open(otherPanel, { waiting: true });
    yield* TestClock.adjust("11 seconds");
    expect(reads).toHaveLength(3);

    const opened = yield* Slots.locked(panel.folder, Slots.open(panel, { waiting: true }));
    expect(opened?.slot).toBe(1);
    const waiting = (yield* Queue.take(snapshots)).slots[0]!;
    expect(waiting.status).toMatchObject({ agent: "codex", waiting: true, progress: 0 });
    expect(reads).toHaveLength(6);

    yield* fs.writeFileString(
      path.join(cwd, demoStatusPath(threadId, 1)),
      '{"agent":"codex","progress":0,"failed":true}',
    );
    yield* TestClock.adjust("4 seconds");
    expect((yield* Queue.take(snapshots)).slots[0]?.status.failed).toBe(true);

    inaccessible = demoStatusPath(threadId, 1);
    const second = path.join(cwd, demoStatusPath(threadId, 2));
    yield* fs.makeDirectory(path.dirname(second), { recursive: true });
    yield* fs.writeFileString(second, '{"agent":"claude","progress":41}');
    yield* TestClock.adjust("15 seconds");
    const partial = (yield* Queue.take(snapshots)).slots;
    expect(partial[0]?.status.failed).toBe(true);
    expect(partial[1]?.status.progress).toBe(41);
    inaccessible = undefined;
    yield* fs.writeFileString(
      path.join(cwd, demoStatusPath(threadId, 1)),
      '{"agent":"codex","progress":70}',
    );
    yield* fs.remove(second);
    yield* TestClock.adjust("15 seconds");
    const recovered = (yield* Queue.take(snapshots)).slots;
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.status.progress).toBe(70);
    yield* Fiber.interrupt(watcher);
    const pausedAt = reads.length;
    yield* Slots.locked(panel.folder, Slots.open(panel, { newRound: true, waiting: true }));
    yield* TestClock.adjust("30 seconds");
    expect(reads).toHaveLength(pausedAt);

    yield* Effect.forkScoped(forward);
    const reopened = (yield* Queue.take(snapshots)).slots;
    expect(reopened).toHaveLength(1);
    expect(reopened[0]?.status).toMatchObject({ agent: "codex", waiting: true, progress: 0 });
    expect(reopened[0]?.status.version).not.toBe(waiting.status.version);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps a directory locked after an interrupted waiter", () =>
  Effect.gen(function* () {
    const folder = "locked-demo-directory";
    const entered = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const nextEntered = yield* Deferred.make<void>();
    const first = yield* Effect.forkScoped(
      Slots.locked(
        folder,
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(finish))),
      ),
    );
    yield* Deferred.await(entered);
    const cancelled = yield* Effect.forkScoped(
      Slots.locked(folder, Effect.die("An interrupted waiter must not run")),
      { startImmediately: true },
    );
    yield* Fiber.interrupt(cancelled);
    const next = yield* Effect.forkScoped(
      Slots.locked(folder, Deferred.succeed(nextEntered, undefined)),
      { startImmediately: true },
    );
    expect(yield* Deferred.isDone(nextEntered)).toBe(false);
    yield* Deferred.succeed(finish, undefined);
    yield* Fiber.join(first);
    expect(yield* Fiber.join(next)).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("claims matching preassignments in order without taking the parent's own slot", () =>
  Effect.gen(function* () {
    const { panel, reserve } = yield* design;
    yield* Slots.open(panel, {});
    yield* Slots.open(panel, { agent: " CodEx " });
    yield* Slots.open(panel, { agent: "codex" });
    const first = yield* reserve("first");
    expect(first.slot).toBe(2);
    const [retry, second, extra] = yield* Effect.all(
      [reserve("first"), reserve("second"), reserve("extra")],
      { concurrency: 3 },
    );
    expect(retry).toEqual(first);
    expect([second.slot, extra.slot].sort()).toEqual([0, 3]);
    expect((yield* Slots.readStatus(panel, 1))?.taskId).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("restores a claimed draft on database failure or uncommitted dispatch", () =>
  Effect.gen(function* () {
    const { panel, root, parent, fs, db } = yield* design;
    const draft = yield* Slots.open(panel, { agent: " Agy ", waiting: true });
    yield* fs.writeFileString(draft!.page, "parent's work");
    const prior = yield* Slots.readStatus(panel, 1);
    const prepare = yield* DemoDelegation.make;
    const request = {
      root,
      parentId: parent,
      commandId: CommandId.make("claim"),
      providers: [],
      instanceId: "antigravity",
    };
    yield* db`CREATE TRIGGER reject_reservation BEFORE INSERT ON vibeboss_demo_reservations BEGIN SELECT RAISE(FAIL, 'test'); END`;
    expect((yield* Effect.result(prepare(request)))._tag).toBe("Failure");
    expect(yield* Slots.readStatus(panel, 1)).toEqual(prior);
    yield* db`DROP TRIGGER reject_reservation`;
    const demo = yield* prepare(request);
    expect((yield* Slots.readStatus(panel, 1))?.taskId).toBeDefined();
    yield* demo.onFailure(Effect.succeed(false));
    expect(yield* Slots.readStatus(panel, 1)).toEqual(prior);
    expect(yield* fs.readFileString(draft!.page)).toBe("parent's work");
    expect(yield* db`SELECT * FROM vibeboss_demo_reservations`).toHaveLength(0);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);
