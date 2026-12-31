import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts/auth";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { Project as ProjectRecord } from "@t3tools/contracts/project";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { demoVersionPagePath } from "@t3tools/contracts/vibebossDemo";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Deferred from "effect/Deferred";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import {
  createAttachmentId,
  createPendingAttachmentId,
  parseThreadSegmentFromAttachmentId,
} from "../../../attachmentStore.ts";
import * as RpcAuthorization from "../../../auth/RpcAuthorization.ts";
import * as Config from "../../../config.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as DemoDelegation from "../../../vibeboss/DemoDelegation.ts";
import * as Library from "../../../vibeboss/DemoLibrary.ts";
import * as Slots from "../../../vibeboss/DemoSlots.ts";
import { settle } from "../../../vibeboss/DemoWorker.ts";
import { backfillQuestions } from "../../../vibeboss/TasteQuestions.ts";
import * as Recall from "../../../vibeboss/TasteRecall.ts";
import * as Store from "../../../vibeboss/TasteStore.ts";
import * as CardActions from "../../../vibeboss/taskCards/TaskCardActions.ts";
import * as CardStore from "../../../vibeboss/taskCards/TaskCardStore.ts";
import * as CardTools from "../../../vibeboss/taskCards/TaskCardTools.ts";
import * as DemoStatus from "../../../vibeboss/VibeBossDemoStatus.ts";
import { ensureVibeBossSchema } from "../../../vibeboss/VibeBossSchema.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as DemoHandlers from "./handlers.ts";
import { DemoToolkit } from "./tools.ts";

const projectId = ProjectId.make("project:demo");
const lead = ThreadId.make("thread:lead");
const member = ThreadId.make("thread:member");
const claude = ProviderInstanceId.make("claudeAgent");
const gemini = ProviderInstanceId.make("antigravity");
const doubao = ProviderInstanceId.make("acpRegistry_doubao");
const codex = ProviderInstanceId.make("codex");

const shell = (
  id: ThreadId,
  providerInstanceId: ProviderInstanceId,
  parentThreadId: ThreadId | null,
) =>
  ({
    id,
    projectId,
    providerInstanceId,
    lineage: {
      parentThreadId,
      relationshipToParent: parentThreadId === null ? null : "subagent",
    },
    delegatedFrom: null,
    worktreePath: null,
    deletedAt: null,
    archivedAt: null,
    activeRunId: "run",
    pendingBackgroundTasks: [],
  }) as unknown as OrchestrationV2ThreadShell;

const shells = [
  shell(lead, claude, null),
  shell(member, gemini, lead),
  shell(ThreadId.make("thread:doubao"), doubao, lead),
];

const provider = (instanceId: ProviderInstanceId, driver: string, displayName: string) =>
  ({
    instanceId,
    driver: ProviderDriverKind.make(driver),
    displayName,
  }) as unknown as ServerProvider;

const callAs = (workspaceRoot: string, caller: OrchestrationV2ThreadShell, family = shells) => {
  const sent: ThreadManagement.ThreadManagementSendInput[] = [];
  const dependencies = Layer.mergeAll(
    Config.layerTest(workspaceRoot, workspaceRoot).pipe(Layer.provide(NodeServices.layer)),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: "thread",
      thread: {
        threadId: caller.id,
        providerSessionId: "session",
        providerInstanceId: caller.providerInstanceId,
      },
      client: undefined,
      issuedAt: 0,
      capabilities: new Set<McpInvocationContext.McpCapability>(),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      sendToThread: (input) =>
        Effect.sync(() => {
          sent.push(input);
          const message = { attachments: input.attachments };
          return { delivery: "queued", message } as ThreadManagement.ThreadManagementSendResult;
        }),
      getThreadShell: (threadId) =>
        Effect.succeed(
          caller.id === threadId
            ? caller
            : (family.find((candidate) => candidate.id === threadId) ?? null),
        ),
    }),
    Layer.mock(Project.ProjectService)({
      getById: () => Effect.succeedSome({ workspaceRoot } as unknown as ProjectRecord),
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed([
        provider(claude, "claudeAgent", "Claude"),
        provider(gemini, "antigravity", "Antigravity"),
        provider(doubao, "acpRegistry", "Doubao Work"),
        provider(codex, "codex", "Codex"),
      ]),
    }),
    Layer.mock(DocumentText.DocumentText)({ ensure: () => Effect.undefined }),
    NodeServices.layer,
  );
  return DemoToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(DemoHandlers.layer).pipe(Layer.provide(dependencies)),
    ),
    Effect.map((toolkit) => ({
      call: <A, E, R>(handled: Effect.Effect<Stream.Stream<{ readonly result: A }, E, R>, E, R>) =>
        handled.pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((output) => output.at(-1)?.result),
          Effect.provide(dependencies),
        ),
      toolkit,
      sent,
      withCards: (adopt: Parameters<typeof DemoStatus.makeWithAdoption>[0]) =>
        DemoStatus.makeWithAdoption(adopt).pipe(Effect.provide(dependencies)),
      rpc: DemoStatus.make.pipe(Effect.provide(dependencies)),
      config: Config.ServerConfig.pipe(Effect.provide(dependencies)),
    })),
  );
};

const demoTest = Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" }));
const designRound = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const family = [...shells];
  const asLead = yield* callAs(root, shells[0]!, family);
  const prepare = yield* DemoDelegation.make;
  const assign = Effect.fn(function* (name: string, instanceId: ProviderInstanceId) {
    const commandId = CommandId.make(name);
    const demo = yield* prepare({
      root,
      parentId: lead,
      commandId,
      instanceId,
      providers: [
        provider(codex, "codex", "Codex"),
        provider(gemini, "antigravity", "Antigravity"),
      ],
    });
    const child = shell(derive.delegatedTaskThread({ commandId }), instanceId, lead);
    const cwd = yield* fs.makeTempDirectoryScoped();
    family.push({ ...child, worktreePath: cwd });
    const actor = yield* callAs(root, { ...child, worktreePath: cwd });
    return { ...actor, ...demo.receipt({}), instructions: demo.instructions, cwd, id: child.id };
  });
  const db = yield* SqlClient.SqlClient;
  const panel = Slots.panelAt(root, lead, "claudeAgent", fs, path, db);
  return { root, fs, path, asLead, assign, db, panel };
});

it("reads a page title", () => {
  expect(DemoHandlers.pageTitle("<title> A  b </title>")).toBe("A b");
  expect(DemoHandlers.pageTitle("<title></title>")).toBeNull();
  expect(DemoHandlers.pageTitle("<p>no title</p>")).toBeNull();
  expect(DemoHandlers.pageTitle("<!-- <title>old</title> --><title>final</title>")).toBe("final");
  expect(DemoHandlers.pageTitle("<head></head><body><svg><title>icon</title></svg>")).toBeNull();
  expect(DemoHandlers.pageTitle("<title>Demo &#8212; v2 &amp; &#x41;</title>")).toBe(
    "Demo — v2 & A",
  );
});

it.effect("accepts a member revision after the parent cleared the assigned slot", () =>
  Effect.gen(function* () {
    const { fs, asLead, assign } = yield* designRound;
    const owner = yield* assign("revise", codex);
    const opened = yield* owner.call(owner.toolkit.handle("demo_open", {}));
    if (!opened || !("page" in opened)) throw new Error("Missing member draft");
    yield* fs.makeDirectory((yield* Path.Path).dirname(opened.page), { recursive: true });
    yield* fs.writeFileString(opened.page, "<title>First</title>");
    const submit = () => owner.call(owner.toolkit.handle("demo_submit", { slot: 1 }));
    expect(yield* submit()).toMatchObject({ slot: 1 });
    yield* asLead.call(asLead.toolkit.handle("demo_open", { newRound: true }));
    yield* fs.writeFileString(opened.page, "<title>Revised</title>");
    expect(yield* submit()).toMatchObject({ slot: 1, seq: 2 });
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

type Actor = Effect.Success<ReturnType<typeof callAs>>;
const open = Effect.fn(function* (
  actor: Actor,
  options: { newRound?: boolean; agent?: string; waiting?: boolean } = {},
) {
  const result = yield* actor.call(actor.toolkit.handle("demo_open", options));
  if (!result || !("page" in result)) throw new Error("Missing draft");
  return result;
});
const submit = Effect.fn(function* (actor: Actor, ref: { draftId?: string; slot?: number } = {}) {
  const result = yield* actor.call(actor.toolkit.handle("demo_submit", ref));
  if (!result || !("versionId" in result)) throw new Error("Missing submitted version");
  return result;
});

it.effect(
  "keeps assets and member identity across a parent handoff, follow-up run and independent design",
  () =>
    Effect.gen(function* () {
      const { root, asLead, assign, fs, path, panel, db } = yield* designRound;
      const parentDraft = yield* open(asLead, { newRound: true });
      yield* open(asLead, { agent: "codex", waiting: true });
      const owner = yield* assign("initial", codex);
      const opened = yield* open(owner);
      expect(opened.slot).toBe(2);
      expect(opened.page).toBe(path.join(owner.cwd, owner.demoDraft.page));
      expect(
        yield* owner.call(owner.toolkit.handle("demo_open", { newRound: true })),
      ).toMatchObject({ code: "invalid_request" });
      const dir = path.dirname(opened.page);
      yield* fs.makeDirectory(path.join(dir, "assets"));
      yield* fs.writeFileString(path.join(dir, "assets/a.png"), "image");
      yield* fs.writeFileString(path.join(dir, "other.html"), "extra");
      yield* fs.writeFileString(opened.page, "<title>First</title>");
      const ref = { draftId: owner.demoDraft.draftId };
      expect(
        yield* asLead.call(asLead.toolkit.handle("demo_progress", { ...ref, progress: 40 })),
      ).toEqual({ slot: 2, progress: 40 });
      const first = yield* submit(asLead, ref);
      expect(first).toMatchObject({ slot: 2, seq: 1, draftPage: opened.page });
      expect(first.page).toBe(path.join(root, demoVersionPagePath(lead, first.versionId)));
      expect(yield* fs.readFileString(path.join(path.dirname(first.page), "assets/a.png"))).toBe(
        "image",
      );
      expect(yield* fs.readFileString(path.join(path.dirname(first.page), "other.html"))).toBe(
        "extra",
      );
      expect(
        yield* asLead.call(
          asLead.toolkit.handle("demo_progress", { draftId: parentDraft.draftId, progress: 20 }),
        ),
      ).toEqual({ slot: 1, progress: 20 });
      const task = yield* Slots.binding(db, owner.id);
      if (!task) throw new Error("Missing task");
      const run = {
        id: derive.run({ threadId: owner.id, ordinal: 2 }),
        threadId: owner.id,
        delegatedTaskId: derive.delegatedTaskNode({ commandId: CommandId.make("follow-up") }),
      };
      expect(run.delegatedTaskId).not.toBe(task.task_id);
      const followUp = yield* callAs(root, {
        ...shell(owner.id, codex, lead),
        activeRunId: run.id,
        worktreePath: owner.cwd,
      });
      yield* fs.writeFileString(opened.page, "<title>Revised</title>");
      yield* fs.remove(path.join(dir, "other.html"));
      const revised = yield* submit(followUp, { slot: 2 });
      expect(revised).toMatchObject({ slot: 2, seq: 2 });
      expect(yield* fs.exists(path.join(path.dirname(revised.page), "other.html"))).toBe(false);
      expect(yield* fs.readFileString(first.page)).toContain("First");
      const other = yield* assign("independent", codex);
      expect(yield* other.call(other.toolkit.handle("demo_submit", ref))).toMatchObject({
        code: "invalid_request",
      });
      expect(
        yield* other.call(other.toolkit.handle("demo_progress", { ...ref, progress: 90 })),
      ).toMatchObject({ code: "invalid_request" });
      const own = yield* open(other);
      yield* fs.writeFileString(own.page, "<title>Independent</title>");
      expect(yield* submit(other, { slot: 1 })).toMatchObject({ slot: 3, seq: 1 });
      const versions = yield* Library.versions(panel);
      expect(versions.map((v) => [v.authorId, v.seq, v.agent])).toEqual([
        [other.id, 1, "codex"],
        [owner.id, 2, "codex"],
        [owner.id, 1, "codex"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "keeps older comparisons pinned, rejects stale undo and preserves drafts after rearranging",
  () =>
    Effect.gen(function* () {
      const { asLead, assign, fs, panel } = yield* designRound;
      const draft = yield* open(asLead);
      const save = Effect.fn(function* (name: string) {
        yield* fs.writeFileString(draft.page, name);
        return yield* submit(asLead, { slot: 1 });
      });
      const first = yield* save("one");
      yield* save("two");
      const third = yield* save("three");
      const other = yield* assign("writing", gemini);
      const editing = yield* open(other);
      expect(editing.slot).toBe(2);
      yield* fs.writeFileString(editing.page, "<title>Still writing</title>");
      const layout = yield* Library.arrange(panel, {
        threadId: lead,
        expectedLayoutRevision: 3,
        slots: [first.versionId, third.versionId, null],
      });
      expect(layout.status).toBe("applied");
      expect(
        yield* other.call(other.toolkit.handle("demo_progress", { slot: 2, progress: 65 })),
      ).toEqual({ slot: null, progress: 65 });
      const fourth = yield* save("four");
      expect(fourth).toMatchObject({ slot: 2, seq: 4 });
      const conflict = yield* Library.arrange(panel, {
        threadId: lead,
        expectedLayoutRevision: layout.snapshot.layoutRevision,
        slots: [third.versionId, null, null],
      });
      expect(conflict.status).toBe("conflict");
      expect(conflict.snapshot.slots.map((s) => s.versionId)).toEqual([
        first.versionId,
        fourth.versionId,
      ]);
      const submitted = yield* submit(other, { slot: 2 });
      expect(submitted.slot).toBe(3);
      expect(yield* fs.readFileString(submitted.page)).toContain("Still writing");
      const fresh = yield* open(asLead, { newRound: true });
      expect(fresh.page).not.toBe(draft.page);
      const cleared = yield* Library.load(panel);
      expect(cleared.slots).toEqual([null, null, null]);
      expect(cleared.libraryRevision).toBe(5);
      expect(yield* fs.readFileString(draft.page)).toBe("four");
      expect(yield* fs.readFileString(third.page)).toBe("three");
      expect(yield* submit(asLead, { draftId: draft.draftId })).toMatchObject({ slot: 1, seq: 5 });
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "accepts parent and delegated drafts when full, then automatically submits only missing versions",
  () =>
    Effect.gen(function* () {
      const { asLead, assign, fs, path, panel, db } = yield* designRound;
      for (const id of Array.from({ length: 10 }, (_, i) => String(i))) {
        const member = yield* assign(id, codex);
        yield* fs.writeFileString((yield* open(member)).page, id);
        yield* submit(member);
      }
      const before = yield* Library.load(panel);
      const extra = yield* open(asLead);
      expect(extra.slot).toBeNull();
      yield* fs.writeFileString(extra.page, "parent");
      expect(yield* submit(asLead, { draftId: extra.draftId })).toMatchObject({
        slot: null,
        seq: 1,
        message: expect.stringContaining("version library"),
      });
      const another = yield* assign("full", gemini);
      expect(another.demo).toBe("full");
      expect(another.demoDraft.slot).toBeNull();
      expect(another.instructions).toContain(another.demoDraft.page);
      const task = yield* Slots.binding(db, another.id);
      if (!task) throw new Error("Missing task");
      expect(task.state).toBe("reserved");
      const page = path.join(another.cwd, another.demoDraft.page);
      yield* fs.makeDirectory(path.dirname(page), { recursive: true });
      yield* fs.writeFileString(page, "automatic");
      yield* settle(db, task, "completed", another.cwd);
      expect(yield* Library.load(panel)).toMatchObject({
        slots: before.slots,
        layoutRevision: before.layoutRevision,
        libraryRevision: 12,
      });
      expect((yield* Slots.binding(db, another.id))?.state).toBe("submitted");
      const latest = yield* submit(another);
      expect(latest).toMatchObject({ slot: null, seq: 2 });
      yield* Library.arrange(panel, {
        threadId: lead,
        expectedLayoutRevision: before.layoutRevision,
        slots: [null, null, null],
      });
      yield* db`UPDATE vibeboss_demo_reservations SET state='reserved' WHERE task_id=${task.task_id}`;
      yield* settle(db, task, "completed", another.cwd);
      expect(yield* Library.load(panel)).toMatchObject({
        slots: [null, null, null],
        libraryRevision: 13,
      });
      expect(yield* Library.versions(panel)).toHaveLength(13);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "imports a pre-upgrade unfinished slot once and never submits a displayed page for another caller",
  () =>
    Effect.gen(function* () {
      const { root, fs, path, panel, asLead } = yield* designRound;
      const old = path.join(panel.folder, "2");
      yield* fs.makeDirectory(old, { recursive: true });
      yield* fs.writeFileString(
        path.join(old, "status.json"),
        '{"agent":"claudeAgent","progress":42}',
      );
      yield* fs.writeFileString(path.join(old, "index.html"), "unfinished");
      const other = yield* callAs(root, shells[1]!);
      expect(yield* other.call(other.toolkit.handle("demo_submit", { slot: 2 }))).toMatchObject({
        code: "invalid_request",
      });
      expect(yield* submit(asLead, { slot: 2 })).toMatchObject({
        draftPage: null,
        slot: 2,
        seq: 1,
      });
      for (const slot of [1, 2])
        expect(yield* asLead.call(asLead.toolkit.handle("demo_submit", { slot }))).toMatchObject({
          code: "invalid_request",
        });
      const newDraft = yield* open(other);
      yield* fs.writeFileString(newDraft.page, "another");
      expect(yield* submit(other, { draftId: newDraft.draftId })).toMatchObject({
        slot: 1,
        seq: 1,
      });
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "uses the thread's worktree for subscriptions, listing and arranging even with a different client cwd",
  () =>
    Effect.gen(function* () {
      const { fs, path, root } = yield* designRound;
      const worktreePath = yield* fs.makeTempDirectoryScoped();
      const actor = yield* callAs(root, { ...shells[0]!, worktreePath });
      const draft = yield* open(actor);
      yield* fs.writeFileString(draft.page, "<title>Worktree demo</title>");
      const result = yield* submit(actor, { draftId: draft.draftId });
      const rpc = yield* actor.rpc;
      const {
        vibebossDemoSubscribe,
        vibebossDemoVersions,
        vibebossDemoArrange,
        vibebossDemoAdopt,
        vibebossDemoAnnotate,
      } = WS_METHODS;
      type DemoMethod =
        | typeof vibebossDemoSubscribe
        | typeof vibebossDemoVersions
        | typeof vibebossDemoAdopt
        | typeof vibebossDemoAnnotate
        | typeof vibebossDemoArrange;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (tag): tag is Exclude<RpcGroup.Rpcs<typeof WsRpcGroup>["_tag"], DemoMethod> =>
            tag !== vibebossDemoSubscribe &&
            tag !== vibebossDemoVersions &&
            tag !== vibebossDemoAdopt &&
            tag !== vibebossDemoAnnotate &&
            tag !== vibebossDemoArrange,
        ),
      );
      const handlers = group.toLayer({
        [vibebossDemoSubscribe]: rpc.subscribe,
        [vibebossDemoVersions]: rpc.versions,
        [vibebossDemoArrange]: rpc.arrange,
        [vibebossDemoAdopt]: (input) => rpc.adopt(input),
        [vibebossDemoAnnotate]: rpc.annotate,
      });
      const reader = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthFilesystemReadScope]))),
      );
      expect(
        yield* reader[vibebossDemoSubscribe]({ cwd: root, threadId: lead }).pipe(Stream.runHead),
      ).toMatchObject({ value: { versionCount: 1 } });
      expect(
        yield* reader[vibebossDemoVersions]({ threadId: lead, libraryRevision: 1 }),
      ).toMatchObject({
        libraryRevision: 1,
        versions: [{ id: result.versionId, title: "Worktree demo" }],
      });
      const request = {
        threadId: lead,
        expectedLayoutRevision: 1,
        slots: [null, result.versionId, null],
      } as const;
      expect(yield* Effect.flip(reader[vibebossDemoArrange](request))).toMatchObject({
        requiredPermission: AuthFilesystemWriteScope,
      });
      const writer = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthFilesystemWriteScope]))),
      );
      const feedback = { threadId: lead, versionId: result.versionId, requestId: "a" };
      expect(yield* Effect.flip(writer[vibebossDemoAdopt](feedback))).toMatchObject({
        requiredPermission: AuthOrchestrationOperateScope,
      });
      expect(
        yield* Effect.flip(
          reader[vibebossDemoAnnotate]({
            ...feedback,
            slot: 1,
            points: [{ x: 0, y: 100, text: "label" }],
          }),
        ),
      ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
      expect(actor.sent).toHaveLength(0);
      const placed = yield* writer[vibebossDemoArrange](request);
      expect(placed).toMatchObject({
        status: "applied",
        snapshot: { slots: [{ slot: 2, versionId: result.versionId }] },
      });
      expect(yield* fs.exists(path.join(root, ".vibeboss"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

// Exercise the actual tool schema and ownership checks with synthetic preferences.
const designServices = Layer.merge(demoTest, Layer.mock(SecretResolver.SecretResolver)({}));
const recallingDesign = Effect.gen(function* () {
  const panel = yield* designRound;
  const { db } = panel;
  const { stateDir: root } = yield* Config.deriveServerPaths(panel.root, undefined);
  const base = {
    scene: "ui" as const,
    title: "布局",
    want: "使用连续布局",
    avoid: "嵌套面板",
    recallWhen: "设计界面",
  };
  const general = yield* Store.create(db, base);
  const specific = yield* Store.create(db, {
    ...base,
    title: "原稿",
    want: "原文件修改",
    recallWhen: "改已有稿",
  });
  const conditional = yield* Store.create(db, {
    ...base,
    title: "配色",
    want: "用浅色",
    exception: "暗色页面",
  });
  const entries = yield* Store.entries(db);
  yield* backfillQuestions(db, () =>
    Effect.succeed(
      JSON.stringify({
        questions: entries.map((e) => ({
          id: e.id,
          question: "本轮设计页面吗？",
          generalUi: e.id !== specific.id,
        })),
      }),
    ),
  );
  const state = {
    db,
    entries,
    stop: yield* Deferred.make<void>(),
    resolver: yield* SecretResolver.SecretResolver,
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      tasteMemoryEnabled: true,
      judgeModel: {
        protocol: "systemone" as const,
        model: "test",
        baseUrl: "https://judge.test",
        apiKey: "mock-design-" + general.id,
      },
    },
  };
  Recall.activate(root, state);
  yield* Effect.addFinalizer(() => Effect.sync(() => Recall.deactivate(root)));
  yield* db`CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT,run_id TEXT,provider_thread_id TEXT,status TEXT,payload_json TEXT)`;
  yield* db`CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT,provider_thread_id TEXT,payload_json TEXT)`;
  yield* db`CREATE TABLE orchestration_v2_projection_turn_items (thread_id TEXT,provider_thread_id TEXT,turn_item_id TEXT,type TEXT,status TEXT,updated_at TEXT)`;
  const start = Effect.fn(function* (
    caller: ThreadId,
    text: string,
    ui: readonly [number, number],
    opts: {
      taskId?: string;
      direct?: boolean;
      specificHit?: boolean;
      conflict?: boolean;
      incomplete?: boolean;
    } = {},
  ) {
    const runId = RunId.make("run");
    const remoteId = "pt:" + caller;
    yield* db`DELETE FROM orchestration_v2_projection_runs WHERE thread_id=${caller}`;
    yield* db`DELETE FROM orchestration_v2_projection_provider_threads WHERE thread_id=${caller}`;
    yield* db`INSERT INTO orchestration_v2_projection_runs VALUES(${caller},${runId},${remoteId},'running','{"activeAttemptId":"current"}')`;
    yield* db`INSERT INTO orchestration_v2_projection_provider_threads VALUES(${caller},${remoteId},'{"nativeThreadRef":{"nativeId":"native"}}')`;
    let calls = 0;
    const mock: typeof fetch = async (url, init) => {
      const { questions } = (await new Request(url, init).json()) as {
        questions: Record<string, { instructions: string }>;
      };
      calls++;
      const ids = Object.keys(questions);
      const original = ids.includes("scene:ui");
      const reverse = ids.at(-1) === "scene:ui";
      if (reverse && opts.incomplete) return new Response(null, { status: 503 });
      if (!original) {
        expect(questions["conflict:" + general.id]?.instructions).toContain(general.avoid);
        expect(ids.filter((id) => id.startsWith("conflict:"))).toHaveLength(1);
      }
      return Response.json({
        answers: Object.fromEntries(
          ids.map((id) => [
            id,
            {
              type: "noul",
              noul:
                id === "scene:ui"
                  ? ui[reverse ? 1 : 0]
                  : (id === "entry:" + general.id && opts.direct) ||
                      (id === "entry:" + specific.id && opts.specificHit)
                    ? 1
                    : id === "conflict:" + general.id && opts.conflict
                      ? 1
                      : 0,
            },
          ]),
        ),
      });
    };
    const selection = yield* Recall.forTurn(
      state,
      caller,
      runId,
      text,
      Effect.succeed({
        currentEvent: opts.taskId ? "assignment" : "user",
        previousUser: null,
        previousAssistant: null,
        delegatedTasks: [],
        ...(opts.taskId ? { designAssignment: { parentId: lead, taskId: opts.taskId } } : {}),
        target: {
          attemptId: "current",
          providerThreadId: remoteId,
          nativeThreadId: "native",
          resetRunId: null,
          compactionId: null,
        },
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, mock));
    expect(calls).toBe(4);
    if (!selection) throw new Error("Missing selection");
    yield* selection.accepted;
    return selection;
  });
  return { ...panel, start, general, specific, conditional, base };
});

it.effect(
  "uses a bound first assignment and both UI scores, leaving cover artwork and narrow rules out",
  () =>
    Effect.gen(function* () {
      const { assign, start, db, general, specific, conditional } = yield* recallingDesign;
      const child = yield* assign("art", codex);
      const { task_id: taskId } = (yield* Slots.binding(db, child.id))!;
      for (const score of [0.2, 0.36]) {
        const header = yield* start(child.id, "设计活动头图", [score, score], { taskId });
        expect(header.note).toBe("");
        expect(yield* open(child)).not.toHaveProperty("tasteMemory");
      }
      expect((yield* start(child.id, "设计界面", [1, 0.79], { taskId })).note).toBe("");
      expect((yield* start(child.id, "设计界面", [1, 1], { taskId, incomplete: true })).note).toBe(
        "",
      );
      expect((yield* start(child.id, "设计界面", [1, 1], { taskId: "stale" })).note).toBe("");
      const screen = yield* start(child.id, "设计首页", [1, 0.8], { taskId });
      expect(screen.note).toContain(general.want);
      expect(screen.note).not.toContain(specific.want);
      expect(screen.note).not.toContain(conditional.want);
      expect(yield* open(child)).not.toHaveProperty("tasteMemory");
      expect(yield* db`SELECT entry_versions FROM vibeboss_taste_design_attempts`).toEqual([]);
      const [delivery] = yield* db<{
        selection_meta: string;
      }>`SELECT selection_meta FROM vibeboss_taste_runs`;
      expect(JSON.parse(delivery!.selection_meta).sources[general.id]).toEqual(["designMember"]);
      expect(JSON.stringify(yield* Store.list(db, true, true))).not.toContain("generalUi");
    }).pipe(Effect.scoped, Effect.provide(designServices)),
);

it.effect(
  "never supplements a proxy open or progress, but returns an own draft reminder once outside delivery counters",
  () =>
    Effect.gen(function* () {
      const { assign, db, asLead, start, general } = yield* recallingDesign;
      yield* start(lead, "画一个页面", [0.95, 0.99]);
      const before = yield* db`SELECT * FROM vibeboss_taste_runs`;
      const delegated = yield* open(asLead, { agent: "codex" });
      const waiting = yield* open(asLead, { waiting: true });
      const child = yield* assign("other", codex);
      const childDraft = yield* open(child);
      for (const draft of [delegated, waiting, childDraft]) {
        expect(draft).not.toHaveProperty("tasteMemory");
        const progress = yield* asLead.call(
          asLead.toolkit.handle("demo_progress", { draftId: draft.draftId, progress: 25 }),
        );
        expect(progress).toMatchObject({ progress: 25 });
        expect(progress).not.toHaveProperty("tasteMemory");
      }
      const own = yield* open(asLead);
      expect(own.tasteMemory).toContain(general.want);
      expect(yield* open(asLead)).not.toHaveProperty("tasteMemory");
      expect(
        yield* asLead.call(
          asLead.toolkit.handle("demo_progress", { draftId: own.draftId, progress: 10 }),
        ),
      ).not.toHaveProperty("tasteMemory");
      expect(yield* db`SELECT via FROM vibeboss_taste_design_attempts`).toEqual([
        { via: "demo_open" },
      ]);
      expect(yield* db`SELECT * FROM vibeboss_taste_runs`).toEqual(before);
      expect((yield* Store.get(db, general.id))?.weeklyHits).toHaveLength(0);
    }).pipe(Effect.scoped, Effect.provide(designServices)),
);

it.effect("only the owner's first progress can supplement a draft opened before the signal", () =>
  Effect.gen(function* () {
    const { db, asLead, start, general } = yield* recallingDesign;
    const draft = yield* open(asLead);
    const progress = () =>
      asLead.call(asLead.toolkit.handle("demo_progress", { draftId: draft.draftId, progress: 30 }));
    yield* start(lead, "改一个页面", [1, 1]);
    expect(yield* progress()).toMatchObject({ tasteMemory: expect.stringContaining(general.want) });
    yield* start(lead, "继续", [1, 1]);
    expect(yield* progress()).not.toHaveProperty("tasteMemory");
    expect(yield* db`SELECT via FROM vibeboss_taste_design_attempts`).toEqual([
      { via: "demo_progress" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(designServices)),
);

it.effect(
  "vetoes explicit conflicts for a design member and its tools even with a positive direct score",
  () =>
    Effect.gen(function* () {
      const { assign, start, db, asLead, general, specific } = yield* recallingDesign;
      const child = yield* assign("conflict", codex);
      const taskId = (yield* Slots.binding(db, child.id))!.task_id;
      for (const [message, conflict] of [
        ["卡片里需要另一层面板", true],
        ["这次必须用嵌套面板", false],
        ["这次不要使用连续布局", false],
        ["设置页只用嵌套面板", false],
        ["只做活动宣传头图，不设计界面", false],
        ["这次不要用连续布局", false],
      ] as const) {
        for (const direct of [false, true]) {
          const sel = yield* start(child.id, message, [1, 1], { taskId, direct, conflict });
          expect(sel.note).toBe("");
          expect(yield* open(child)).not.toHaveProperty("tasteMemory");
        }
        yield* start(lead, message, [1, 1], { conflict });
        expect(yield* open(asLead)).not.toHaveProperty("tasteMemory");
      }
      const aligned = yield* start(child.id, "这次不要用嵌套面板", [1, 1], { taskId });
      expect(aligned.note).toBe("");
      const narrow = yield* start(child.id, "改一下设置页", [1, 1], { taskId, specificHit: true });
      expect(narrow.note).toContain(specific.want);
      expect(narrow.note).not.toContain(general.want);
      yield* start(lead, "改一下设置页", [1, 1], { specificHit: true });
      expect(yield* open(asLead)).not.toHaveProperty("tasteMemory");
      expect(yield* db`SELECT 1 FROM vibeboss_taste_design_attempts`).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(designServices)),
);

it.effect(
  "rechecks the accepted attempt, remaining budget, current version and enable cycle before supplementing",
  () =>
    Effect.gen(function* () {
      const { start, asLead, general, root, db, base } = yield* recallingDesign;
      const select = () => start(lead, "画设置页面", [1, 1]);
      const noNote = () =>
        open(asLead).pipe(Effect.map((draft) => expect(draft).not.toHaveProperty("tasteMemory")));
      const initial = yield* select();
      yield* initial.dropped;
      yield* noNote();
      yield* select();
      yield* db`UPDATE orchestration_v2_projection_runs SET payload_json='{"activeAttemptId":"new"}'`;
      yield* noNote();
      yield* select();
      yield* db`UPDATE vibeboss_taste_runs SET selection_meta=json_set(selection_meta,'$.noteChars',1999)`;
      yield* noNote();
      yield* select();
      yield* db`INSERT INTO orchestration_v2_projection_turn_items VALUES(${lead},${"pt:" + lead},'c','compaction','completed','2026-01-01')`;
      yield* noNote();
      yield* db`DELETE FROM orchestration_v2_projection_turn_items`;
      yield* select();
      yield* Store.change(db, {
        id: general.id,
        expectedVersion: general.version,
        fields: { ...base, title: "手改" },
      });
      yield* noNote();
      Recall.stopCycle((yield* Config.deriveServerPaths(root, undefined)).stateDir);
      yield* noNote();
      expect(yield* db`SELECT 1 FROM vibeboss_taste_design_attempts`).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(designServices)),
);

it.effect(
  "queues adoption changes and annotations on the owning lead once, including after reload",
  () =>
    Effect.gen(function* () {
      const { asLead, assign, fs, panel } = yield* designRound;
      const versions: string[] = [];
      for (const id of ["first", "second"]) {
        const author = yield* assign(id, codex);
        yield* fs.writeFileString((yield* open(author)).page, id);
        versions.push((yield* submit(author)).versionId);
      }
      const rpc = yield* asLead.rpc;
      const chosen = {
        threadId: lead,
        versionId: versions[1]!,
        requestId: "choose",
        text: "保留原配色",
      };
      const again = { ...chosen, versionId: versions[0]!, requestId: "change", text: "" };
      yield* Effect.all([rpc.adopt(chosen), rpc.adopt(chosen)], { concurrency: 2 });
      const result = yield* rpc.adopt(again);
      expect(result.adoptions).toMatchObject([
        {
          versionId: chosen.versionId,
          text: chosen.text,
          slot: 2,
          rejectedVersionIds: [again.versionId],
        },
        { versionId: again.versionId, text: "", slot: 1, rejectedVersionIds: [chosen.versionId] },
      ]);
      const reloaded = yield* asLead.rpc;
      expect((yield* reloaded.adopt(chosen)).adoptions).toEqual(result.adoptions);
      const screenshot = {
        type: "image" as const,
        id: createAttachmentId(lead)!,
        mimeType: "image/png",
        sizeBytes: 37,
        name: "demo.png",
      };
      const points = [
        { x: 23.5, y: 91, text: "靠左" },
        { x: 0, y: 100, text: "放大" },
      ];
      const annotation = {
        threadId: lead,
        versionId: chosen.versionId,
        slot: 2 as const,
        points,
        screenshot,
        requestId: "mark",
      };
      yield* reloaded.annotate(annotation);
      expect((yield* rpc.annotate(annotation)).annotations).toMatchObject([
        { versionId: chosen.versionId, points, count: 2 },
      ]);
      expect(asLead.sent).toHaveLength(3);
      for (const input of asLead.sent)
        expect(input).toMatchObject({ threadId: lead, mode: "queue", projectId });
      for (const text of [
        chosen.text,
        "第 2 格",
        "codex",
        "第 2 稿",
        "v1",
        demoVersionPagePath(lead, chosen.versionId),
        "第 1 稿 v1",
      ])
        expect(asLead.sent[0]!.text).toContain(text);
      expect(asLead.sent[1]!.text).toContain("改为采用");
      expect(asLead.sent[2]!.attachments).toEqual([screenshot]);
      expect(asLead.sent[2]!.text).toContain("第 2 格");
      expect(asLead.sent[2]!.text.split("\n").slice(-2)).toEqual([
        "1. 位置 23.5%, 91%：靠左",
        "2. 位置 0%, 100%：放大",
      ]);
      const missing = yield* Effect.flip(
        rpc.adopt({ ...chosen, threadId: ThreadId.make("unknown") }),
      );
      expect(missing.detail).toContain("找不到");
      yield* Effect.flip(
        rpc.annotate({
          ...annotation,
          requestId: "bad",
          screenshot: { ...screenshot, id: createAttachmentId(member)! },
        }),
      );
      expect((yield* Library.load(panel)).annotations).toHaveLength(1);
      expect(asLead.sent).toHaveLength(3);

      const target = {
        tag: "li",
        text: "Fdesign-demo",
        selector: "li:nth-of-type(1)",
        offset: { x: 0.5, y: 0.5 },
        scroll: { x: 0, y: 0 },
      };
      const pointed = [
        { x: 30, y: 22, text: "字再大一点", target },
        {
          x: 60,
          y: 80,
          text: "换一张",
          target: {
            ...target,
            tag: "div",
            text: "",
            selector: "#list > div",
            scroll: { x: 0, y: 640.4 },
            areaScroll: { x: 0, y: 32 },
          },
        },
      ];
      // A fresh upload belongs to no thread; sending files it under the draft's.
      const upload = createPendingAttachmentId();
      const { attachmentsDir } = yield* asLead.config;
      yield* fs.writeFile(`${attachmentsDir}/${upload}.png`, new Uint8Array(37));
      const noted = yield* rpc.annotate({
        ...annotation,
        requestId: "pointed",
        points: pointed,
        screenshot: { ...screenshot, id: upload },
      });
      expect(noted.annotations?.at(-1)?.points).toEqual(pointed);
      const message = asLead.sent.at(-1)!;
      expect(message.text.split("\n").slice(-2)).toEqual([
        "1. 「Fdesign-demo」这一行（li:nth-of-type(1)），位置 30%, 22%：字再大一点",
        "2. 这一处（#list > div），位置 60%, 80%（页面已下滚 640px，所在区域已下滚 32px）：换一张",
      ]);
      const [filed] = message.attachments;
      expect(parseThreadSegmentFromAttachmentId(filed!.id)).toBe(
        parseThreadSegmentFromAttachmentId(screenshot.id),
      );
      expect(yield* fs.exists(`${attachmentsDir}/${filed!.id}.png`)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

const cardRound = Effect.gen(function* () {
  const round = yield* designRound;
  const { asLead, fs, panel } = round;
  const store = yield* CardStore.make;
  const messages: CardActions.Message[] = [];
  const stopped: string[] = [];
  const demo = yield* asLead.rpc;
  const io: CardActions.Ports = {
    environmentId: EnvironmentId.make("local"),
    projects: Effect.succeed([]),
    superThread: Effect.succeed(null),
    origin: () => Effect.succeed({ messages: [] }),
    prepare: () => Effect.die("unexpected dispatch"),
    record: () => Effect.void,
    send: (message) =>
      Effect.sync(() => {
        messages.push(message);
      }),
    stop: (_card, tasks, interrupt) =>
      Effect.sync(() => {
        stopped.push(...tasks, ...(interrupt ? ["lead"] : []));
      }),
    versions: (threadId, cardId) =>
      demo
        .versionsForCard(threadId, cardId)
        .pipe(Effect.mapError((e) => CardActions.error("unavailable", e.detail))),
  };
  const ops = yield* CardActions.make(store, io);
  const api = CardTools.make(store, ops, io);
  const rpc = yield* asLead.withCards(ops.adopt);
  const create = (id: string) =>
    store.create({
      id,
      projectId,
      leadThreadId: lead,
      projectTitle: "Test",
      title: "Design",
      description: "Compare drafts",
      kind: "feature",
      size: "medium",
      origin: "superAgent",
      stage: "active",
    });
  const ask = (card: string) =>
    api.update(
      { threadId: lead, projectId, role: "lead", title: "Lead" },
      { card, ask: { gate: "pick", question: "选哪一稿？" } },
    );
  const publish = Effect.fn(function* (actor: Actor) {
    const draft = yield* open(actor);
    yield* fs.writeFileString(draft.page, "<title>Same title</title>");
    const version = yield* submit(actor, { draftId: draft.draftId });
    return yield* Library.readMeta(panel, version.versionId);
  });
  return { ...round, store, rpc, create, ask, publish, messages, stopped, io };
});

it.effect("card drafts use the member binding or one lead card and keep it only while open", () =>
  Effect.gen(function* () {
    const { create, assign, asLead, publish, store } = yield* cardRound;
    yield* create("a");
    expect((yield* publish(asLead)).taskCardId).toBe("a");
    yield* create("b");
    const member = yield* assign("bound", codex);
    const task = yield* assign("task", codex);
    yield* store.change({ kind: "bind", input: { id: "b" } }, (s) => ({
      ...s,
      roles: [
        { name: "design", threadId: member.id, taskId: "another-run", state: "running" },
        { name: "design", taskId: task.demoDraft.draftId, state: "running" },
      ],
    }));
    expect((yield* publish(member)).taskCardId).toBe("b");
    expect((yield* publish(task)).taskCardId).toBe("b");
    expect((yield* publish(yield* assign("ambiguous", codex))).taskCardId).toBeUndefined();
    expect((yield* publish(asLead)).taskCardId).toBe("a");
    yield* store.change({ kind: "close", input: { id: "a" } }, (s) => ({ ...s, stage: "done" }));
    expect((yield* publish(asLead)).taskCardId).toBe("b");
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "card drafts claim only displayed versions in slot order and never mix another card",
  () =>
    Effect.gen(function* () {
      const { create, assign, publish, store, ask, panel } = yield* cardRound;
      const early = yield* assign("early", codex);
      const hidden = yield* publish(early);
      const old = yield* publish(early);
      const second = yield* publish(yield* assign("second", gemini));
      const first = yield* publish(early);
      yield* create("other");
      const other = yield* publish(yield* assign("other", codex));
      yield* create("a");
      yield* Library.arrange(panel, {
        threadId: lead,
        expectedLayoutRevision: (yield* Library.load(panel)).layoutRevision,
        slots: [old.id, second.id, other.id],
        extraSlots: [first.id],
      });
      yield* ask("a");
      expect((yield* store.get("a")).ask?.demoVersions).toEqual([
        { threadId: lead, versionId: second.id, label: "第 2 稿", draftNumber: 2 },
        { threadId: lead, versionId: first.id, label: "第 1 稿", draftNumber: 1 },
      ]);
      expect((yield* Library.readMeta(panel, first.id)).taskCardId).toBe("a");
      expect((yield* Library.readMeta(panel, old.id)).taskCardId).toBeUndefined();
      expect((yield* Library.readMeta(panel, hidden.id)).taskCardId).toBeUndefined();
      expect((yield* Library.readMeta(panel, other.id)).taskCardId).toBe("other");
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "card drafts answer once, stop only rejected running designers and preserve a merge question on repick",
  () =>
    Effect.gen(function* () {
      const { create, assign, asLead, rpc, publish, store, ask, messages, stopped } =
        yield* cardRound;
      yield* create("a");
      const authors = yield* Effect.forEach(["one", "two", "three"], (name) => assign(name, codex));
      yield* store.change({ kind: "bind", input: { id: "a" } }, (s) => ({
        ...s,
        roles: [
          ...authors.map((a, i) => ({
            name: "design",
            threadId: a.id,
            taskId: a.demoDraft.draftId,
            state: i === 2 ? ("done" as const) : ("running" as const),
          })),
          { name: "qa", taskId: "qa", state: "running" },
        ],
      }));
      const drafts = yield* Effect.forEach(authors, (author) => publish(author));
      yield* ask("a");
      const chosen = {
        threadId: lead,
        versionId: drafts[0]!.id,
        requestId: "choose",
        text: "保留原配色",
      };
      yield* rpc.adopt(chosen);
      const first = yield* store.get("a");
      expect(first).toMatchObject({
        stage: "active",
        ask: null,
        picks: [{ versionId: chosen.versionId, chosen: "第 1 稿" }],
      });
      expect(first.roles).toMatchObject([
        { state: "running" },
        { state: "stopped", notPicked: true },
        { state: "done", notPicked: true },
        { state: "running" },
      ]);
      expect(first.roles[0]?.notPicked).toBeUndefined();
      expect(first.roles[3]?.notPicked).toBeUndefined();
      expect(stopped).toEqual([authors[1]!.demoDraft.draftId]);
      yield* rpc.adopt(chosen);
      expect(yield* store.get("a")).toEqual(first);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.threadId).toBe(lead);
      expect(messages[0]?.text).toContain(chosen.text);
      const waiting = yield* store.change({ kind: "merge", input: { id: "a" } }, (s) => ({
        ...s,
        stage: "waiting",
        ask: {
          id: "merge",
          gate: "merge",
          question: "是否合并？",
          askedAt: s.updatedAt,
          options: [],
        },
      }));
      const change = { ...chosen, versionId: drafts[1]!.id, requestId: "change" };
      yield* rpc.adopt(change);
      const second = yield* store.get("a");
      expect(second.ask).toEqual(waiting.ask);
      expect(second.grants).toEqual(waiting.grants);
      expect(second.stage).toBe(waiting.stage);
      expect(second.picks.at(-1)).toMatchObject({ versionId: change.versionId, chosen: "第 2 稿" });
      expect(second.roles[1]?.notPicked).toBeUndefined();
      expect(second.roles[1]?.state).toBe("stopped");
      expect(second.roles[0]).toMatchObject({ state: "stopped", notPicked: true });
      expect(stopped).toEqual([authors[1]!.demoDraft.draftId, authors[0]!.demoDraft.draftId]);
      expect(messages).toHaveLength(2);
      expect(messages[1]?.text).toContain("改为采用第 2 稿");
      expect(asLead.sent).toHaveLength(0);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("card drafts leave unrelated work running for an ordinary adoption", () =>
  Effect.gen(function* () {
    const { assign, publish, rpc, asLead, messages, stopped } = yield* cardRound;
    const first = yield* publish(yield* assign("one", codex));
    yield* publish(yield* assign("two", gemini));
    yield* rpc.adopt({ threadId: lead, versionId: first.id, requestId: "plain" });
    expect(messages).toHaveLength(0);
    expect(stopped).toHaveLength(0);
    expect(asLead.sent).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("card drafts still record the choice if stopping fails and no question is pending", () =>
  Effect.gen(function* () {
    const { create, assign, publish, store, asLead, io, messages } = yield* cardRound;
    yield* create("a");
    const chosen = yield* publish(asLead);
    const other = yield* assign("other", codex);
    yield* publish(other);
    const before = yield* store.change({ kind: "bind", input: { id: "a" } }, (s) => ({
      ...s,
      stage: "waiting",
      roles: [{ name: "design", taskId: other.demoDraft.draftId, state: "running" }],
    }));
    const ops = yield* CardActions.make(store, {
      ...io,
      stop: () => Effect.fail(CardActions.error("unreachable", "offline")),
    });
    const rpc = yield* asLead.withCards(ops.adopt);
    const request = { threadId: lead, versionId: chosen.id, requestId: "choose" };
    yield* rpc.adopt(request);
    yield* rpc.adopt(request);
    const after = yield* store.get("a");
    expect(after.stage).toBe(before.stage);
    expect(after.grants).toEqual(before.grants);
    expect(after.picks).toMatchObject([{ versionId: chosen.id }]);
    expect(after.roles[0]?.notPicked).toBe(true);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toContain("改为采用第 1 稿");
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);
