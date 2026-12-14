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
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as PlatformError from "effect/PlatformError";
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

it.effect("automatically submits the member folder with its image and second page", () =>
  Effect.gen(function* () {
    const { db, fs, path, child, panel, reserve } = yield* design;
    const task = yield* reserve("design");
    const out = path.join(child, ".vibeboss/demo-out/design");
    yield* fs.makeDirectory(path.join(out, "assets"), { recursive: true });
    yield* fs.writeFileString(out + ".html", "old single file");
    yield* fs.writeFileString(path.join(out, "index.html"), "<title>New</title>");
    yield* fs.writeFileString(path.join(out, "other.html"), "second");
    yield* fs.writeFile(path.join(out, "assets/a.png"), new Uint8Array([0, 255, 128]));
    yield* fs.writeFileString(path.join(out, "STATUS.json"), "untrusted");
    yield* settle(db, task, "completed", child);
    const slot = path.join(panel.folder, "1");
    expect((yield* fs.readDirectory(slot)).sort()).toEqual([
      "assets",
      "index.html",
      "other.html",
      "status.json",
    ]);
    expect(yield* fs.readFileString(path.join(slot, "other.html"))).toBe("second");
    expect(Array.from(yield* fs.readFile(path.join(slot, "assets/a.png")))).toEqual([0, 255, 128]);
    expect(yield* Slots.readStatus(panel, 1)).toMatchObject({
      title: "New",
      taskId: task.task_id,
      progress: 100,
    });
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "allocates simultaneous tasks once; handles full, cancelled, manually submitted, stale and restarted tasks",
  () =>
    Effect.gen(function* () {
      const { db, fs, path, child, panel, reserve: allocate } = yield* design;
      const reserve = (i: number) => allocate("task" + i);
      const [first, second, third] = yield* Effect.all(
        [reserve(1), reserve(2), reserve(3)] as const,
        { concurrency: 3 },
      );
      expect(new Set([first.slot, second.slot, third.slot]).size).toBe(3);
      expect(yield* reserve(1)).toEqual(first);
      expect((yield* reserve(4)).slot).toBe(0);
      for (const task of [first, second, third]) {
        yield* fs.makeDirectory(path.dirname(path.join(child, Slots.outputFile(task.task_id))), {
          recursive: true,
        });
      }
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
      const cancelled = yield* Slots.binding(db, second.child_id);
      expect((yield* Effect.flip(Slots.owns(panel, cancelled!, second.slot, "submit"))).code).toBe(
        "invalid_request",
      );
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
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it("hands back the actual percent-encoded task ID in a local member's filename", () => {
  const id = "node:delegated-task:command%3Amcp%3Aexample%3Adelegate-task%3Afirst";
  expect(Slots.outputFile(id)).toBe(".vibeboss/demo-out/" + id + "/index.html");
  expect(Slots.outputFile(id, "\\")).toBe(
    ".vibeboss/demo-out/" + id.replaceAll("%", "%25").replaceAll(":", "%3A") + "/index.html",
  );
  expect(Slots.outputFile("../outside")).toMatch(
    /^\.vibeboss\/demo-out\/[0-9a-f]{64}\/index\.html$/,
  );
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
    expect(demo.instructions).toContain("slot 1");
    expect(demo.instructions).toContain(Slots.outputFile(bound!.task_id, (yield* Path.Path).sep));
    expect(demo.instructions).toContain("demo_submit({slot: 1})");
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

it.effect("uses legacy HTML only when the new output directory is absent", () =>
  Effect.gen(function* () {
    const { panel, fs, path, child, reserve } = yield* design;
    const task = yield* reserve("legacy");
    const source = { cwd: child, file: Slots.outputFile(task.task_id) };
    const dir = path.dirname(path.join(child, source.file));
    yield* fs.makeDirectory(path.dirname(dir), { recursive: true });
    yield* fs.writeFileString(dir + ".html", "<title>Before upgrade</title>");
    const submitted = yield* Slots.submit(panel, task.slot, source);
    expect(yield* fs.readFileString(submitted.page)).toContain("Before upgrade");
    const original = yield* Slots.readStatus(panel, task.slot);
    yield* fs.makeDirectory(dir);
    yield* fs.writeFileString(dir + ".html", "<title>Stale fallback</title>");
    yield* Effect.flip(Slots.submit(panel, task.slot, source));
    expect(yield* Slots.readStatus(panel, task.slot)).toEqual(original);
    expect(yield* fs.readFileString(submitted.page)).toContain("Before upgrade");
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

const submittedDraft = Effect.gen(function* () {
  const { panel, child, path, fs, reserve } = yield* design;
  const task = yield* reserve("draft");
  const source = { cwd: child, file: Slots.outputFile(task.task_id) };
  const entry = path.join(child, source.file);
  const dir = path.dirname(entry);
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.writeFileString(entry, "<title>Original</title>");
  yield* fs.writeFileString(path.join(dir, "a.css"), "original");
  const { page } = yield* Slots.submit(panel, task.slot, source);
  const status = yield* Slots.readStatus(panel, task.slot);
  yield* fs.writeFileString(entry, "<title>Replacement</title>");
  yield* fs.writeFileString(path.join(dir, "a.css"), "replacement");
  const checkUnchanged = Effect.gen(function* () {
    expect(yield* Slots.readStatus(panel, task.slot)).toEqual(status);
    expect(yield* fs.readFileString(page)).toBe("<title>Original</title>");
    expect(yield* fs.readFileString(path.join(path.dirname(page), "a.css"))).toBe("original");
    expect(yield* fs.readDirectory(panel.folder)).toEqual(["1"]);
  });
  return { panel, source, path, fs, dir, checkUnchanged };
});

const denied = (method: string) =>
  Effect.fail(
    PlatformError.systemError({
      _tag: "PermissionDenied",
      module: "FileSystem",
      method,
    }),
  );

it.effect("keeps the previous files and revision on partial copy or failed installation", () =>
  Effect.gen(function* () {
    const { panel, source, fs, checkUnchanged } = yield* submittedDraft;
    let copied = 0;
    const partial = FileSystem.make({
      ...fs,
      copyFile: (from, to) => (++copied === 2 ? denied("copyFile") : fs.copyFile(from, to)),
    });
    const error = yield* Effect.flip(Slots.submit({ ...panel, fs: partial }, 1, source));
    expect(error.message).toContain("demo files");
    expect(copied).toBe(2);
    yield* checkUnchanged;
    const broken = FileSystem.make({
      ...fs,
      rename: (from, to) => (from.includes(".submit-") ? denied("rename") : fs.rename(from, to)),
    });
    yield* Effect.flip(Slots.submit({ ...panel, fs: broken }, 1, source));
    yield* checkUnchanged;
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("keeps a claimed draft and its status when automatic submission cannot copy it", () =>
  Effect.gen(function* () {
    const { db, fs, path, child, panel, reserve } = yield* design;
    const draft = yield* Slots.open(panel, { agent: "codex", waiting: true });
    yield* fs.writeFileString(draft!.page, "parent's draft");
    const task = yield* reserve("automatic");
    const original = yield* Slots.readStatus(panel, task.slot);
    const entry = path.join(child, Slots.outputFile(task.task_id));
    yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
    yield* fs.writeFileString(entry, "member's page");
    yield* settle(db, task, "completed", child).pipe(
      Effect.provideService(
        FileSystem.FileSystem,
        FileSystem.make({ ...fs, copyFile: () => denied("copyFile") }),
      ),
    );
    expect(yield* Slots.readStatus(panel, task.slot)).toEqual(original);
    expect(yield* fs.readFileString(draft!.page)).toBe("parent's draft");
    expect((yield* Slots.binding(db, task.child_id))?.state).toBe("failed");
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("rejects oversized HTML and folders without changing the last submission", () =>
  Effect.gen(function* () {
    const { panel, source, path, fs, dir, checkUnchanged } = yield* submittedDraft;
    const extra = path.join(dir, "other.html");
    yield* fs.writeFileString(extra, "x");
    yield* fs.truncate(extra, 10_000_001);
    expect((yield* Effect.flip(Slots.submit(panel, 1, source))).message).toContain("10 MB");
    yield* checkUnchanged;
    const binary = path.join(dir, "z.png");
    yield* fs.rename(extra, binary);
    yield* fs.truncate(binary, 100_000_000);
    expect((yield* Effect.flip(Slots.submit(panel, 1, source))).message).toContain("100 MB");
    yield* checkUnchanged;
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect.skipIf(!symlinksSupported)(
  "rejects nested links and out-of-project output without changing the slot",
  () =>
    Effect.gen(function* () {
      const { panel, source, path, fs, dir, checkUnchanged } = yield* submittedDraft;
      const outside = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(dir, "assets"));
      yield* fs.symlink(outside, path.join(dir, "assets", "escape"));
      expect((yield* Effect.flip(Slots.submit(panel, 1, source))).message).toContain(
        "symbolic links",
      );
      yield* checkUnchanged;
      const other = yield* fs.makeTempDirectoryScoped();
      yield* fs.symlink(outside, path.join(other, ".vibeboss"));
      yield* Effect.flip(Slots.submit(panel, 1, { ...source, cwd: other }));
      expect(yield* fs.readDirectory(outside)).toEqual([]);
      yield* checkUnchanged;
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect.skipIf(!symlinksSupported)(
  "allows a member checkout linked to the panel project's .vibeboss folder",
  () =>
    Effect.gen(function* () {
      const { panel, child, path, fs, root, db, reserve } = yield* design;
      const task = yield* reserve("linked");
      yield* fs.symlink(path.join(root, ".vibeboss"), path.join(child, ".vibeboss"));
      const entry = path.join(child, Slots.outputFile(task.task_id));
      yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
      yield* fs.writeFileString(entry, "<title>Linked workspace</title>");
      yield* settle(db, task, "completed", child);
      expect(yield* Slots.readStatus(panel, task.slot)).toMatchObject({
        progress: 100,
        title: "Linked workspace",
      });
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("rotates only the last round, preserves ignore rules and rolls back failed moves", () =>
  Effect.gen(function* () {
    const { panel, root, fs, path } = yield* design;
    const history = path.join(root, ".vibeboss/demo-history/parent");
    const ignore = path.join(root, ".vibeboss/demo-out/.gitignore");
    for (const slot of [1, 2, 3]) {
      const opened = yield* Slots.open(panel, { newRound: slot === 1 });
      yield* fs.writeFileString(opened!.page, "first " + slot);
    }
    expect(yield* fs.readFileString(ignore)).toBe("*\n");
    expect(yield* fs.readFileString(path.join(history, "../.gitignore"))).toBe("*\n");
    yield* fs.writeFileString(ignore, "custom\n");
    const next = yield* Slots.open(panel, { newRound: true });
    yield* fs.writeFileString(next!.page, "second");
    for (const slot of [1, 2, 3])
      expect(yield* fs.readFileString(path.join(history, String(slot), "index.html"))).toBe(
        "first " + slot,
      );
    for (const blocked of [history, panel.folder]) {
      const failing = FileSystem.make({
        ...fs,
        rename: (from, to) =>
          to === blocked && (from === panel.folder || from.includes(".round-"))
            ? denied("rename")
            : fs.rename(from, to),
      });
      yield* Effect.flip(Slots.open({ ...panel, fs: failing }, { newRound: true }));
      expect(yield* fs.readFileString(next!.page)).toBe("second");
      expect(yield* fs.readFileString(path.join(history, "1/index.html"))).toBe("first 1");
    }
    yield* Slots.open(panel, { newRound: true });
    expect(yield* fs.readDirectory(history)).toEqual(["1"]);
    expect(yield* fs.readFileString(path.join(history, "1/index.html"))).toBe("second");
    expect(yield* fs.readFileString(ignore)).toBe("custom\n");
    yield* fs.remove(panel.folder, { recursive: true });
    yield* Slots.open(panel, { newRound: true });
    expect(yield* fs.readFileString(path.join(history, "1/index.html"))).toBe("second");
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);
