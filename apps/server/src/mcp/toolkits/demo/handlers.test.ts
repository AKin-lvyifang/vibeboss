import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type Project as ProjectRecord,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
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
        Effect.succeed(shells.find((candidate) => candidate.id === threadId) ?? null),
    }),
    Layer.mock(Project.ProjectService)({
      getById: () => Effect.succeedSome({ workspaceRoot } as unknown as ProjectRecord),
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed([
        provider(claude, "claudeAgent", "Claude"),
        provider(gemini, "antigravity", "Antigravity"),
        provider(doubao, "acpRegistry", "Doubao Work"),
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

it.effect("signs a demo with whoever last worked on it, and shows its page title", () =>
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
    expect(yield* status(opened.slot)).toEqual({ agent: "claudeAgent", progress: 40 });

    yield* fs.writeFileString(
      opened.page,
      "<html><head><title>\n  今天 &amp; 总览（定稿 v2）\n</title></head></html>",
    );
    yield* asLead.call(asLead.toolkit.handle("demo_submit", { slot: opened.slot }));
    const submitted = yield* status(opened.slot);
    expect(submitted).toEqual({
      agent: "claudeAgent",
      progress: 100,
      title: "今天 & 总览（定稿 v2）",
      revision: expect.any(String),
    });

    yield* fs.writeFileString(opened.page, "<html><body>新的演示</body></html>");
    yield* asLead.call(asLead.toolkit.handle("demo_submit", { slot: opened.slot }));
    const replaced = yield* status(opened.slot);
    expect(replaced).toEqual({ agent: "claudeAgent", progress: 100, revision: expect.any(String) });
    expect(replaced.revision).not.toBe(submitted.revision);

    const asDoubao = yield* callAs(root, shells[2]!);
    yield* asDoubao.call(
      asDoubao.toolkit.handle("demo_progress", { slot: opened.slot, progress: 50 }),
    );
    expect(yield* status(opened.slot)).toEqual({ agent: "Doubao Work", progress: 50 });

    const reserved = yield* asLead.call(
      asLead.toolkit.handle("demo_open", { agent: "antigravity", waiting: true }),
    );
    if (reserved === undefined || !("slot" in reserved)) throw new Error("demo_open failed");
    expect(yield* status(reserved.slot)).toEqual({
      agent: "antigravity",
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
