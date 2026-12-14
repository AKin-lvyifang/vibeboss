import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  demoPagePath,
  demoStatusPath,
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
import * as PlatformError from "effect/PlatformError";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as DemoDelegation from "../../../vibeboss/DemoDelegation.ts";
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

const callAs = (workspaceRoot: string, caller: OrchestrationV2ThreadShell) => {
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
            : (shells.find((candidate) => candidate.id === threadId) ?? null),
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
    })),
  );
};

it.effect("keeps the original author when another agent updates or replaces the page", () =>
  Effect.gen(function* () {
    yield* ensureVibeBossSchema();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "vibeboss-demo-" });
    const status = (slot: number) =>
      fs
        .readFileString(path.join(root, ".vibeboss/demo/thread_lead", String(slot), "status.json"))
        .pipe(Effect.map((text) => JSON.parse(text) as Record<string, unknown>));

    const asMember = yield* callAs(root, shells[1]!);
    const asLead = yield* callAs(root, shells[0]!);

    const opened = yield* asMember.call(asMember.toolkit.handle("demo_open", {}));
    if (opened === undefined || !("page" in opened)) throw new Error("demo_open failed");
    expect(yield* status(opened.slot)).toEqual({
      agent: "antigravity",
      progress: 0,
      revision: expect.any(String),
    });

    yield* asLead.call(asLead.toolkit.handle("demo_progress", { slot: opened.slot, progress: 40 }));
    expect(yield* status(opened.slot)).toEqual({ agent: "antigravity", progress: 40 });

    yield* fs.writeFileString(
      opened.page,
      "<html><head><title>\n  今天 &amp; 总览（定稿 v2）\n</title></head></html>",
    );
    yield* asLead.call(asLead.toolkit.handle("demo_submit", { slot: opened.slot }));
    const submitted = yield* status(opened.slot);
    expect(submitted).toEqual({
      agent: "antigravity",
      progress: 100,
      title: "今天 & 总览（定稿 v2）",
      revision: expect.any(String),
    });

    yield* fs.writeFileString(opened.page, "<html><body>新的演示</body></html>");
    yield* asLead.call(asLead.toolkit.handle("demo_submit", { slot: opened.slot }));
    const replaced = yield* status(opened.slot);
    expect(replaced).toEqual({ agent: "antigravity", progress: 100, revision: expect.any(String) });
    expect(replaced.revision).not.toBe(submitted.revision);

    const asDoubao = yield* callAs(root, shells[2]!);
    yield* asDoubao.call(
      asDoubao.toolkit.handle("demo_progress", { slot: opened.slot, progress: 50 }),
    );
    expect(yield* status(opened.slot)).toEqual({ agent: "antigravity", progress: 50 });

    const reserved = yield* asLead.call(
      asLead.toolkit.handle("demo_open", { agent: "antigravity", waiting: true }),
    );
    if (reserved === undefined || !("slot" in reserved)) throw new Error("demo_open failed");
    expect(yield* status(reserved.slot)).toEqual({
      agent: "antigravity",
      reservedFor: "antigravity",
      progress: 0,
      waiting: true,
      revision: expect.any(String),
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" })),
    ),
  ),
);

const demoTest = Layer.merge(NodeServices.layer, NodeSqliteClient.layer({ filename: ":memory:" }));
const designRound = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const asLead = yield* callAs(root, shells[0]!);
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
    const actor = yield* callAs(root, { ...child, worktreePath: cwd });
    return { ...actor, demo: demo.receipt({}).demo, cwd, id: child.id };
  });
  const status = (slot: number) =>
    fs
      .readFileString(path.join(root, demoStatusPath(lead, slot)))
      .pipe(Effect.map((text) => JSON.parse(text) as Record<string, unknown>));
  const page = (slot: number) => path.join(root, demoPagePath(lead, slot));
  return { root, fs, path, asLead, assign, status, page };
});

it.effect("keeps the reserved author after the parent reports progress and submits", () =>
  Effect.gen(function* () {
    const { fs, asLead, assign, status, page } = yield* designRound;
    yield* assign("reserved", gemini);
    const original = yield* status(1);
    expect(original.taskId).toBeDefined();
    yield* asLead.call(asLead.toolkit.handle("demo_progress", { slot: 1, progress: 40 }));
    const progress = yield* status(1);
    yield* fs.writeFileString(page(1), "<title>Updated</title>");
    yield* asLead.call(asLead.toolkit.handle("demo_submit", { slot: 1 }));
    const submitted = yield* status(1);
    expect([progress.agent, submitted.agent]).toEqual(["antigravity", "antigravity"]);
    expect(submitted).toMatchObject({
      taskId: original.taskId,
      roundId: original.roundId,
      title: "Updated",
    });
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect("lets a design task claim the second pre-opened slot in a full round and submit", () =>
  Effect.gen(function* () {
    const { fs, path, asLead, assign, status, page } = yield* designRound;
    for (const options of [{ newRound: true }, { agent: "codex" }, { agent: "agy" }]) {
      yield* asLead.call(asLead.toolkit.handle("demo_open", options));
    }
    const child = yield* assign("design", codex);
    expect(child.demo).toBe("reserved");
    const opened = yield* child.call(child.toolkit.handle("demo_open", {}));
    if (!opened || !("page" in opened)) throw new Error("Missing reserved page");
    expect(opened.slot).toBe(2);
    expect(
      yield* child.call(child.toolkit.handle("demo_progress", { slot: 2, progress: 50 })),
    ).toEqual({ slot: 2, progress: 50 });
    const dir = path.dirname(opened.page);
    expect(dir.startsWith(child.cwd + path.sep)).toBe(true);
    yield* fs.makeDirectory(path.join(dir, "assets"), { recursive: true });
    yield* fs.writeFileString(opened.page, "<title>Member</title>");
    yield* fs.writeFileString(path.join(dir, "assets/a.png"), "image");
    yield* fs.writeFileString(path.join(dir, "other.html"), "next page");
    const submit = () => child.call(child.toolkit.handle("demo_submit", { slot: 2 }));
    expect(yield* submit()).toEqual({ slot: 2, page: page(2) });
    expect(yield* status(2)).toMatchObject({ agent: "codex", progress: 100, title: "Member" });
    const target = path.dirname(page(2));
    expect(yield* fs.readFileString(path.join(target, "assets/a.png"))).toBe("image");
    expect(yield* fs.readFileString(path.join(target, "other.html"))).toBe("next page");
    yield* fs.remove(path.join(dir, "other.html"));
    expect(yield* submit()).toEqual({ slot: 2, page: page(2) });
    expect(yield* fs.exists(path.join(target, "other.html"))).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect(
  "marks an empty slot failed after partial auto-submit and lets the parent or owner retry",
  () =>
    Effect.gen(function* () {
      const { fs, path, asLead, assign, status, page } = yield* designRound;
      const db = yield* SqlClient.SqlClient;
      for (const retryBy of ["parent", "owner"] as const) {
        yield* asLead.call(
          asLead.toolkit.handle("demo_open", { newRound: true, agent: "codex", waiting: true }),
        );
        const owner = yield* assign(retryBy, codex);
        const task = yield* Slots.binding(db, owner.id);
        if (!task) throw new Error("Missing reservation");
        const entry = path.join(owner.cwd, Slots.outputFile(task.task_id, path.sep));
        yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
        yield* fs.writeFileString(entry, "original");
        yield* fs.writeFileString(path.join(path.dirname(entry), "asset.png"), "image");
        const before = yield* status(1);
        let copies = 0;
        const partial = FileSystem.make({
          ...fs,
          copyFile: (from, to) =>
            ++copies === 2
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "copyFile",
                  }),
                )
              : fs.copyFile(from, to),
        });
        yield* settle(db, task, "completed", owner.cwd).pipe(
          Effect.provideService(FileSystem.FileSystem, partial),
        );
        expect(copies).toBe(2);
        expect(yield* status(1)).toEqual({ ...before, failed: true, waiting: false });
        const slot = path.dirname(page(1));
        expect(yield* fs.readDirectory(slot)).toEqual(["status.json"]);
        expect(yield* fs.readDirectory(path.dirname(slot))).toEqual(["1"]);
        expect(yield* owner.call(owner.toolkit.handle("demo_open", {}))).toMatchObject({
          code: "invalid_request",
        });
        expect(
          yield* owner.call(owner.toolkit.handle("demo_progress", { slot: 1, progress: 5 })),
        ).toMatchObject({ code: "invalid_request" });
        const actor = retryBy === "parent" ? asLead : owner;
        yield* fs.writeFileString(retryBy === "parent" ? page(1) : entry, "repaired");
        expect(yield* actor.call(actor.toolkit.handle("demo_submit", { slot: 1 }))).toEqual({
          slot: 1,
          page: page(1),
        });
        const repaired = yield* status(1);
        expect(repaired).toMatchObject({ agent: "codex", progress: 100 });
        expect(repaired.failed).toBeUndefined();
        expect((yield* Slots.binding(db, owner.id))?.state).toBe("submitted");
        expect(yield* fs.readFileString(page(1))).toBe("repaired");
        if (retryBy === "owner")
          expect(yield* fs.readFileString(path.join(slot, "asset.png"))).toBe("image");
      }
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

const settledRound = Effect.fn(function* (state: "submitted" | "submit_failed") {
  const round = yield* designRound;
  const { fs, path, assign } = round;
  const db = yield* SqlClient.SqlClient;
  const owner = yield* assign("initial", codex);
  const task = yield* Slots.binding(db, owner.id);
  if (!task) throw new Error("Missing reservation");
  const entry = path.join(owner.cwd, Slots.outputFile(task.task_id, path.sep));
  yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
  if (state === "submitted") yield* fs.writeFileString(entry, "first");
  yield* settle(db, task, "completed", owner.cwd);
  expect((yield* Slots.binding(db, owner.id))?.state).toBe(state);
  return { ...round, db, owner, task, entry };
});

it.effect.each(["parent", "owner"] as const)(
  "restores the reservation when the %s retries after the parent reports progress",
  (by) =>
    Effect.gen(function* () {
      const { fs, asLead, status, page, db, owner, entry } = yield* settledRound("submit_failed");
      expect((yield* status(1)).failed).toBe(true);
      yield* asLead.call(asLead.toolkit.handle("demo_progress", { slot: 1, progress: 24 }));
      const progress = yield* status(1);
      expect(progress.progress).toBe(24);
      expect(progress.failed).toBeUndefined();
      const actor = by === "parent" ? asLead : owner;
      yield* fs.writeFileString(by === "parent" ? page(1) : entry, "repaired");
      expect(yield* actor.call(actor.toolkit.handle("demo_submit", { slot: 1 }))).toEqual({
        slot: 1,
        page: page(1),
      });
      expect(yield* fs.readFileString(page(1))).toBe("repaired");
      expect(yield* status(1)).toMatchObject({ agent: "codex", progress: 100 });
      expect((yield* Slots.binding(db, owner.id))?.state).toBe("submitted");
      expect(yield* owner.call(owner.toolkit.handle("demo_open", {}))).toEqual({
        slot: 1,
        page: entry,
      });
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

it.effect.each(["submitted", "submit_failed"] as const)(
  "allows a follow-up task in the same member thread to resubmit a %s slot but rejects another thread",
  (state) =>
    Effect.gen(function* () {
      const { root, fs, db, owner, task, entry, page, status } = yield* settledRound(state);
      const run = {
        id: derive.run({ threadId: owner.id, ordinal: 2 }),
        threadId: owner.id,
        delegatedTaskId: derive.delegatedTaskNode({ commandId: CommandId.make("follow-up") }),
      };
      expect(run.delegatedTaskId).not.toBe(task.task_id);
      yield* db`CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT, payload_json TEXT)`;
      yield* db`INSERT INTO orchestration_v2_projection_runs VALUES (${run.id}, ${owner.id}, ${JSON.stringify(run)})`;
      const followUp = yield* callAs(root, {
        ...shell(owner.id, codex, lead),
        activeRunId: run.id,
        worktreePath: owner.cwd,
      });
      const other = yield* callAs(root, { ...shell(member, codex, lead), worktreePath: owner.cwd });
      yield* fs.writeFileString(entry, "revision");
      expect(yield* other.call(other.toolkit.handle("demo_submit", { slot: 1 }))).toMatchObject({
        code: "invalid_request",
      });
      expect(yield* followUp.call(followUp.toolkit.handle("demo_submit", { slot: 1 }))).toEqual({
        slot: 1,
        page: page(1),
      });
      expect(yield* fs.readFileString(page(1))).toBe("revision");
      expect(yield* status(1)).toMatchObject({
        agent: "codex",
        progress: 100,
        roundId: task.round_id,
      });
      expect((yield* Slots.binding(db, owner.id))?.state).toBe("submitted");
    }).pipe(Effect.scoped, Effect.provide(demoTest)),
);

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

it.effect("gives a full task ordinary access only to unbound slots", () =>
  Effect.gen(function* () {
    const { fs, asLead, assign, status, page } = yield* designRound;
    const owner = yield* assign("owner", gemini);
    yield* asLead.call(asLead.toolkit.handle("demo_open", {}));
    yield* asLead.call(asLead.toolkit.handle("demo_open", { agent: "codex-extra" }));
    const child = yield* assign("full", codex);
    expect(child.demo).toBe("full");
    expect(yield* child.call(child.toolkit.handle("demo_open", {}))).toMatchObject({
      message: "This round already holds 3 demos.",
    });
    expect(yield* child.call(child.toolkit.handle("demo_open", { newRound: true }))).toMatchObject({
      message: "Only the parent can start a new demo round.",
    });
    expect(
      yield* child.call(child.toolkit.handle("demo_progress", { slot: 1, progress: 10 })),
    ).toMatchObject({ code: "invalid_request" });
    yield* fs.writeFileString(page(1), "private draft");
    expect(yield* child.call(child.toolkit.handle("demo_submit", { slot: 1 }))).toMatchObject({
      code: "invalid_request",
    });
    expect((yield* status(1)).progress).toBe(0);
    yield* fs.writeFileString(page(2), "<title>Unbound</title>");
    expect(yield* owner.call(owner.toolkit.handle("demo_submit", { slot: 2 }))).toMatchObject({
      code: "invalid_request",
    });
    expect(
      yield* child.call(child.toolkit.handle("demo_progress", { slot: 2, progress: 30 })),
    ).toEqual({ slot: 2, progress: 30 });
    expect(yield* child.call(child.toolkit.handle("demo_submit", { slot: 2 }))).toEqual({
      slot: 2,
      page: page(2),
    });
    expect(yield* status(2)).toMatchObject({ agent: "claudeAgent", title: "Unbound" });
  }).pipe(Effect.scoped, Effect.provide(demoTest)),
);
