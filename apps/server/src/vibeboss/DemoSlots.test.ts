import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  demoVersionPagePath,
  demoVersionThumbnailPath,
  VibeBossDemoSnapshot,
  VibeBossDemoArrangeInput,
  sameDemoSnapshot,
} from "@t3tools/contracts/vibebossDemo";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { captureHtmlScreenshot } from "../htmlRender/headlessChrome.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as NodeZlib from "node:zlib";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import * as Feedback from "./DemoFeedback.ts";
import { PreviewBrowserInstallingError } from "../preview/PreviewBrowser.ts";
import * as Thumbnails from "./DemoThumbnails.ts";
import * as DemoDelegation from "./DemoDelegation.ts";
import { outputFile } from "./DemoFiles.ts";
import * as Library from "./DemoLibrary.ts";
import * as Slots from "./DemoSlots.ts";
import { settle } from "./DemoWorker.ts";
import * as DemoStatus from "./VibeBossDemoStatus.ts";
import { ensureVibeBossSchema } from "./VibeBossSchema.ts";

const decodeDemoSnapshot = Schema.decodeUnknownEffect(VibeBossDemoSnapshot);
const demoTest = Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" }));
const design = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const db = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const child = yield* fs.makeTempDirectoryScoped();
  const parent = ThreadId.make("parent");
  const panel = Slots.panelAt(root, parent, "codex", fs, path, db);
  const lead = { id: parent, cwd: root, child: false, reservation: null };
  const reserve = (id: string) =>
    Slots.reserve(panel, NodeId.make(id), ThreadId.make("child-" + id));
  return { db, fs, path, root, child, panel, parent, lead, reserve };
});

const denied = (method: string) =>
  Effect.fail(
    PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method }),
  );

const submit = (panel: Slots.Panel, task: Slots.Binding, cwd: string) =>
  Slots.submit(panel, { id: task.child_id, child: true, cwd, reservation: task }, {}, () =>
    Effect.die("Unexpected proxy submission"),
  );

it("hands back the actual percent-encoded task ID in a local member's filename", () => {
  const id = "node:delegated-task:command%3Amcp%3Aexample%3Adelegate-task%3Afirst";
  expect(outputFile(id)).toBe(".vibeboss/demo-out/" + id + "/index.html");
  expect(outputFile(id, "\\")).toBe(
    ".vibeboss/demo-out/" + id.replaceAll("%", "%25").replaceAll(":", "%3A") + "/index.html",
  );
  expect(outputFile("../outside")).toMatch(/^\.vibeboss\/demo-out\/[0-9a-f]{64}\/index\.html$/);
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
    expect(demo.instructions).toContain(outputFile(bound!.task_id, (yield* Path.Path).sep));
    expect(demo.instructions).toContain("demo_submit({slot: 1})");
    expect(demo.receipt({ taskId: bound!.task_id })).toMatchObject({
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

it.effect("keeps a directory locked after an interrupted waiter", () =>
  Effect.gen(function* () {
    const folder = "locked-demo-directory";
    const entered = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const nextEntered = yield* Deferred.make<void>();
    const first = yield* Effect.forkScoped(
      Library.locked(
        folder,
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(finish))),
      ),
    );
    yield* Deferred.await(entered);
    const cancelled = yield* Effect.forkScoped(
      Library.locked(folder, Effect.die("An interrupted waiter must not run")),
      { startImmediately: true },
    );
    yield* Fiber.interrupt(cancelled);
    const next = yield* Effect.forkScoped(
      Library.locked(folder, Deferred.succeed(nextEntered, undefined)),
      { startImmediately: true },
    );
    expect(yield* Deferred.isDone(nextEntered)).toBe(false);
    yield* Deferred.succeed(finish, undefined);
    yield* Fiber.join(first);
    expect(yield* Fiber.join(next)).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("allocates draft hints concurrently and clears only a failed task's progress", () =>
  Effect.gen(function* () {
    const { db, panel, lead, child, reserve } = yield* design;
    yield* Slots.open(panel, lead, {});
    yield* Slots.open(panel, lead, { agent: " CodEx " });
    yield* Slots.open(panel, lead, { agent: "codex" });
    const [first, second, third] = yield* Effect.all(
      [reserve("a"), reserve("b"), reserve("c")] as const,
      { concurrency: 3 },
    );
    expect([first.slot, second.slot, third.slot].sort()).toEqual([2, 3, 4]);
    expect(yield* reserve("a")).toEqual(first);
    const task = [first, second, third].find((b) => b.slot === 2)!;
    yield* settle(db, task, "waiting", child);
    expect((yield* Library.load(panel)).progress).toHaveLength(4);
    yield* settle(db, task, "cancelled", child);
    expect((yield* Slots.binding(db, task.child_id))?.state).toBe("failed");
    const remaining = (yield* Library.load(panel)).progress;
    expect(remaining).toHaveLength(3);
    expect(remaining.some((s) => s.draftId === task.task_id)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("places a submission in its own progress slot and keeps other drafts' progress", () =>
  Effect.gen(function* () {
    const { fs, path, child, panel, reserve } = yield* design;
    const first = yield* reserve("first");
    const second = yield* reserve("second");
    const out = path.join(child, ".vibeboss/demo-out/second");
    yield* fs.makeDirectory(out, { recursive: true });
    yield* fs.writeFileString(path.join(out, "index.html"), "<title>Second</title>");
    const result = yield* submit(panel, second, child);
    expect(result.slot).toBe(second.slot);
    const state = yield* Library.load(panel);
    expect(state.progress.map((step) => step.slot)).toEqual([first.slot]);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("restores preassigned progress on database failure or uncommitted dispatch", () =>
  Effect.gen(function* () {
    const { panel, root, parent, lead, fs, db } = yield* design;
    const draft = yield* Slots.open(panel, lead, { agent: " Agy ", waiting: true });
    yield* fs.writeFileString(draft.page, "parent's work");
    const prior = yield* Library.load(panel);
    const prepare = yield* DemoDelegation.make;
    const request = {
      root,
      parentId: parent,
      commandId: CommandId.make("claim"),
      providers: [],
      instanceId: "antigravity",
    };
    yield* db`CREATE TRIGGER reject_reservation BEFORE INSERT ON vibeboss_demo_reservations BEGIN SELECT RAISE(FAIL, 'test'); END`;
    yield* Effect.flip(prepare(request));
    expect(yield* Library.load(panel)).toEqual(prior);
    yield* db`DROP TRIGGER reject_reservation`;
    const demo = yield* prepare(request);
    expect((yield* Library.load(panel)).progress[0]?.draftId).not.toBe(draft.draftId);
    yield* demo.onFailure(Effect.succeed(false));
    expect(yield* Library.load(panel)).toEqual(prior);
    expect(yield* fs.readFileString(draft.page)).toBe("parent's work");
    expect(yield* db`SELECT * FROM vibeboss_demo_reservations`).toHaveLength(0);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "submits a complete folder after failed auto-copy and deduplicates completion after manual submission and clearing",
  () =>
    Effect.gen(function* () {
      const { db, fs, path, child, panel, reserve, parent } = yield* design;
      const task = yield* reserve("design");
      const out = path.join(child, ".vibeboss/demo-out/design");
      yield* fs.makeDirectory(path.join(out, "assets"), { recursive: true });
      yield* fs.writeFileString(out + ".html", "old single file");
      yield* fs.writeFileString(path.join(out, "index.html"), "<title>New</title>");
      yield* fs.writeFileString(path.join(out, "other.html"), "second");
      yield* fs.writeFile(path.join(out, "assets/a.png"), new Uint8Array([0, 255, 128]));
      yield* fs.writeFileString(path.join(out, "STATUS.json"), "untrusted");
      let copies = 0;
      yield* settle(db, task, "completed", child).pipe(
        Effect.provideService(
          FileSystem.FileSystem,
          FileSystem.make({
            ...fs,
            copyFile: (from, to) => (++copies === 2 ? denied("copyFile") : fs.copyFile(from, to)),
          }),
        ),
      );
      expect((yield* Slots.binding(db, task.child_id))?.state).toBe("submit_failed");
      expect((yield* Library.load(panel)).progress).toHaveLength(0);
      expect(yield* Library.versions(panel)).toEqual([]);
      const result = yield* submit(panel, task, child);
      const dir = path.dirname(result.page);
      expect((yield* fs.readDirectory(dir)).sort()).toEqual(["assets", "index.html", "other.html"]);
      expect(yield* fs.readFileString(path.join(dir, "other.html"))).toBe("second");
      expect(Array.from(yield* fs.readFile(path.join(dir, "assets/a.png")))).toEqual([0, 255, 128]);
      expect((yield* Slots.binding(db, task.child_id))?.state).toBe("submitted");
      yield* Library.arrange(panel, {
        threadId: parent,
        slots: [null, null, null],
        expectedLayoutRevision: 1,
      });
      yield* db`UPDATE vibeboss_demo_reservations SET state='reserved' WHERE task_id=${task.task_id}`;
      yield* settle(db, task, "completed", child);
      expect(yield* Library.load(panel)).toMatchObject({
        slots: [null, null, null],
        libraryRevision: 1,
      });
      expect(yield* Library.versions(panel)).toMatchObject([
        { title: "New", taskId: task.task_id },
      ]);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("uses legacy HTML only when the new output directory is absent", () =>
  Effect.gen(function* () {
    const { panel, fs, path, child, reserve } = yield* design;
    const task = yield* reserve("legacy");
    const dir = path.dirname(path.join(child, outputFile(task.task_id)));
    yield* fs.makeDirectory(path.dirname(dir), { recursive: true });
    yield* fs.writeFileString(dir + ".html", "<title>Before upgrade</title>");
    const submitted = yield* submit(panel, task, child);
    expect(submitted.draftPage).toBe(dir + ".html");
    yield* fs.makeDirectory(dir);
    yield* fs.writeFileString(dir + ".html", "<title>Stale fallback</title>");
    yield* Effect.flip(submit(panel, task, child));
    expect(yield* fs.readFileString(submitted.page)).toContain("Before upgrade");
    expect(yield* Library.versions(panel)).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

const submittedDraft = Effect.gen(function* () {
  const { panel, child, path, fs, reserve } = yield* design;
  const task = yield* reserve("draft");
  const entry = path.join(child, outputFile(task.task_id));
  const dir = path.dirname(entry);
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.writeFileString(entry, "<title>Original</title>");
  yield* fs.writeFileString(path.join(dir, "a.css"), "original");
  const { page } = yield* submit(panel, task, child);
  const before = yield* Library.load(panel);
  yield* fs.writeFileString(entry, "<title>Replacement</title>");
  yield* fs.writeFileString(path.join(dir, "a.css"), "replacement");
  const checkUnchanged = Effect.gen(function* () {
    expect(yield* Library.load(panel)).toEqual(before);
    expect(yield* fs.readFileString(page)).toBe("<title>Original</title>");
    expect(yield* fs.readFileString(path.join(path.dirname(page), "a.css"))).toBe("original");
    expect(yield* Library.versions(panel)).toHaveLength(1);
    expect((yield* fs.readDirectory(panel.folder)).sort()).toEqual(["panel.json", "versions"]);
  });
  return { panel, child, task, path, fs, dir, checkUnchanged };
});
it.effect("keeps the previous files and revision on partial copy or failed installation", () =>
  Effect.gen(function* () {
    const { panel, child, task, fs, checkUnchanged } = yield* submittedDraft;
    let copied = 0;
    const partial = FileSystem.make({
      ...fs,
      copyFile: (from, to) => (++copied === 2 ? denied("copyFile") : fs.copyFile(from, to)),
    });
    const error = yield* Effect.flip(submit({ ...panel, fs: partial }, task, child));
    expect(error.message).toContain("demo files");
    expect(copied).toBe(2);
    yield* checkUnchanged;
    const broken = FileSystem.make({
      ...fs,
      rename: (from, to) => (from.includes(".submit-") ? denied("rename") : fs.rename(from, to)),
    });
    yield* Effect.flip(submit({ ...panel, fs: broken }, task, child));
    yield* checkUnchanged;
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("rejects oversized HTML and folders without changing the last submission", () =>
  Effect.gen(function* () {
    const { panel, child, task, path, fs, dir, checkUnchanged } = yield* submittedDraft;
    const extra = path.join(dir, "other.html");
    yield* fs.writeFileString(extra, "x");
    yield* fs.truncate(extra, 10_000_001);
    expect((yield* Effect.flip(submit(panel, task, child))).message).toContain("10 MB");
    yield* checkUnchanged;
    const binary = path.join(dir, "z.png");
    yield* fs.rename(extra, binary);
    yield* fs.truncate(binary, 100_000_000);
    expect((yield* Effect.flip(submit(panel, task, child))).message).toContain("100 MB");
    yield* checkUnchanged;
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect.skipIf(!symlinksSupported)(
  "rejects nested links and out-of-project output without changing the slot",
  () =>
    Effect.gen(function* () {
      const { panel, child, task, path, fs, dir, checkUnchanged } = yield* submittedDraft;
      const outside = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(dir, "assets"));
      yield* fs.symlink(outside, path.join(dir, "assets", "escape"));
      expect((yield* Effect.flip(submit(panel, task, child))).message).toContain("symbolic links");
      yield* checkUnchanged;
      const other = yield* fs.makeTempDirectoryScoped();
      yield* fs.symlink(outside, path.join(other, ".vibeboss"));
      yield* Effect.flip(submit(panel, task, other));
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
      const entry = path.join(child, outputFile(task.task_id));
      yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
      yield* fs.writeFileString(entry, "<title>Linked workspace</title>");
      yield* settle(db, task, "completed", child);
      expect(yield* Library.versions(panel)).toMatchObject([{ title: "Linked workspace" }]);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("streams a library-only submission and rejects duplicate and foreign IDs", () =>
  Effect.gen(function* () {
    const { child, fs, path, panel, parent, reserve, db } = yield* design;
    const snapshots = yield* Queue.unbounded<VibeBossDemoSnapshot>();
    const watcher = yield* Effect.forkScoped(
      DemoStatus.subscribe(panel).pipe(Stream.runForEach((value) => Queue.offer(snapshots, value))),
    );
    expect(yield* Queue.take(snapshots)).toMatchObject({ slots: [], versionCount: 0 });
    expect(yield* fs.exists(panel.folder)).toBe(false);
    const ids: string[] = [];
    for (const id of Array.from({ length: 11 }, (_, i) => String(i + 1))) {
      const task = yield* reserve(id);
      if (id !== "11") {
        expect(task.slot).toBe(Number(id));
        const progress = yield* Queue.take(snapshots);
        expect([...progress.slots, ...(progress.extraSlots ?? [])].at(-1)).toMatchObject({
          versionId: null,
          status: { progress: 0 },
        });
      }
      const page = path.join(child, outputFile(task.task_id));
      yield* fs.makeDirectory(path.dirname(page), { recursive: true });
      yield* fs.writeFileString(page, "<title>" + id + "</title>");
      yield* settle(db, task, "completed", child);
      const next = yield* Queue.take(snapshots);
      if (id !== "11") ids.push([...next.slots, ...(next.extraSlots ?? [])].at(-1)!.versionId!);
      else {
        expect(next).toMatchObject({ versionCount: 11, libraryRevision: 11, slotCount: 10 });
        expect([...next.slots, ...(next.extraSlots ?? [])].map((s) => s.versionId)).toEqual(ids);
      }
    }
    const versions = yield* Library.versions(panel);
    expect(versions.map((v) => v.title)).toEqual(
      Array.from({ length: 11 }, (_, i) => String(11 - i)),
    );
    const id = versions[0]!.id;
    const revision = (yield* Library.load(panel)).layoutRevision;
    const request = { threadId: parent, expectedLayoutRevision: revision };
    yield* Effect.flip(Library.arrange(panel, { ...request, slots: [id, id, null] }));
    yield* Effect.flip(
      Library.arrange(panel, {
        ...request,
        slots: ["6d2564bf-5aee-4dcf-95bb-0a3685666910", null, null],
      }),
    );
    const result = yield* Library.arrange(panel, { ...request, slots: [id, null, ids[0]!] });
    expect(result.status).toBe("applied");
    expect(yield* Queue.take(snapshots)).toEqual(result.snapshot);
    expect(result.snapshot).toMatchObject({
      libraryRevision: 11,
      layoutRevision: revision + 1,
      slotCount: 10,
    });
    yield* Fiber.interrupt(watcher);
    yield* Library.arrange(panel, {
      ...request,
      expectedLayoutRevision: revision + 1,
      slots: [ids[0]!, ids[1]!, ids[2]!],
    });
    yield* TestClock.adjust("15 seconds");
    expect(yield* Queue.size(snapshots)).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "recovers a six-page import after interruption, keeps original slots and restores known authors",
  () =>
    Effect.gen(function* () {
      const { panel, parent, db, fs, path, root } = yield* design;
      const history = path.join(root, ".vibeboss/demo-history", parent);
      yield* db`INSERT INTO vibeboss_demo_reservations VALUES ('task','member',${parent},${root},2,'round','codex','submitted')`;
      const pages: string[] = [];
      for (const folder of [history, panel.folder]) {
        for (const slot of [1, 2, 3]) {
          const dir = path.join(folder, String(slot));
          const name = (folder === history ? "old" : "current") + slot;
          const page = path.join(dir, "index.html");
          yield* fs.makeDirectory(dir, { recursive: true });
          yield* fs.writeFileString(page, "<title>" + name + "</title>");
          yield* fs.writeFileString(
            path.join(dir, "status.json"),
            JSON.stringify({
              agent: "codex",
              progress: 100,
              title: name,
              ...(slot === 2 ? { taskId: "task" } : {}),
            }),
          );
          pages.push(page);
        }
      }
      const file = path.join(panel.folder, "panel.json");
      const broken = FileSystem.make({
        ...fs,
        copyFile: (from, to) => (from === pages[4] ? denied("copyFile") : fs.copyFile(from, to)),
      });
      const fallback = yield* DemoStatus.subscribe({ ...panel, fs: broken }).pipe(Stream.runHead);
      expect(fallback).toMatchObject({ value: { slots: [{ slot: 1 }, { slot: 2 }, { slot: 3 }] } });
      expect(yield* fs.exists(file)).toBe(false);
      expect(yield* Library.versions(panel)).toHaveLength(4);
      const first = yield* DemoStatus.subscribe(panel).pipe(Stream.runHead);
      expect(first).toMatchObject({ value: { versionCount: 6 } });
      const state = yield* Library.load(panel);
      expect(state.migrated).toBe(true);
      const versions = yield* Library.versions(panel);
      expect(versions).toHaveLength(6);
      expect(new Set(versions.map((v) => v.migratedFrom)).size).toBe(6);
      expect(versions.map((v) => v.title)).toEqual([
        "current3",
        "current2",
        "current1",
        "old3",
        "old2",
        "old1",
      ]);
      expect(versions[1]).toMatchObject({ authorId: "member", seq: 2 });
      expect(versions[0]).toMatchObject({ agent: "codex", authorId: null });
      expect(state.slots).toEqual(
        versions
          .slice(0, 3)
          .reverse()
          .map((v) => v.id),
      );
      for (const page of pages) expect(yield* fs.readFileString(page)).toContain("<title>");
      for (const v of versions)
        expect(
          yield* fs.readFileString(path.join(root, demoVersionPagePath(parent, v.id))),
        ).toContain(v.title);
      expect(yield* Library.load(panel)).toEqual(state);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("imports a history-only thread on first access without filling the panel", () =>
  Effect.gen(function* () {
    const { panel, parent, root, path, fs, lead } = yield* design;
    const dir = path.join(root, ".vibeboss/demo-history", parent, "3");
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, "index.html"), "<title>Old</title>");
    yield* fs.writeFileString(path.join(dir, "status.json"), '{"agent":"claude","progress":100}');
    const opened = yield* Slots.open(panel, lead, { newRound: true });
    expect(opened.slot).toBe(1);
    expect(yield* Library.load(panel)).toMatchObject({
      slots: [null, null, null],
      libraryRevision: 1,
    });
    expect(yield* Library.versions(panel)).toMatchObject([
      { title: "Old", migratedFrom: "history/3" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect.skipIf(!symlinksSupported)(
  "accepts a worktree panel linked to its own project and refuses another destination",
  () =>
    Effect.gen(function* () {
      const { db, fs, path, panel, parent, lead } = yield* design;
      const project = yield* fs.makeTempDirectoryScoped();
      const shared = path.join(project, ".vibeboss");
      yield* fs.makeDirectory(shared);
      const link = path.join(panel.root, ".vibeboss");
      yield* db`CREATE TABLE projection_projects(project_id TEXT,workspace_root TEXT,deleted_at TEXT)`;
      yield* db`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT)`;
      yield* db`INSERT INTO projection_projects VALUES('project',${project},null)`;
      yield* db`INSERT INTO orchestration_v2_projection_threads VALUES(${parent},'project')`;
      yield* fs.symlink(shared, link);
      const draft = yield* Slots.open(panel, lead, {});
      yield* fs.writeFileString(draft.page, "<title>Shared</title>");
      const result = yield* Slots.submit(panel, lead, { draftId: draft.draftId }, () =>
        Effect.die("Not a proxy"),
      );
      expect(
        yield* fs.readFileString(path.join(project, demoVersionPagePath(parent, result.versionId))),
      ).toContain("Shared");
      yield* fs.remove(link);
      const unrelated = yield* fs.makeTempDirectoryScoped();
      yield* fs.symlink(unrelated, link);
      yield* Effect.flip(Slots.open(panel, lead, {}));
      expect(yield* fs.readDirectory(unrelated)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it("round-trips extended layouts while keeping old three-slot payloads readable", () => {
  const threadId = ThreadId.make("panel");
  const old = { threadId, slots: [null, null, null], expectedLayoutRevision: 0 };
  const decode = Schema.decodeUnknownSync(VibeBossDemoArrangeInput);
  expect(decode(old)).toEqual(old);
  const extended = {
    ...old,
    extraSlots: Array(7).fill(null),
    externalSlots: [
      {
        slot: 10,
        environmentId: "other",
        threadId: "source",
        versionId: "6d2564bf-5aee-4dcf-95bb-0a3685666910",
      },
    ],
  };
  expect(decode(extended)).toEqual(extended);
  expect(() => decode({ ...old, extraSlots: Array(8).fill(null) })).toThrow();
  const snapshot = Schema.decodeUnknownSync(VibeBossDemoSnapshot);
  expect(snapshot({ slots: [] })).toEqual({ slots: [] });
  const ten = snapshot({ slots: [], slotCount: 10, extraSlots: [], metadataRevision: 1 });
  expect(ten.slotCount).toBe(10);
  expect(sameDemoSnapshot(ten, { ...ten, metadataRevision: 2 })).toBe(false);
  expect(() => snapshot({ slots: [], slotCount: 11 })).toThrow();
});

it.effect(
  "upgrades three slots, swaps across the boundary, compacts after removal and resets all ten",
  () =>
    Effect.gen(function* () {
      const { panel, task, fs, path, child } = yield* submittedDraft;
      const panelFile = path.join(panel.folder, "panel.json");
      const { slots, drafts, progress, libraryRevision, layoutRevision } =
        yield* Library.load(panel);
      yield* fs.writeFileString(
        panelFile,
        JSON.stringify({
          migrated: true,
          slots,
          drafts,
          progress,
          libraryRevision,
          layoutRevision,
        }),
      );
      const original = slots[0]!;
      const metaFile = path.join(panel.folder, "versions", original, "meta.json");
      const {
        draftNumber: _number,
        thumbnail: _thumb,
        ...meta
      } = yield* Library.readMeta(panel, original);
      yield* fs.writeFileString(metaFile, JSON.stringify(meta));
      const read = Effect.gen(function* () {
        return yield* Library.snapshot(panel, yield* Library.load(panel));
      });
      expect(yield* read).toMatchObject({
        slotCount: 3,
        slots: [{ slot: 1, versionId: original, draftNumber: 1 }],
      });
      const lead = { id: panel.threadId, child: false, reservation: null, cwd: panel.root };
      const draft = yield* Slots.open(panel, lead, {});
      yield* fs.writeFileString(draft.page, "<title>Second</title>");
      const second = yield* Slots.submit(
        panel,
        lead,
        { draftId: draft.draftId, mobile: true },
        () => Effect.die("unexpected"),
      );
      const external = {
        slot: 9 as const,
        threadId: ThreadId.make("foreign"),
        environmentId: EnvironmentId.make("other"),
        versionId: "6d2564bf-5aee-4dcf-95bb-0a3685666910",
      };
      const swap = {
        threadId: panel.threadId,
        expectedLayoutRevision: (yield* read).layoutRevision!,
        slots: [second.versionId, null, null] as const,
        extraSlots: [null, null, null, null, null, null, original],
        externalSlots: [external],
      };
      expect((yield* Library.arrange(panel, swap)).status).toBe("applied");
      const ten = yield* read;
      expect(ten).toMatchObject({
        slotCount: 10,
        slots: [{ slot: 1, draftNumber: 2, mobile: true }],
        extraSlots: [{ slot: 10, versionId: original }],
        externalSlots: [external],
      });
      expect(yield* Library.arrange(panel, swap)).toEqual({ status: "conflict", snapshot: ten });
      yield* Effect.flip(
        Library.arrange(panel, {
          ...swap,
          expectedLayoutRevision: ten.layoutRevision!,
          externalSlots: [{ ...external, slot: 10 }],
        }),
      );
      const newer = yield* submit(panel, task, child);
      expect(newer).toMatchObject({ slot: 10, seq: 2 });
      const nine = yield* Library.arrange(panel, {
        ...swap,
        expectedLayoutRevision: (yield* read).layoutRevision!,
        removedSlot: 2,
        extraSlots: [null, null, null, null, null, newer.versionId],
        externalSlots: [{ ...external, slot: 8 }],
      });
      expect(nine.snapshot).toMatchObject({
        slotCount: 9,
        extraSlots: [{ slot: 9, seq: 2, draftNumber: 1 }],
        externalSlots: [{ slot: 8 }],
      });
      expect((yield* Library.versions(panel)).map((v) => v.draftNumber)).toEqual([1, 2, 1]);
      yield* Slots.open(panel, lead, { newRound: true });
      expect(yield* read).toMatchObject({
        slotCount: 3,
        extraSlots: [],
        externalSlots: [],
        versionCount: 3,
      });
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "moves progress with a shrinking layout and fills the next free slot without covering external versions",
  () =>
    Effect.gen(function* () {
      const { panel, lead, reserve, child, fs, path } = yield* design;
      const external = {
        slot: 1 as const,
        environmentId: EnvironmentId.make("another"),
        threadId: ThreadId.make("source"),
        versionId: "6d2564bf-5aee-4dcf-95bb-0a3685666910",
      };
      const layout = {
        threadId: lead.id,
        slots: [null, null, null] as const,
        externalSlots: [external],
      };
      yield* Library.arrange(panel, { ...layout, expectedLayoutRevision: 0, extraSlots: [null] });
      yield* Slots.open(panel, lead, {});
      const waiting = yield* reserve("waiting");
      expect(waiting.slot).toBe(3);
      const shrunk = yield* Library.arrange(panel, {
        ...layout,
        expectedLayoutRevision: (yield* Library.load(panel)).layoutRevision,
        removedSlot: 2,
        extraSlots: [],
      });
      expect(shrunk.snapshot.slots).toMatchObject([{ slot: 2, authorId: waiting.child_id }]);
      const file = path.join(child, outputFile(waiting.task_id));
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, "<title>done</title>");
      expect((yield* submit(panel, waiting, child)).slot).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("only records an adoption after the task card accepted it, without a second send", () =>
  Effect.gen(function* () {
    const { panel } = yield* submittedDraft;
    const state = yield* Library.load(panel);
    const versionId = state.slots[0]!;
    yield* Library.updateMeta(panel, {
      ...(yield* Library.readMeta(panel, versionId)),
      taskCardId: "card",
    });
    const input = { threadId: panel.threadId, versionId, requestId: "choose-card" };
    const send = () => Effect.die("A delegated adoption must not send a second message");
    yield* Effect.flip(
      Feedback.record(panel, input, send, () =>
        Effect.fail(new VibeBossError({ detail: "not accepted" })),
      ),
    );
    expect((yield* Library.load(panel)).adoptions).toHaveLength(0);
    const accepted = yield* Feedback.record(
      panel,
      input,
      send,
      ({ taskCardId, adoption, message }) =>
        Effect.sync(() => {
          expect(taskCardId).toBe("card");
          expect(adoption.requestId).toBe(input.requestId);
          expect(message).toContain(demoVersionPagePath(panel.threadId, versionId));
        }),
    );
    expect(accepted.adoptions).toMatchObject([{ versionId, taskCardId: "card" }]);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "submits before capture finishes, serializes jobs, backfills a legacy version and remembers failures",
  () =>
    Effect.gen(function* () {
      const { panel, task, fs, child, path } = yield* submittedDraft;
      const [old] = yield* Library.versions(panel);
      const { thumbnail: _status, ...legacy } = old!;
      yield* Library.updateMeta(panel, legacy);
      const release = yield* Deferred.make<void>();
      const started = yield* Queue.unbounded<number>();
      const snapshots = yield* Queue.unbounded<VibeBossDemoSnapshot>();
      const capture = Effect.fn(function* (input: Thumbnails.CaptureInput) {
        yield* Queue.offer(started, input.width);
        yield* Deferred.await(release);
        if (input.width === 390) return yield* Effect.fail("failed");
        return { png: "AQID" };
      });
      yield* Thumbnails.startQueue(panel.db, capture);
      yield* Effect.forkScoped(
        DemoStatus.subscribe(panel).pipe(Stream.runForEach((s) => Queue.offer(snapshots, s))),
      );
      yield* Queue.take(snapshots);
      expect(yield* Queue.take(started)).toBe(800);
      const result = yield* Slots.submit(
        panel,
        { id: task.child_id, child: true, cwd: child, reservation: task },
        { mobile: true },
        () => Effect.die("unexpected"),
      );
      expect(yield* Queue.size(started)).toBe(0);
      expect((yield* Queue.take(snapshots)).slots[0]?.thumbnail).toBe("pending");
      yield* Deferred.succeed(release, undefined);
      expect(yield* Queue.take(started)).toBe(390);
      const failed = yield* Stream.fromQueue(snapshots).pipe(
        Stream.filter((s) => s.slots[0]?.thumbnail === "failed"),
        Stream.runHead,
      );
      expect(failed).toMatchObject({
        value: { versionCount: 2, libraryRevision: 2, metadataRevision: 2 },
      });
      const file = (id: string) =>
        path.join(panel.root, demoVersionThumbnailPath(panel.threadId, id));
      expect(Array.from(yield* fs.readFile(file(old!.id)))).toEqual([1, 2, 3]);
      expect(yield* fs.exists(file(result.versionId))).toBe(false);
      expect((yield* Library.readMeta(panel, old!.id)).thumbnail).toBe("ready");
      yield* Library.snapshot(panel, yield* Library.load(panel));
      yield* TestClock.adjust("15 seconds");
      expect(yield* Queue.size(started)).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.live("captures an 800px demo viewport with relative resources in a single browser", (ctx) =>
  Effect.gen(function* () {
    const executable = (yield* HostProcess.Environment).T3CODE_TEST_HEADLESS_SHELL;
    if (!executable) return ctx.skip("Set T3CODE_TEST_HEADLESS_SHELL to run this test.");
    const { panel, lead, fs, path } = yield* design;
    const draft = yield* Slots.open(panel, lead, {});
    yield* fs.writeFileString(
      draft.page,
      '<title>Demo</title><body style="height:3000px"><script src="asset.js"></script></body>',
    );
    yield* fs.writeFileString(
      path.join(path.dirname(draft.page), "asset.js"),
      'console.log("demo-local-asset");',
    );
    const done = yield* Slots.submit(panel, lead, { draftId: draft.draftId }, () =>
      Effect.die("unexpected"),
    );
    const input = yield* Thumbnails.captureInput(panel, done.versionId, false);
    expect(yield* input.thumbnail.resource("%2e%2e/meta.json")).toBeUndefined();
    expect(yield* input.thumbnail.resource("%xx.js")).toBeUndefined();
    const shot = yield* captureHtmlScreenshot({ ...input, executable, noSandbox: false });
    expect(shot.consoleMessages.some((m) => m.text.includes("demo-local-asset"))).toBe(true);
    expect(shot.darkPng).toBeUndefined();
    const bytes = Buffer.from(shot.png, "base64");
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([800, 800]);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.live("renders a demo that depends on an HTTPS script even when an image stalls", (ctx) =>
  Effect.gen(function* () {
    const executable = (yield* HostProcess.Environment).T3CODE_TEST_HEADLESS_SHELL;
    if (!executable) return ctx.skip("Set T3CODE_TEST_HEADLESS_SHELL to run this test.");
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    let requests = 0;
    let pages = 0;
    // Intercept the outgoing DevTools commands locally. Serve the script, then
    // leave the image paused so neither request reaches a real network.
    const offline = ChildProcessSpawner.make((cmd) => {
      if (cmd._tag !== "StandardCommand") return Effect.die("Expected Chrome");
      const pipe = cmd.options.additionalFds?.fd3;
      if (typeof pipe !== "object" || pipe.type !== "input" || !pipe.stream) {
        return Effect.die("Expected the DevTools pipe");
      }
      const stream = pipe.stream.pipe(
        Stream.decodeText(),
        Stream.map((chunk) => {
          // Simulate Chrome rejecting the second page after the light capture succeeded.
          if (chunk.includes('"Target.createTarget"') && ++pages === 2)
            return chunk.replace('"Target.createTarget"', '"Target.invalidMethod"');
          if (!chunk.includes('"Fetch.continueRequest"')) return chunk;
          if (++requests > 1) return "";
          const command = JSON.parse(chunk.slice(0, -1));
          return (
            JSON.stringify({
              ...command,
              method: "Fetch.fulfillRequest",
              params: {
                ...command.params,
                responseCode: 200,
                responseHeaders: [{ name: "Content-Type", value: "text/javascript" }],
                body: Buffer.from('window.icons = { render: () => "Icons loaded" }').toString(
                  "base64",
                ),
              },
            }) + "\0"
          );
        }),
        Stream.encodeText,
      );
      return spawner.spawn(
        ChildProcess.make(cmd.command, cmd.args, {
          ...cmd.options,
          additionalFds: { ...cmd.options.additionalFds, fd3: { type: "input", stream } },
        }),
      );
    });
    const shot = yield* captureHtmlScreenshot({
      executable,
      noSandbox: false,
      width: 1280,
      appearance: "light",
      urlFragment: "",
      thumbnail: { captureDark: true, resource: () => Effect.undefined },
      html: `<body><script src="https://cdn.example.invalid/icons.js"></script>
        <script>
          document.body.textContent = icons.render();
          console.log(document.body.textContent);
          const img = new Image();
          img.src = "https://cdn.example.invalid/slow.png";
          document.body.append(img);
          fetch("https://cdn.example.invalid/api").catch(() => {});
        </script><iframe src="https://cdn.example.invalid/other"></iframe></body>`,
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, offline));
    expect(shot.consoleMessages.map((m) => m.text)).toContain("Icons loaded");
    expect(requests).toBe(2);
    expect(pages).toBe(2);
    expect(shot.darkPng).toBeUndefined();
    expect(shot.capturedHeight).toBe(800);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("keeps both thumbnail paths on the wire and reads old light-only versions", () =>
  Effect.gen(function* () {
    const { panel, fs, path } = yield* submittedDraft;
    const [old] = yield* Library.versions(panel);
    const thumbnailPath = demoVersionThumbnailPath(panel.threadId, old!.id);
    const darkThumbnailPath = demoVersionThumbnailPath(panel.threadId, old!.id, "dark");
    yield* fs.writeFile(path.join(panel.root, thumbnailPath), new Uint8Array([5]));
    yield* Library.updateMeta(panel, { ...old!, thumbnail: "ready" });
    const snapshot = yield* Library.snapshot(panel, yield* Library.load(panel));
    const both = { ...snapshot.slots[0], thumbnailPath, darkThumbnailPath };
    const decoded = yield* decodeDemoSnapshot({ slots: [both] });
    expect(decoded.slots[0]).toMatchObject({ thumbnailPath, darkThumbnailPath });
    const [legacy] = yield* Library.versions(panel);
    for (const entry of [snapshot.slots[0], legacy]) {
      expect(entry).toMatchObject({ thumbnail: "ready", thumbnailPath });
      expect(entry).not.toHaveProperty("darkThumbnailPath");
    }
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

// PNG's first pixel has no neighbours, so its RGB bytes are unfiltered for every filter type.
function background(png: Uint8Array) {
  const bytes = Buffer.from(png);
  const chunks: Buffer[] = [];
  for (let offset = 8; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    if (bytes.toString("ascii", offset + 4, offset + 8) === "IDAT")
      chunks.push(bytes.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  return NodeZlib.inflateSync(Buffer.concat(chunks)).toString("hex", 1, 4);
}

it.live(
  "reloads a theme read at startup by a local script and persists both thumbnail colors",
  (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment).T3CODE_TEST_HEADLESS_SHELL;
      if (!executable) return ctx.skip("Set T3CODE_TEST_HEADLESS_SHELL to run this test.");
      const { panel, lead, fs, path } = yield* design;
      const draft = yield* Slots.open(panel, lead, {});
      const folder = path.join(path.dirname(draft.page), "assets");
      yield* fs.makeDirectory(folder);
      yield* fs.writeFileString(draft.page, '<script src="assets/theme.js"></script>');
      yield* fs.writeFileString(
        path.join(folder, "theme.js"),
        'document.documentElement.style.background = matchMedia("(prefers-color-scheme: dark)").matches ? "#101214" : "#fafbfc";',
      );
      const { versionId } = yield* Slots.submit(panel, lead, { draftId: draft.draftId }, () =>
        Effect.die("unexpected"),
      );
      yield* Thumbnails.startQueue(panel.db, (input) =>
        captureHtmlScreenshot({ ...input, executable, noSandbox: false }),
      );
      const result = yield* DemoStatus.subscribe(panel).pipe(
        Stream.filter((s) => s.metadataRevision === 1),
        Stream.runHead,
      );
      const thumbnailPath = demoVersionThumbnailPath(panel.threadId, versionId);
      const darkThumbnailPath = demoVersionThumbnailPath(panel.threadId, versionId, "dark");
      expect(result).toMatchObject({
        value: { slots: [{ thumbnail: "ready", thumbnailPath, darkThumbnailPath }] },
      });
      const readColor = (file: string) =>
        fs.readFile(path.join(panel.root, file)).pipe(Effect.map(background));
      expect(yield* readColor(thumbnailPath)).toBe("fafbfc");
      expect(yield* readColor(darkThumbnailPath)).toBe("101214");
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "waits for the browser to install, and keeps the light thumbnail if the dark write fails",
  () =>
    Effect.gen(function* () {
      const { panel, fs, path } = yield* submittedDraft;
      const [version] = yield* Library.versions(panel);
      const id = version!.id;
      const thumbnailPath = demoVersionThumbnailPath(panel.threadId, id);
      const darkThumbnailPath = demoVersionThumbnailPath(panel.threadId, id, "dark");
      expect((yield* Thumbnails.captureInput(panel, id, false)).thumbnail.captureDark).toBe(false);
      const folder = path.dirname(path.join(panel.root, demoVersionPagePath(panel.threadId, id)));
      yield* fs.writeFileString(
        path.join(folder, "a.css"),
        "@media (prefers-color-scheme:dark) { body {color:white} }",
      );
      expect((yield* Thumbnails.captureInput(panel, id, false)).thumbnail.captureDark).toBe(true);
      yield* fs.makeDirectory(path.join(panel.root, darkThumbnailPath));
      let installing = true;
      yield* Thumbnails.startQueue(panel.db, () =>
        Effect.suspend(() => {
          if (!installing) return Effect.succeed({ png: "AQID", darkPng: "BAUG" });
          installing = false;
          return Effect.fail(
            new PreviewBrowserInstallingError({
              downloadedBytes: 1,
              totalBytes: 2,
              unpacking: false,
            }),
          );
        }),
      );
      const result = yield* DemoStatus.subscribe(panel).pipe(
        Stream.filter((s) => s.metadataRevision === 1),
        Stream.runHead,
      );
      expect(result).toMatchObject({ value: { slots: [{ thumbnail: "ready", thumbnailPath }] } });
      const meta = yield* Library.readMeta(panel, id);
      expect(meta).not.toHaveProperty("darkThumbnailPath");
      expect(Array.from(yield* fs.readFile(path.join(panel.root, thumbnailPath)))).toEqual([
        1, 2, 3,
      ]);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

import * as Cards from "./taskCards/TaskCardStore.ts";
import * as CardActions from "./taskCards/TaskCardActions.ts";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
it.effect("routes a task card pick through panel adoption and stops the other designer once", () =>
  Effect.gen(function* () {
    const { panel, child, reserve, fs, path } = yield* design;
    const store = yield* Cards.make;
    const c = yield* store.create({
      id: "pick",
      projectId: ProjectId.make("p"),
      leadThreadId: panel.threadId,
      projectTitle: "Test",
      stage: "active",
      origin: "lead",
      kind: "feature",
      size: "medium",
      title: "Design",
      description: "Design",
    });
    for (const id of ["one", "two"]) {
      const task = yield* reserve(id);
      const entry = path.join(child, outputFile(task.task_id));
      yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
      yield* fs.writeFileString(entry, "<title>" + id + "</title>");
      yield* submit(panel, task, child);
    }
    const versions = yield* Library.versionsForCard(panel, c.id);
    expect(yield* Library.versionsForCard(panel, c.id, ThreadId.make("child-one"))).toMatchObject([
      { draftNumber: 2 },
    ]);
    const versionId = versions.find((v) => v.draftNumber === 2)!.versionId;
    yield* store.change({ kind: "pick", input: { id: c.id } }, (s, at) => ({
      ...s,
      roles: ["one", "two"].map((taskId) => ({ name: "designer", taskId, state: "running" })),
      ask: {
        gate: "pick",
        id: "ask",
        question: "哪一稿",
        options: [],
        askedAt: at,
        demoVersions: versions,
      },
    }));
    const sent: string[] = [],
      stopped: string[] = [];
    const io: CardActions.Ports = {
      environmentId: EnvironmentId.make("test"),
      projects: Effect.succeed([]),
      superThread: Effect.succeed(null),
      origin: () => Effect.succeed({ messages: [] }),
      prepare: () => Effect.die("unexpected"),
      record: () => Effect.void,
      send: (m) =>
        Effect.sync(() => {
          sent.push(m.text);
        }),
      stop: (_, ids) =>
        Effect.sync(() => {
          stopped.push(...ids);
        }),
    };
    const actions = yield* CardActions.make(store, io);
    io.adopt = (input) =>
      Feedback.record(panel, input, () => Effect.die("duplicate"), actions.adopt).pipe(
        Effect.asVoid,
        Effect.mapError((e) => CardActions.error("failed", e.message)),
      );
    const op = {
      kind: "answer",
      cardId: c.id,
      requestId: "choose-second",
      input: { askId: "ask", versionId },
    };
    yield* actions.card(op);
    yield* actions.card(op);
    expect((yield* Library.load(panel)).adoptions).toMatchObject([{ versionId }]);
    expect(stopped).toEqual(["one"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("第 2 稿");
    expect((yield* store.get(c.id)).picks).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);
