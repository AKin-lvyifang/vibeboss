import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import { ServerConfig } from "../../config.ts";
import * as Memory from "../ProjectMemory.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Store from "./TaskCardStore.ts";
import * as Files from "./TaskCardFiles.ts";
import { isCardTask } from "../ProjectMemoryText.ts";
import * as Actions from "./TaskCardActions.ts";
import * as Tools from "./TaskCardTools.ts";
import * as Cards from "./TaskCards.ts";
import * as Model from "./TaskCardModel.ts";
import { TASK_CARD_METHODS as M } from "@t3tools/contracts/vibebossTaskCards";
import * as TestClock from "effect/testing/TestClock";
import { Runtime } from "./TaskCardRuntime.ts";
import { ProjectMemoryToolkit } from "../../mcp/toolkits/memory/tools.ts";
import * as Handlers from "../../mcp/toolkits/memory/handlers.ts";
import * as Access from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Stream from "effect/Stream";
import type { AgentWrite } from "../ProjectMemoryWrite.ts";

const db = NodeSqliteClient.layer({ filename: ":memory:" });
it.effect(
  "uses the card header, skips marked files and retains both versions if a user edits before recovery",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const stateDir = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        yield* ensureVibeBossSchema();
        const store = yield* Store.make;
        const threadId = ThreadId.make("t");
        const files = yield* Files.make(store, EnvironmentId.make("local"));
        const c = yield* store.create({
          id: "a",
          title: "Build",
          description: "Ship",
          projectId: ProjectId.make("p"),
          projectTitle: "Test",
          leadThreadId: threadId,
          stage: "active",
          origin: "lead",
          size: "medium",
          kind: "feature",
        });
        const path = "tasks/build.md";
        const first = yield* files.stage(c, root, { path, content: "Original" });
        expect((yield* store.recover()).deliveries[0]?.target).toBe("file");
        yield* files.deliver(first);
        const prior = yield* Memory.readFile(root, path);
        expect(prior.content).toContain("进行中");
        expect(prior.content).toContain("local");
        expect(isCardTask(prior.content)).toBe(true);
        const second = yield* files.stage(yield* store.get("a"), root, {
          path,
          content: "New text",
          expectedVersion: prior.version,
        });
        yield* Memory.writeFile(
          root,
          { path, content: "Manual", expectedVersion: prior.version },
          { author: "user", source: "test" },
        );
        const conflict = yield* Effect.flip(files.deliver(second));
        expect(conflict.code).toBe("conflict");
        expect((yield* Memory.readFile(root, path)).content).toBe("Manual");
        expect((yield* Memory.readFile(root, "tasks/build-任务卡-1.md")).content).toContain(
          "New text",
        );
        expect((yield* store.recover()).deliveries).toHaveLength(0);
        const secondCard = yield* store.create({
          id: "second",
          title: "Archive",
          description: "Ship",
          projectId: ProjectId.make("p"),
          projectTitle: "Test",
          leadThreadId: threadId,
          stage: "active",
          origin: "lead",
          size: "medium",
          kind: "feature",
        });
        const other = "tasks/archive-me.md";
        yield* files.deliver(
          yield* files.stage(secondCard, root, { path: other, content: "Original" }),
        );
        const active = yield* Memory.readFile(root, other);
        const edited = active.content.replace("Original", "Manual edit");
        yield* Memory.writeFile(
          root,
          { path: other, content: edited, expectedVersion: active.version },
          { author: "user", source: "test" },
        );
        yield* store.change({ kind: "finish", input: { id: "second" } }, (s, at) => ({
          ...s,
          stage: "done",
          finishedAt: at,
        }));
        const foreign = yield* Files.make(store, EnvironmentId.make("other-computer"));
        yield* foreign.refresh("second");
        expect((yield* Memory.readFile(root, other)).content).toBe(edited);
        expect((yield* Effect.flip(files.refresh("second"))).code).toBe("conflict");
        expect((yield* Memory.readFile(root, other)).content).toBe(edited);
        expect((yield* Memory.readFile(root, "archive/archive-me-任务卡-2.md")).content).toContain(
          "完成备注",
        );
      }).pipe(Effect.provideService(ServerConfig, { stateDir } as ServerConfig["Service"]));
    }).pipe(Effect.provide(Layer.merge(db, NodeServices.layer))),
);

const env = EnvironmentId.make("local"),
  threadId = ThreadId.make("main"),
  projectId = ProjectId.make("project");
const seed = {
  id: "a",
  title: "Build",
  description: "Ship",
  projectId,
  projectTitle: "Test",
  leadThreadId: threadId,
  stage: "active",
  origin: "lead",
  size: "medium",
  kind: "feature",
} as const;
const path = "tasks/work.md";
const suite = Layer.mergeAll(
  db,
  NodeServices.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "task-card-files-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);
const fixture = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  const store = yield* Store.make;
  const files = yield* Files.make(store, env);
  const sent: string[] = [];
  const io: Actions.Ports = {
    environmentId: env,
    projects: Effect.succeed([]),
    origin: () => Effect.succeed({ messages: [] }),
    superThread: Effect.succeed(null),
    prepare: () => Effect.die("unexpected"),
    send: (m) =>
      Effect.sync(() => {
        sent.push(m.text);
      }),
    stop: () => Effect.void,
    record: () => Effect.void,
  };
  const ops = yield* Actions.make(store, io);
  const tools = Tools.make(store, ops, io);
  const caller = (threadId: ThreadId) =>
    Effect.succeed({ threadId, projectId, title: "Lead", role: "lead" as const });
  const support = Layer.mergeAll(
    Layer.succeed(Runtime, { caller, store, files, tools } as unknown as Runtime["Service"]),
    Layer.succeed(ThreadManagementService, {
      getThreadShell: (id: ThreadId) =>
        Effect.succeed({ ...liveThreadShell(id), title: "Lead", projectId }),
    } as unknown as ThreadManagementService["Service"]),
    Layer.succeed(ProjectService, {
      getById: () => Effect.succeedSome({ workspaceRoot: root }),
    } as unknown as ProjectService["Service"]),
  );
  const toolkit = yield* ProjectMemoryToolkit.pipe(
    Effect.provide(Access.HandlersLayer.layer(Handlers.layer).pipe(Layer.provide(support))),
  );
  const write = (input: AgentWrite, id = threadId) =>
    toolkit.handle("project_memory_write", input).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((rows) => expect(rows.at(-1)?.result).toMatchObject({ path: input.path })),
      Effect.provideService(McpInvocationContext, {
        environmentId: env,
        thread: {
          threadId: id,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerSessionId: "test",
        },
        client: undefined,
        capabilities: new Set(["orchestration"] as const),
        requestNamespace: "t",
        issuedAt: 0,
      }),
      Effect.provide(support),
    );
  const rpc = Cards.connection(
    store,
    {
      canMerge: true,
      lead: () => Effect.succeed({ projectId, title: "lead" }),
      projectTitle: () => Effect.succeed("Project"),
    },
    ops,
  );
  return { write, rpc, store, files, root, sent, tools, io };
});
it.effect("writes unrelated files normally and uses the lead's summary for the bound task", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.store.create(seed);
    yield* f.write({ path, content: "任务一", summary: "正在实现接口" });
    const file = yield* Memory.readFile(f.root, path);
    expect(file.content).toContain("正在实现接口");
    expect(Model.toCard(yield* f.store.get("a")).statusLine).toBe("正在实现接口");
    const other = "tasks/other.md";
    yield* f.write({ path: other, content: "另一件事", state: "暂停", summary: "周五再看" });
    const text = (yield* Memory.readFile(f.root, other)).content;
    expect(text).toContain("暂停｜周五再看");
    expect(isCardTask(text)).toBe(false);
    expect((yield* f.store.get("a")).meta?.taskFile?.path).toBe(path);
    yield* f.write({ path, state: "暂停", summary: "等消息" });
    expect((yield* f.store.get("a")).waiting?.reason).toBe("paused");
    yield* f.write({ path, state: "进行中", summary: "开始联调" });
    expect(yield* f.store.get("a")).toMatchObject({
      stage: "active",
      waiting: null,
      reason: "开始联调",
    });
    expect((yield* Memory.readFile(f.root, path)).content).toContain("进行中｜开始联调");
  }).pipe(Effect.provide(suite)),
);
it.effect("preserves another live card's marker, then takes over after it ends", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const other = ThreadId.make("second");
    yield* f.store.create(seed);
    yield* f.write({ path, content: "v1", summary: "开始" });
    yield* f.store.create({ ...seed, id: "b", leadThreadId: other });
    const file = yield* Memory.readFile(f.root, path);
    yield* f.write(
      { path, content: "v2", expectedVersion: file.version, state: "进行中", summary: "补充" },
      other,
    );
    const v2 = (yield* Memory.readFile(f.root, path)).content;
    expect(v2).toContain("v2");
    expect(v2).toContain("local #1");
    yield* f.store.change({ kind: "note", input: { id: "a" } }, (s) => ({
      ...s,
      reason: "第一张卡进度更新",
    }));
    yield* f.files.refresh("a");
    const restarted = yield* Files.make(yield* Store.make, env);
    yield* restarted.refresh("a");
    expect((yield* Memory.readFile(f.root, path)).content).toBe(v2);
    yield* f.store.change({ kind: "finish", input: { id: "a" } }, (s) => ({ ...s, stage: "done" }));
    yield* f.write({ path, oldText: "v2", newText: "v3", state: "进行中", summary: "继续" }, other);
    const v3 = (yield* Memory.readFile(f.root, path)).content;
    expect(v3).toContain("local #2");
    expect(v3).toContain("v3");
    expect((yield* f.store.get("b")).meta?.taskFile?.path).toBe(path);
  }).pipe(Effect.provide(suite)),
);
it.effect("returns the saved task despite a subsequent card registration failure", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.tools.automatic = () => Effect.fail(Actions.error("failed", "registration"));
    yield* f.write({ path, content: "already saved", state: "进行中", summary: "开始" });
    expect((yield* Memory.readFile(f.root, path)).content).toContain("already saved");
  }).pipe(Effect.provide(suite)),
);
it.effect(
  "undo after file refresh cancels the exact delayed rework and preserves the restored binding",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.store.create(seed);
      yield* f.write({ path, content: "design" });
      yield* f.store.change({ kind: "finish", input: { id: "a" } }, (s) => ({
        ...s,
        stage: "done",
      }));
      yield* f.files.refresh("a");
      const c = yield* f.store.get("a");
      const result = yield* f.rpc[M.vibebossTaskCardsRework]({
        id: "a",
        expectedRevision: c.revision,
        clientRequestId: "redo",
        text: "again",
      });
      yield* f.files.refresh("a");
      expect((yield* f.store.get("a")).revision).toBeGreaterThan(result.revision);
      yield* f.rpc[M.vibebossTaskCardsUndo]({
        id: "a",
        expectedRevision: result.revision,
        clientRequestId: "undo",
      });
      yield* f.files.refresh("a");
      yield* TestClock.adjust("16 seconds");
      expect(f.sent).toEqual([]);
      expect((yield* f.store.get("a")).stage).toBe("done");
      const archived = (yield* Memory.readFile(f.root, "archive/work.md")).content;
      expect(archived).toContain("design");
      expect(archived.match(/完成备注：/gu)).toHaveLength(1);
    }).pipe(Effect.provide(suite)),
);

it.effect("never rebinds a card to unrelated work, even with multiple active cards", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.store.create(seed);
    yield* f.write({ path, content: "任务一" });
    for (const n of [1, 2]) {
      if (n === 2) yield* f.store.create({ ...seed, id: "b" });
      const other = "tasks/other-" + n + ".md";
      yield* f.write({ path: other, content: "别的任务", state: "暂停", summary: "下周" });
      expect(isCardTask((yield* Memory.readFile(f.root, other)).content)).toBe(false);
      expect((yield* f.store.get("a")).meta?.taskFile?.path).toBe(path);
    }
  }).pipe(Effect.provide(suite)),
);

it.effect(
  "uses the supplied summary for an automatically created card and leaves finished work alone",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.write({ path, content: "正文", state: "进行中", summary: "剩联调" });
      const [created] = yield* f.store.list(threadId);
      expect(created?.reason).toBe("剩联调");
      expect((yield* Memory.readFile(f.root, path)).content).toContain("进行中｜剩联调");
      const done = yield* f.store.change({ kind: "finish", input: { id: created!.id } }, (s) => ({
        ...s,
        stage: "done",
      }));
      yield* f.write({ path, state: "进行中", summary: "新需求" });
      expect((yield* Memory.readFile(f.root, path)).content).toContain("进行中｜新需求");
      expect(yield* f.store.get(done.id)).toEqual(done);
    }).pipe(Effect.provide(suite)),
);
it.effect(
  "keeps the card revision and original report when the rework RPC has no live recipient",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const before = yield* f.store.create({ ...seed, stage: "done" });
      f.io.running = () => Effect.fail(Actions.error("undelivered", "archived"));
      const err = yield* Effect.flip(
        f.rpc[M.vibebossTaskCardsRework]({
          id: "a",
          expectedRevision: before.revision,
          clientRequestId: "redo",
          text: "再改一下",
        }),
      );
      expect(err.code).toBe("undelivered");
      expect(yield* f.store.get("a")).toEqual(before);
      expect((yield* f.store.recover()).deliveries).toEqual([]);
    }).pipe(Effect.provide(suite)),
);
it.effect("will not apply a stale undo to a different operation", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const c = yield* f.store.create(seed);
    const pause = yield* f.rpc[M.vibebossTaskCardsMove]({
      id: "a",
      to: "later",
      expectedRevision: c.revision,
      clientRequestId: "pause",
    });
    const drop = yield* f.rpc[M.vibebossTaskCardsMove]({
      id: "a",
      to: "drop",
      expectedRevision: pause.revision,
      clientRequestId: "drop",
    });
    const err = yield* Effect.flip(
      f.rpc[M.vibebossTaskCardsUndo]({
        id: "a",
        expectedRevision: pause.revision,
        clientRequestId: "old-undo",
      }),
    );
    expect(err.code).toBe("conflict");
    expect((yield* f.store.get("a")).revision).toBe(drop.revision);
  }).pipe(Effect.provide(suite)),
);
it.effect(
  "refreshes only the owned progress line after a body edit and keeps the note on delegation",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.store.create(seed);
      yield* f.write({ path, content: "原内容", summary: "剩联调" });
      yield* f.tools.attach(
        { threadId, projectId, role: "lead", title: "任务" },
        { card: "a" },
        { taskId: "one" },
      );
      expect((yield* f.store.get("a")).reason).toBe("剩联调");
      yield* f.write(
        { path, oldText: "原内容", newText: "第二个会话改过正文" },
        ThreadId.make("other"),
      );
      yield* f.store.change({ kind: "note", input: { id: "a" } }, (s) => ({
        ...s,
        reason: "开始联调",
      }));
      yield* f.files.refresh("a");
      const content = (yield* Memory.readFile(f.root, path)).content;
      expect(content).toContain("第二个会话改过正文");
      expect(content).toContain("进行中｜开始联调");
    }).pipe(Effect.provide(suite)),
);
it.effect.each(["blocked", "user", "time", "hold"] as const)(
  "handles a progress edit while waiting for %s",
  (reason) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* f.store.create(seed);
      yield* f.write({ path, content: "正文", summary: "开始" });
      yield* f.store.change({ kind: "wait", input: { id: "a" } }, (s) => ({
        ...s,
        stage: "waiting",
        waiting: { reason, autoStart: false },
      }));
      yield* f.write({ path, state: "进行中", summary: "进度更新" });
      const c = yield* f.store.get("a");
      if (reason === "blocked") expect(c.stage).toBe("active");
      else expect(c.waiting?.reason).toBe(reason);
    }).pipe(Effect.provide(suite)),
);
it.effect("returns the original validation detail on an unbound task file", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const e = yield* Effect.flip(
      f.files.write(
        { root: f.root, threadId, author: "agent", source: "test" },
        { path, content: "正文" },
        () => Effect.void,
      ),
    );
    expect(e.detail).toMatch(/^tasks\/work\.md 未保存。任务状态/u);
  }).pipe(Effect.provide(suite)),
);
