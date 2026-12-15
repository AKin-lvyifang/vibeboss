import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  CommandId,
  WS_METHODS,
  WsRpcGroup,
  demoVersionPagePath,
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type Project as ProjectRecord,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as RpcAuthorization from "../../../auth/RpcAuthorization.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as DemoDelegation from "../../../vibeboss/DemoDelegation.ts";
import * as DemoStatus from "../../../vibeboss/VibeBossDemoStatus.ts";
import * as Library from "../../../vibeboss/DemoLibrary.ts";
import * as Slots from "../../../vibeboss/DemoSlots.ts";
import { settle } from "../../../vibeboss/DemoWorker.ts";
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
  const dependencies = Layer.mergeAll(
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
      rpc: DemoStatus.make.pipe(Effect.provide(dependencies)),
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
      expect(first).toMatchObject({ slot: 1, seq: 1, draftPage: opened.page });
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
      ).toEqual({ slot: null, progress: 20 });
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
      const revised = yield* submit(followUp, { slot: 1 });
      expect(revised).toMatchObject({ slot: 1, seq: 2 });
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
      expect(yield* submit(other, { slot: 1 })).toMatchObject({ slot: 2, seq: 1 });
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
      for (const id of ["one", "two", "three"]) {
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
        libraryRevision: 5,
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
        libraryRevision: 6,
      });
      expect(yield* Library.versions(panel)).toHaveLength(6);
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
        slot: 1,
        seq: 1,
      });
      for (const slot of [1, 2])
        expect(yield* asLead.call(asLead.toolkit.handle("demo_submit", { slot }))).toMatchObject({
          code: "invalid_request",
        });
      const newDraft = yield* open(other);
      yield* fs.writeFileString(newDraft.page, "another");
      expect(yield* submit(other, { draftId: newDraft.draftId })).toMatchObject({
        slot: 2,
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
      const { vibebossDemoSubscribe, vibebossDemoVersions, vibebossDemoArrange } = WS_METHODS;
      type DemoMethod =
        | typeof vibebossDemoSubscribe
        | typeof vibebossDemoVersions
        | typeof vibebossDemoArrange;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (tag): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, DemoMethod> =>
            tag !== vibebossDemoSubscribe &&
            tag !== vibebossDemoVersions &&
            tag !== vibebossDemoArrange,
        ),
      );
      const handlers = group.toLayer({
        [vibebossDemoSubscribe]: rpc.subscribe,
        [vibebossDemoVersions]: rpc.versions,
        [vibebossDemoArrange]: rpc.arrange,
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
      const placed = yield* writer[vibebossDemoArrange](request);
      expect(placed).toMatchObject({
        status: "applied",
        snapshot: { slots: [{ slot: 2, versionId: result.versionId }] },
      });
      expect(yield* fs.exists(path.join(root, ".vibeboss"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);
