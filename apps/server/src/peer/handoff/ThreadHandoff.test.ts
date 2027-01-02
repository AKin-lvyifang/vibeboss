import * as NodeZlib from "node:zlib";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { createAttachmentId, resolveAttachmentPath } from "../../attachmentStore.ts";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import {
  linkOriginIsFenced,
  OrchestrationV2TurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { Project } from "@t3tools/contracts/project";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../../testkit/CapturingCodexAdapter.ts";
import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as AssetSigner from "../../assets/AssetSigner.ts";
import { ATTACHMENT_UPLOAD_ROUTE_PREFIX } from "../../assets/AttachmentUpload.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerHttp from "../../http.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadImportService from "../../orchestration-v2/ThreadImportService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { WrapFetch } from "../../vibeboss/PeerHttpClient.ts";
import { MEMORY_FOLDER } from "../../vibeboss/ProjectMemory.ts";
import { VIBEBOSS_THREAD_HANDOFF } from "../../vibeboss/ThreadHandoff.ts";
import { makeRestoreMissingWorktree } from "../../workspace/restoreMissingWorktree.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import * as PeerForwarding from "../PeerForwarding.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "../PeerLinks.testkit.ts";
import * as PeerLinks from "../PeerLinks.ts";
import * as PeerMcpClient from "../PeerMcpClient.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as HandoffImport from "./HandoffImport.ts";
import * as HandoffScratch from "./HandoffScratch.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";

// A thread on the laptop moves to the box: both are real orchestrators, the
// box behind its real /mcp, OAuth and upload route, the laptop linked to it,
// and both with a real clone of the same repository. The thread arrives with
// its conversation and its git work, and only one copy stays live.

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

const git = (cwd: string, args: ReadonlyArray<string>) =>
  VcsProcess.VcsProcess.pipe(
    Effect.flatMap((processes) =>
      processes.run({
        operation: "ThreadHandoff.test",
        command: "git",
        cwd,
        args,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      }),
    ),
    Effect.map((result) => result.stdout),
    Effect.orDie,
  );

/** An origin and the laptop's and the box's clones of it. */
const makeRepos = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-thread-handoff-" });
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  yield* fileSystem.makeDirectory(seed);
  yield* git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  yield* git(seed, ["init", "--quiet", "--initial-branch=main"]);
  yield* fileSystem.writeFileString(path.join(seed, "app.ts"), "export const version = 1;\n");
  yield* git(seed, ["add", "."]);
  yield* git(seed, ["commit", "--quiet", "-m", "start"]);
  yield* git(seed, ["remote", "add", "origin", origin]);
  yield* git(seed, ["push", "--quiet", "origin", "main"]);
  const laptopRepo = path.join(root, "laptop");
  const boxRepo = path.join(root, "box");
  yield* git(root, ["clone", "--quiet", origin, laptopRepo]);
  yield* git(root, ["clone", "--quiet", origin, boxRepo]);
  // A local remote names no repository to match on, so each clone knows the origin by a
  // forge address that git rewrites to the local one.
  const forgeUrl = "https://github.com/acme/handoff-app.git";
  for (const repo of [laptopRepo, boxRepo]) {
    yield* git(repo, ["remote", "set-url", "origin", forgeUrl]);
    yield* git(repo, ["config", `url.${origin}.insteadOf`, forgeUrl]);
  }
  return { root, laptopRepo, boxRepo, origin, forgeUrl };
});

const projectAt = (id: string, workspaceRoot: string): Project => ({
  id: ProjectId.make(id),
  title: "app",
  workspaceRoot,
  // Blank, as a cold enrichment cache leaves it: both sides resolve the
  // clones' shared origin themselves.
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  deletedAt: null,
});

/** Seeds `projects` into the environment's real ProjectStore so ProjectService resolves them. */
const seedProjects = (projects: ReadonlyArray<Project>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* ProjectStore.ProjectStoreV2;
      yield* Effect.forEach(projects, (project, index) =>
        store.apply({
          sequence: index + 1,
          eventId: EventId.make(`seed-project:${project.id}`),
          aggregateKind: "project",
          aggregateId: project.id,
          occurredAt: project.createdAt,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId: project.id,
            title: project.title,
            workspaceRoot: project.workspaceRoot,
            defaultModelSelection: project.defaultModelSelection,
            scripts: project.scripts,
            ...(project.trackedFolders === undefined
              ? {}
              : { trackedFolders: project.trackedFolders }),
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          },
        }),
      );
      yield* Effect.forEach(
        projects.filter((project) => project.archivedAt != null),
        (project, index) =>
          store.apply({
            sequence: projects.length + index + 1,
            eventId: EventId.make(`archive-project:${project.id}`),
            aggregateKind: "project",
            aggregateId: project.id,
            occurredAt: project.updatedAt,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.meta-updated",
            payload: {
              projectId: project.id,
              archivedAt: project.archivedAt,
              updatedAt: project.updatedAt,
            },
          }),
      );
    }),
  ).pipe(Layer.provide(ProjectStore.layer));

/** What each test runs on: a test HTTP server, git, and Node. */
const layerDefaultHost = Layer.mergeAll(NodeHttpServer.layerTest, VcsProcess.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerTestHost = Layer.merge(layerDefaultHost, Layer.succeed(VIBEBOSS_THREAD_HANDOFF, true));

/** A real orchestrator on an in-memory database, with a capturing provider. */
const layerOrchestration = (
  name: string,
  workspace: string,
  captured: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  holdTurn?: Effect.Effect<void>,
  serverConfig?: ServerConfig.ServerConfig["Service"],
) => {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerStores = Layer.mergeAll(
    layerDatabase,
    EventStore.layer.pipe(Layer.provideMerge(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provideMerge(layerDatabase)),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    {
      name,
      runtimePolicyOverride: {
        cwd: workspace,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false },
      },
    },
    ProviderAdapterRegistry.layerSingle(
      makeCapturingCodexAdapter(captured, {
        response: `${name} replied.`,
        modelSelection,
        ...(holdTurn === undefined ? {} : { holdTurn }),
      }),
    ),
    { databaseLayer: layerDatabase, ...(serverConfig ? { serverConfig } : {}) },
  );
  return ThreadManagement.layer.pipe(
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
    Layer.provideMerge(EventSink.layer.pipe(Layer.provide(layerStores))),
    Layer.provideMerge(layerStores),
  );
};

/** The box: its real tools on a real /mcp, with uploads, on its own repo. */
const serveBox = (
  boxRepo: string,
  stateDir: string,
  captured: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  projects: ReadonlyArray<Project> = [projectAt("project:box", boxRepo)],
  descriptor = box,
) =>
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), stateDir)),
    );
    const core = yield* Layer.mergeAll(
      ThreadImportService.layer.pipe(
        Layer.provideMerge(layerOrchestration("box", boxRepo, captured, undefined, serverConfig)),
      ),
      VcsProcess.layer,
    ).pipe(
      Layer.provide(NodeCrypto.layer),
      // Not merged out: uploads are signed, stored and read with the served peer's own.
      Layer.provide(
        ServerSecretStore.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), stateDir)),
        ),
      ),
      Layer.provideMerge(NodeServices.layer),
      Layer.build,
    );
    const layerCore = Layer.succeedContext(core);
    // One signer for the tool that signs an upload URL and the route that checks it.
    const layerUploads = Layer.succeedContext(
      yield* Layer.mergeAll(AssetSigner.layer, DocumentText.layer).pipe(
        Layer.provide(
          ServerSecretStore.layer.pipe(
            Layer.provideMerge(ServerConfig.layerTest(process.cwd(), stateDir)),
          ),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.build,
      ),
    );
    const layerBoxEnv = Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(descriptor.environmentId),
      getDescriptor: Effect.succeed(descriptor),
    });
    const layerBoxPeerLinks = PeerMcpClient.layer.pipe(
      Layer.provideMerge(PeerLinks.layer),
      Layer.provide(FetchHttpClient.layer),
    );
    const layerBoxSupport = McpToolkitSupport.layerMcpToolkitSupport.pipe(
      Layer.provideMerge(seedProjects(projects)),
      Layer.provide(ServerConfig.layerTest(process.cwd(), stateDir)),
      Layer.provide(layerBoxPeerLinks),
      Layer.provide(layerBoxEnv),
      Layer.provide(FetchHttpClient.layer),
    );
    const tools = Layer.mergeAll(
      McpHttpServer.layerOrchestratorToolkit,
      McpHttpServer.layerProjectRegistration,
      McpHttpServer.layerAttachmentToolkit,
    ).pipe(
      Layer.provide(HandoffImport.layer.pipe(Layer.provide(HandoffGit.layer))),
      Layer.provide(layerBoxSupport),
      Layer.provide(layerCore),
      Layer.provide(layerUploads),
      Layer.provide(NodeCrypto.layer),
    );
    const served = yield* servePeer(
      descriptor,
      tools,
      ServerHttp.layerAttachmentUploadRoute,
      stateDir,
    ).pipe(Effect.provide(Layer.merge(layerCore, layerUploads)));
    return {
      ...served,
      attachmentsDir: serverConfig.attachmentsDir,
      // Open the sending side over the same database as the receiving MCP endpoint.
      asSender: Effect.gen(function* () {
        const services = yield* McpToolkitSupport.layerMcpToolkitSupport.pipe(
          Layer.provideMerge(layerCore),
          Layer.provideMerge(ServerConfig.layer(serverConfig)),
          Layer.provideMerge(layerLinkingEnvironment(descriptor)),
          Layer.provide(FetchHttpClient.layer),
          Layer.fresh,
          Layer.build,
        );
        return {
          handoff: Context.get(services, ThreadHandoff.ThreadHandoff),
          launches: Context.get(services, ThreadLaunch.ThreadLaunchService),
          links: Context.get(services, PeerLinks.PeerLinks),
          orchestrator: Context.get(core, Orchestrator.OrchestratorV2),
          restore: yield* makeRestoreMissingWorktree(() => Effect.void).pipe(
            Effect.provideContext(services),
          ),
        };
      }),
      orchestrator: Context.get(core, Orchestrator.OrchestratorV2),
    };
  });

const lostImportReply = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "The linked environment stopped answering.",
});
const linkRefused = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "The linked environment no longer accepts this link.",
});
const legacyProjectRefusal = new OrchestratorMcpFailure({
  code: "invalid_request",
  message: "This handoff was already imported into another project (project:other).",
});

/** The laptop: a real orchestrator with a thread mid-conversation, linked to the box. */
const makeLaptop = (
  laptopRepo: string,
  captured: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  holdTurn?: Effect.Effect<void>,
  importReplyFailures?: readonly OrchestratorMcpFailure[],
  pauseFirstPack?: Effect.Effect<void>,
  laptopProjects: ReadonlyArray<Project> = [projectAt("project:laptop", laptopRepo)],
  taskFolder?: TaskFolder,
  // Runs after each settle reads a thread's turns, before it acts on them.
  afterSettleReadsTurns?: Effect.Effect<void>,
  // An import argument the box is too old to know.
  unknownImportArgument?: string,
  faults?: {
    readonly discard?: Effect.Effect<void>;
    readonly missThenFailUpload?: boolean;
  },
) =>
  Effect.gen(function* () {
    const linking = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
    const path = yield* Path.Path;
    const core = yield* layerOrchestration("laptop", laptopRepo, captured, holdTurn).pipe(
      Layer.provideMerge(
        ServerSecretStore.layer.pipe(
          Layer.provideMerge(
            ServerConfig.layerTest(
              process.cwd(),
              path.join(path.dirname(laptopRepo), "laptop-state"),
            ),
          ),
        ),
      ),
      Layer.provideMerge(NodeServices.layer),
      Layer.build,
    );
    const forwarding =
      importReplyFailures === undefined &&
      unknownImportArgument === undefined &&
      faults === undefined
        ? PeerForwarding.layer
        : Layer.effect(
            PeerForwarding.PeerForwarding,
            Effect.gen(function* () {
              const peer = yield* PeerForwarding.PeerForwarding;
              const failures = [...(importReplyFailures ?? [])];
              // A link the box stopped accepting refuses every later call too.
              let refused: OrchestratorMcpFailure | undefined;
              let missed = false;
              return PeerForwarding.PeerForwarding.of({
                ...peer,
                readThread: (scope, environmentId, input) => {
                  if (faults?.missThenFailUpload && !missed) {
                    missed = true;
                    return Effect.fail(
                      new OrchestratorMcpFailure({
                        code: "thread_not_found",
                        message: "Thread " + input.threadId + " is no longer available.",
                      }),
                    );
                  }
                  return refused === undefined
                    ? peer.readThread(scope, environmentId, input)
                    : Effect.fail(refused);
                },
                call: (scope, tool, environmentId, input) =>
                  (tool.name === "t3_attachment_prepare_upload" && missed
                    ? Effect.fail(linkRefused)
                    : tool.name === "t3_project_list" &&
                        unknownImportArgument === "messageAttachments" &&
                        Predicate.hasProperty(input, "handoff")
                      ? Effect.fail(
                          new OrchestratorMcpFailure({
                            code: "invalid_request",
                            message: `Invalid parameters for tool 't3_project_list': Unknown argument "handoff". Accepted arguments: limit, cursor.`,
                          }),
                        )
                      : tool.name === "t3_thread_import" &&
                          unknownImportArgument !== undefined &&
                          Predicate.hasProperty(input, unknownImportArgument)
                        ? Effect.fail(
                            new OrchestratorMcpFailure({
                              code: "invalid_request",
                              message: `Invalid parameters for tool 't3_thread_import': Unknown argument "${unknownImportArgument}". Accepted arguments: source, messages.`,
                            }),
                          )
                        : peer.call(scope, tool, environmentId, input)
                  ).pipe(
                    Effect.ensuring(
                      tool.name === "t3_attachment_discard" && faults?.discard
                        ? faults.discard
                        : Effect.void,
                    ),
                    Effect.result,
                    Effect.tap(() => {
                      const failure =
                        tool.name === "t3_thread_import" ? failures.shift() : undefined;
                      if (failure?.code === "capability_denied") refused = failure;
                      return failure === undefined ? Effect.void : Effect.fail(failure);
                    }),
                    Effect.flatMap(Effect.fromResult),
                  ),
              });
            }),
          ).pipe(Layer.provide(PeerForwarding.layer));
    const handoffGit =
      pauseFirstPack === undefined
        ? HandoffGit.layer
        : Layer.effect(
            HandoffGit.HandoffGit,
            Effect.gen(function* () {
              const git = yield* HandoffGit.HandoffGit;
              const first = yield* Ref.make(true);
              return HandoffGit.HandoffGit.of({
                ...git,
                pack: (input) =>
                  Ref.getAndSet(first, false).pipe(
                    Effect.flatMap((pause) => (pause ? pauseFirstPack : Effect.void)),
                    Effect.andThen(git.pack(input)),
                  ),
              });
            }),
          ).pipe(Layer.provide(HandoffGit.layer));
    const threadsHere =
      afterSettleReadsTurns === undefined
        ? Layer.empty
        : Layer.effect(
            ThreadManagement.ThreadManagementService,
            Effect.gen(function* () {
              const threads = yield* ThreadManagement.ThreadManagementService;
              return ThreadManagement.ThreadManagementService.of({
                ...threads,
                getThreadRecords: (id, kinds, options) => {
                  const read: ReadonlyArray<string> = kinds;
                  return threads
                    .getThreadRecords(id, kinds, options)
                    .pipe(
                      Effect.tap(() =>
                        read.includes("runs") && read.includes("messages")
                          ? afterSettleReadsTurns
                          : Effect.void,
                      ),
                    );
                },
              });
            }),
          ).pipe(Layer.provide(Layer.succeedContext(core)));
    const layerTaskFolders =
      taskFolder === undefined
        ? Layer.empty
        : Layer.effect(
            TaskFolders.TaskFolders,
            Effect.map(TaskFolders.TaskFolders, (real) =>
              TaskFolders.TaskFolders.of({
                ...real,
                find: (target) =>
                  Effect.succeed(target.startsWith(taskFolder.root) ? taskFolder : null),
              }),
            ),
          );
    const layerHere = ThreadHandoff.layer.pipe(
      Layer.provideMerge(forwarding),
      Layer.provide(handoffGit),
      Layer.provide(layerTaskFolders),
      Layer.provide(McpToolkitSupport.layerMcpToolkitSupport),
      Layer.provide(seedProjects(laptopProjects)),
      Layer.provide(
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed(laptop.environmentId),
          getDescriptor: Effect.succeed(laptop),
        }),
      ),
      Layer.provide(Layer.succeedContext(linking)),
      Layer.provide(threadsHere),
      Layer.provide(Layer.succeedContext(core)),
      Layer.provide(VcsProcess.layer),
      Layer.provide(NodeCrypto.layer),
      // Uploads go to the box's own address, not the test server's.
      Layer.provide(FetchHttpClient.layer),
      Layer.provideMerge(NodeServices.layer),
      Layer.fresh,
    );
    const here = yield* Layer.build(layerHere);
    return {
      attachmentsDir: Context.get(core, ServerConfig.ServerConfig).attachmentsDir,
      links: Context.get(linking, PeerLinks.PeerLinks),
      sink: Context.get(core, EventSink.EventSinkV2),
      orchestrator: Context.get(core, Orchestrator.OrchestratorV2),
      threads: Context.get(core, ThreadManagement.ThreadManagementService),
      sql: Context.get(core, SqlClient.SqlClient),
      handoff: Context.get(here, ThreadHandoff.ThreadHandoff),
    };
  });

const threadId = ThreadId.make("thread:laptop-login");

/** The laptop's thread: one finished turn about the bug, on the laptop's checkout. */
const createThread = (
  laptopEnv: Pick<Effect.Success<ReturnType<typeof makeLaptop>>, "orchestrator">,
  laptopRepo: string,
  id = threadId,
) =>
  laptopEnv.orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`command:create:${id}`),
    threadId: id,
    projectId: ProjectId.make("project:laptop"),
    title: "Flaky login test",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: laptopRepo,
  });

const seedThread = (
  laptopEnv: Pick<Effect.Success<ReturnType<typeof makeLaptop>>, "orchestrator">,
  laptopRepo: string,
) =>
  Effect.gen(function* () {
    yield* createThread(laptopEnv, laptopRepo);
    yield* laptopEnv.orchestrator.dispatch({
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:send:laptop-login"),
      threadId,
      messageId: MessageId.make("message:laptop-login:1"),
      text: "LAPTOP_QUESTION: why does the login test flake?",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
    });
    yield* idle(laptopEnv.orchestrator, threadId);
  });

/** The thread's projection once `done` holds, read after each of its events. */
const until = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  id: ThreadId,
  done: (projection: OrchestrationV2ThreadProjection) => boolean,
) =>
  orchestrator.streamStoredEvents.pipe(
    Stream.filter((stored) => stored.event.threadId === id),
    Stream.mapEffect(() => orchestrator.getThreadProjection(id)),
    Stream.filter(done),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.orDie,
  );

const idle = (orchestrator: Orchestrator.OrchestratorV2["Service"], id: ThreadId) =>
  until(
    orchestrator,
    id,
    (projection) =>
      projection.runs.length > 0 &&
      projection.runs.every(
        (run) => !["queued", "starting", "running", "waiting", "preparing"].includes(run.status),
      ),
  );

it.live("refuses new moves and reopens a thread interrupted before import on upgrade", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const path = yield* Path.Path;
      // The peer still accepts imports. Recovery must not send one to it.
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);
      const refused = yield* a.handoff
        .start({ threadId, environmentId: box.environmentId })
        .pipe(Effect.flip);
      expect(refused).toMatchObject({ reason: "refused", message: "Moving threads is disabled." });
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toBeUndefined();

      const handoffId = "interrupted-before-import";
      yield* a.orchestrator.dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make("command:handoff:upgrade"),
        threadId,
        expected: null,
        handoff: {
          state: "departing",
          handoffId,
          environmentId: box.environmentId,
          label: "Box",
          projectId: ProjectId.make("project:box"),
        },
      });
      yield* a.handoff.start_();
      const recovered = yield* until(
        a.orchestrator,
        threadId,
        ({ thread }) => thread.handoff?.state !== "departing",
      );
      expect(recovered.thread.handoff).toMatchObject({ state: "failed", handoffId });
      expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(0);
      yield* a.handoff.cancel({ threadId, handoffId });
      yield* a.orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:send:after-upgrade"),
        threadId,
        messageId: MessageId.make("message:after-upgrade"),
        text: "Continue here.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      const resumed = yield* idle(a.orchestrator, threadId);
      expect(resumed.thread.handoff).toBeUndefined();
      expect(resumed.runs.at(-1)?.status).toBe("completed");
    }),
  ).pipe(
    Effect.provide(Layer.merge(layerDefaultHost, Layer.succeed(VIBEBOSS_THREAD_HANDOFF, false))),
  ),
);

it.live("picks the active clone of the fork over its upstream and an archived clone", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo, origin, forgeUrl } = yield* makeRepos;
      const oldRepo = path.join(root, "old");
      yield* git(root, ["clone", "--quiet", origin, oldRepo]);
      yield* git(oldRepo, ["remote", "set-url", "origin", forgeUrl]);
      const upstream = path.join(root, "upstream");
      const upstreamUrl = "https://github.com/company/handoff-app.git";
      yield* git(laptopRepo, ["remote", "add", "upstream", upstreamUrl]);
      yield* git(root, ["clone", "--quiet", origin, upstream]);
      yield* git(upstream, ["remote", "set-url", "origin", upstreamUrl]);
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const active = projectAt("project:box", boxRepo);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns, [
        projectAt("project:upstream", upstream),
        active,
        { ...projectAt("project:old", oldRepo), title: "old", archivedAt: active.updatedAt },
      ]);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* createThread(a, laptopRepo);

      expect((yield* a.handoff.options(threadId)).options).toMatchObject([
        { environmentId: box.environmentId, projectId: active.id, reason: null },
      ]);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("finishes the original thread move after disconnecting during packaging", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const packaging = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const a = yield* makeLaptop(
        laptopRepo,
        turns,
        undefined,
        undefined,
        Deferred.succeed(packaging, undefined).pipe(Effect.andThen(Deferred.await(resume))),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);

      const request = yield* a.handoff
        .start({
          threadId,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(packaging);
      const source = yield* a.orchestrator.getThreadProjection(threadId);
      // A WebSocket disconnect interrupts its outstanding request.
      const disconnect = yield* Fiber.interrupt(request).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(disconnect);

      const after = yield* until(
        a.orchestrator,
        threadId,
        ({ thread }) => thread.handoff?.state === "departed",
      );
      expect(after.thread.handoff?.handoffId).toBe(source.thread.handoff?.handoffId);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live.each([
  { lost: 0, checkoutRemoved: false, recovery: "same link" },
  { lost: 2, checkoutRemoved: false, recovery: "same link" },
  { lost: 2, checkoutRemoved: true, recovery: "same link" },
  { lost: 2, checkoutRemoved: false, recovery: "relink" },
  { lost: 2, checkoutRemoved: false, recovery: "legacy project refusal" },
])(
  "a thread moves with its conversation and work after $lost lost import replies (checkout removed: $checkoutRemoved, recovery: $recovery)",
  ({ lost, checkoutRemoved, recovery }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const boxTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const laptopTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        // A receiver that cannot start a move still accepts imports.
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), boxTurns).pipe(
          Effect.provideService(VIBEBOSS_THREAD_HANDOFF, false),
        );
        const failures = Array.from({ length: lost }, () => lostImportReply);
        if (recovery === "legacy project refusal") failures.push(legacyProjectRefusal);
        const a = yield* makeLaptop(laptopRepo, laptopTurns, undefined, failures);
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, laptopRepo);
        yield* a.orchestrator.dispatch({
          type: "thread.pin",
          commandId: CommandId.make("command:pin:laptop-login"),
          threadId,
          orderKey: "gm",
        });
        const reviewComment = {
          version: 1,
          kind: "review-comment",
          contextId: ComposerContextId.make("comment"),
          label: "cart.js L2",
          sectionId: "section",
          sectionTitle: "Changes",
          filePath: "cart.js",
          startIndex: 1,
          endIndex: 1,
          rangeLabel: "L2",
          text: "Rename this to grandTotal73.",
          diff: "+const total = 0;".padEnd(30_000),
        } as const;
        const context = { version: 1 as const, records: [reviewComment] };
        const seeded = yield* a.orchestrator.getThreadProjection(threadId);
        const asked = seeded.turnItems.find((item) => item.type === "user_message")!;
        const lastOrdinal = Math.max(...seeded.turnItems.map((item) => item.ordinal));
        const now = yield* DateTime.now;
        yield* a.sink.write({
          events: [
            // More text than a move carries; what is left over is smaller than the comment.
            ...(lost === 0
              ? Array.from({ length: 220 }, () => ({ text: "OLD_HISTORY ".padEnd(20_000, "a") }))
              : []),
            {
              text: "Fix [cart.js L2](t3-context://v1/review-comment/comment)",
              context,
            },
            ...(lost === 0
              ? [
                  {
                    text: "OVERSIZED_CONTEXT",
                    context: {
                      version: 1 as const,
                      records: Array.from({ length: 64 }, (_, index) => ({
                        version: 1 as const,
                        kind: "terminal" as const,
                        contextId: ComposerContextId.make(`terminal-${index}`),
                        label: "Terminal",
                        terminalId: "terminal",
                        terminalLabel: "Terminal",
                        lineStart: 1,
                        lineEnd: 1,
                        text: "x".repeat(64_000),
                      })),
                    },
                  },
                ]
              : []),
          ].map((message, index) => ({
            type: "turn-item.updated" as const,
            id: EventId.make(`event:context:${index}`),
            threadId,
            occurredAt: now,
            payload: {
              ...asked,
              ...message,
              id: TurnItemId.make(`turn-item:context:${index}`),
              messageId: MessageId.make(`message:context:${index}`),
              ordinal: lastOrdinal + index + 1,
            },
          })),
        });
        const { pinnedAt } = (yield* a.orchestrator.getThreadProjection(threadId)).thread;

        // The thread's work on the laptop: an unpushed commit, then uncommitted edits.
        yield* git(laptopRepo, ["checkout", "--quiet", "-b", "fix/login"]);
        yield* fileSystem.writeFileString(
          path.join(laptopRepo, "app.ts"),
          "export const version = 2;\n",
        );
        yield* git(laptopRepo, ["commit", "--quiet", "-am", "unpushed fix"]);
        yield* fileSystem.writeFileString(
          path.join(laptopRepo, "app.ts"),
          "export const version = 3;\n",
        );
        yield* fileSystem.writeFileString(path.join(laptopRepo, "notes.md"), "# findings\n");

        expect((yield* a.handoff.options(threadId)).options).toEqual([
          {
            environmentId: box.environmentId,
            label: "Box",
            projectId: "project:box",
            reason: null,
          },
        ]);
        const start = a.handoff.start({ threadId, environmentId: box.environmentId });
        if (lost > 0) {
          yield* Effect.flip(start);
          const before = yield* a.orchestrator.getThreadProjection(threadId);
          expect(before.thread.handoff?.state).toBe("departing");
          const destination = (yield* b.orchestrator.getShellSnapshot()).threads;
          expect(destination).toHaveLength(1);
          if (checkoutRemoved) yield* fileSystem.remove(laptopRepo, { recursive: true });
          if (recovery === "relink") {
            yield* a.links.unlink(box.environmentId);
            yield* linkTo(a.links, b, "full-access");
          }
          yield* a.handoff.settle(threadId);
          if (recovery !== "same link") {
            expect(
              (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state,
            ).toBe("departing");
            const after = (yield* b.orchestrator.getShellSnapshot()).threads;
            expect(after.map((shell) => shell.id)).toEqual([destination[0]!.id]);
            return;
          }
          expect(
            (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff,
          ).toMatchObject({
            state: "departed",
            threadId: destination[0]!.id,
          });
        } else {
          yield* start;
        }
        const source = yield* a.orchestrator.getThreadProjection(threadId);
        const moved = source.thread.handoff;
        expect(moved?.state).toBe("departed");
        if (moved?.state !== "departed") return;

        // On the box: the thread, its history, its first run with that context.
        const there = yield* idle(b.orchestrator, moved.threadId);
        expect(there.thread.historyOrigin).toBe("v1_import");
        expect(pinnedAt).toBeDefined();
        expect(there.thread).toMatchObject({ pinnedAt, pinOrderKey: "gm" });
        expect(there.messages.some((message) => message.text.includes("LAPTOP_QUESTION"))).toBe(
          lost > 0,
        );
        expect(there.messages.find(({ text }) => text.includes("cart.js"))?.context).toEqual(
          context,
        );
        expect(
          there.turnItems.find(
            (item) => item.type === "user_message" && item.text.includes("cart.js"),
          ),
        ).toMatchObject({ context });
        if (lost === 0) {
          expect(
            there.messages.filter(({ text }) => text.startsWith("OLD_HISTORY ")).length,
          ).toBeGreaterThan(200);
          const oversized = there.messages.find(({ text }) => text === "OVERSIZED_CONTEXT");
          expect(oversized).toBeDefined();
          expect(oversized?.context).toBeUndefined();
        }
        const [firstTurn] = yield* Ref.get(boxTurns);
        if (lost > 0) expect(firstTurn?.text).toContain("LAPTOP_QUESTION");
        expect(firstTurn?.text).toContain("grandTotal73");
        expect(firstTurn?.text).toContain("Continue where it left off.");
        // ...in a new worktree on the branch, with the commit and the edits.
        const worktree = there.thread.worktreePath!;
        expect(there.thread.branch).toBe("fix/login");
        expect((yield* git(worktree, ["log", "-1", "--format=%s"])).trim()).toBe("unpushed fix");
        expect(yield* fileSystem.readFileString(path.join(worktree, "app.ts"))).toBe(
          "export const version = 3;\n",
        );
        expect(yield* fileSystem.readFileString(path.join(worktree, "notes.md"))).toBe(
          "# findings\n",
        );

        // On the laptop: read-only, pointing at the box.
        const here = yield* a.orchestrator.getThreadProjection(threadId);
        expect(here.thread.handoff).toMatchObject({ state: "departed", threadId: moved.threadId });
        const refused = yield* a.orchestrator
          .dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:send:after-move"),
            threadId,
            messageId: MessageId.make("message:after-move"),
            text: "Still here?",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          })
          .pipe(Effect.flip);
        expect(refused.message).toBe("This thread moved to Box. Continue it there.");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live("a move to an older machine leaves the context behind, not the messages", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const boxTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const laptopTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), boxTurns);
      const a = yield* makeLaptop(
        laptopRepo,
        laptopTurns,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "messageContext",
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);
      const seeded = yield* a.orchestrator.getThreadProjection(threadId);
      const asked = seeded.turnItems.find((item) => item.type === "user_message")!;
      const lastOrdinal = Math.max(...seeded.turnItems.map((item) => item.ordinal));
      const now = yield* DateTime.now;
      // All of the text fits in a move, but not together with the excerpt.
      const messages = [
        ...Array.from({ length: 207 }, (_, index) => ({
          text: `HISTORY_${index} `.padEnd(20_000, "a"),
        })),
        {
          text: "Explain [Terminal](t3-context://v1/terminal/excerpt)",
          context: {
            version: 1 as const,
            records: [
              {
                version: 1 as const,
                kind: "terminal" as const,
                contextId: ComposerContextId.make("excerpt"),
                label: "Terminal",
                terminalId: "terminal",
                terminalLabel: "Terminal",
                lineStart: 1,
                lineEnd: 1,
                text: "x".repeat(64_000),
              },
            ],
          },
        },
      ];
      yield* a.sink.write({
        events: messages.map((message, index) => ({
          type: "turn-item.updated" as const,
          id: EventId.make(`event:older:${index}`),
          threadId,
          occurredAt: now,
          payload: {
            ...asked,
            ...message,
            id: TurnItemId.make(`turn-item:older:${index}`),
            messageId: MessageId.make(`message:older:${index}`),
            ordinal: lastOrdinal + index + 1,
          },
        })),
      });

      const moved = yield* a.handoff.start({ threadId, environmentId: box.environmentId });
      if (moved.state !== "departed") return yield* Effect.die("the thread did not move");
      const there = yield* idle(b.orchestrator, moved.threadId);
      const arrived = new Set(there.messages.map(({ text }) => text));
      expect(messages.filter(({ text }) => !arrived.has(text))).toEqual([]);
      const [firstTurn] = yield* Ref.get(boxTurns);
      expect(firstTurn?.text).toContain("VibeBoss on this machine is older");
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a thread moves with the conversation it shows, across forks and rewinds", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      const forkId = ThreadId.make("thread:laptop-login:fork");
      const send = Effect.fnUntraced(function* (id: ThreadId, text: string) {
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:send:${text}`),
          threadId: id,
          messageId: MessageId.make(`message:${text}`),
          text,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        return (yield* idle(a.orchestrator, id)).runs.at(-1)!;
      });
      // What "Edit from here" records for each turn it takes back.
      const rewind = Effect.fnUntraced(function* (run: OrchestrationV2Run) {
        const now = yield* DateTime.now;
        yield* a.sink.write({
          events: [
            {
              type: "run.updated",
              id: EventId.make(`event:rewind:${run.id}`),
              threadId: run.threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "rolled_back", completedAt: now },
            },
          ],
        });
      });
      const moved = Effect.fnUntraced(function* (id: ThreadId) {
        const handoff = yield* a.handoff.start({ threadId: id, environmentId: box.environmentId });
        if (handoff.state !== "departed") return yield* Effect.die("the thread did not move");
        const { messages } = yield* idle(b.orchestrator, handoff.threadId);
        return messages.flatMap((message) =>
          message.runId === null ? [`${message.role}: ${message.text}`] : [],
        );
      });

      yield* createThread(a, laptopRepo);
      yield* send(threadId, "BEFORE_FORK");
      const later = yield* send(threadId, "REWOUND_AFTER_FORK");
      yield* a.orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("command:fork:laptop-login"),
        sourceThreadId: threadId,
        targetThreadId: forkId,
        sourcePoint: { type: "run", runId: later.id },
        createdBy: "user",
        creationSource: "web",
      });
      yield* rewind(later);
      yield* send(forkId, "IN_FORK");
      const planTime = yield* DateTime.now;
      const projection = yield* a.orchestrator.getThreadProjection(forkId);
      const replied = projection.turnItems.find((item) => item.type === "assistant_message")!;
      const lastOrdinal = Math.max(...projection.turnItems.map((item) => item.ordinal));
      yield* a.sink.write({
        events: Array.from({ length: 1_995 }, (_, index) => ({
          type: "turn-item.updated" as const,
          id: EventId.make(`event:plan:${index}`),
          threadId: forkId,
          occurredAt: planTime,
          payload: {
            ...replied,
            id: TurnItemId.make(`turn-item:plan:${index}`),
            nativeItemRef: null,
            ordinal: lastOrdinal + index + 1,
            type: "proposed_plan" as const,
            planId: PlanId.make(`plan:${index}`),
            markdown: "A plan that is not part of the conversation.",
            streaming: false,
            startedAt: planTime,
            completedAt: planTime,
            updatedAt: planTime,
          },
        })),
      });
      yield* rewind(yield* send(forkId, "REWOUND_IN_FORK"));

      const reply = "assistant: laptop replied.";
      // A fork keeps showing a turn its source rewound later, so that turn moves too.
      expect(yield* moved(forkId)).toEqual([
        "user: BEFORE_FORK",
        reply,
        "user: REWOUND_AFTER_FORK",
        reply,
        "user: IN_FORK",
        reply,
      ]);
      expect(yield* moved(threadId)).toEqual(["user: BEFORE_FORK", reply]);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live.each([
  // More than the history handed to a new session holds.
  { limit: "session history", count: 40, length: 3_000 },
  // More than a move carries.
  { limit: "move", count: 215, length: 20_000 },
])("a moved thread keeps the user's instructions ahead of automated prompts: $limit", (automated) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const boxTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const laptopTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), boxTurns);
      const a = yield* makeLaptop(laptopRepo, laptopTurns);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);
      const seeded = yield* a.orchestrator.getThreadProjection(threadId);
      const asked = seeded.turnItems.find((item) => item.type === "user_message")!;
      const lastOrdinal = Math.max(...seeded.turnItems.map((item) => item.ordinal));
      const now = yield* DateTime.now;
      const scheduled = { scheduledTaskId: ScheduledTaskId.make("scheduled-task:nightly") };
      const fromAgent = {
        createdBy: "agent" as const,
        senderThreadId: ThreadId.make("thread:laptop-reviewer"),
      };
      const messages = [
        { text: "SCHEDULED_BRIEF", ...scheduled },
        // As long as the others, so it cannot slip into room they leave over.
        { text: "USER_CORRECTION: edit only the new migration ".padEnd(3_000, "a") },
        ...Array.from({ length: automated.count }, (_, index) => ({
          text: `AUTOMATED_${index} `.padEnd(automated.length, "a"),
          ...(index % 2 === 0 ? scheduled : fromAgent),
        })),
      ];
      yield* a.sink.write({
        events: messages.map((message, index) => ({
          type: "turn-item.updated" as const,
          id: EventId.make(`event:automated:${index}`),
          threadId,
          occurredAt: now,
          payload: {
            ...asked,
            ...message,
            id: TurnItemId.make(`turn-item:automated:${index}`),
            messageId: MessageId.make(`message:automated:${index}`),
            ordinal: lastOrdinal + index + 1,
          },
        })),
      });

      const moved = yield* a.handoff.start({ threadId, environmentId: box.environmentId });
      if (moved.state !== "departed") return yield* Effect.die("the thread did not move");
      yield* idle(b.orchestrator, moved.threadId);
      const [firstTurn] = yield* Ref.get(boxTurns);
      // The history was cut, and what was cut is not what the user typed first or last.
      expect(firstTurn?.text).not.toContain("AUTOMATED_0 ");
      expect(firstTurn?.text).toContain("LAPTOP_QUESTION");
      expect(firstTurn?.text).toContain("USER_CORRECTION");
      expect(firstTurn?.text).toContain('scheduled task "scheduled-task:nightly" sent this prompt');
      expect(firstTurn?.text).toContain(
        'the agent in VibeBoss thread "thread:laptop-reviewer" on another environment "environment-laptop" sent this message, not the user. You are running on "Box"',
      );
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a user move checks for unfinished work without reading finished runs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* createThread(a, laptopRepo);
      yield* a.orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:prepare"),
        threadId,
        messageId: MessageId.make("message:prepare"),
        text: "Prepare the workspace.",
        attachments: [],
        dispatchMode: { type: "defer_start" },
      });
      // Decoding this finished run would report the whole thread as missing.
      yield* a.sql`INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('run:finished', ${threadId}, 0, 'codex', 'completed', '2026-01-01T00:00:00Z', '{}')`;

      const refused = yield* a.handoff
        .start({
          threadId,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
        })
        .pipe(Effect.flip);
      expect(refused.message).toContain("The thread is running a turn");
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a thread whose subagents were stopped moves with their task and their work", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const releases = yield* Queue.unbounded<void>();
      const a = yield* makeLaptop(laptopRepo, turns, Queue.take(releases));
      yield* linkTo(a.links, b, "full-access");
      const seeding = yield* seedThread(a, laptopRepo).pipe(Effect.forkScoped);
      const asked = (yield* until(a.orchestrator, threadId, (projection) =>
        projection.runs.some((run) => run.status === "running"),
      )).runs.at(-1)!;
      yield* a.orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("command:delegate:laptop-login"),
        parentThreadId: threadId,
        parentRunId: asked.id,
        parentNodeId: asked.rootNodeId!,
        task: "SUBAGENT_TASK: bisect the flake",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      // The thread's own turn ends; its subagent is still at work.
      yield* Queue.offer(releases, undefined);
      yield* Fiber.join(seeding);
      const refused = yield* a.handoff
        .start({ threadId, environmentId: box.environmentId })
        .pipe(Effect.flip);
      expect(refused.message).toContain("subagents are still working");

      // Dispose before stopping so the completion cannot wake the parent during the move.
      const [task] = (yield* a.orchestrator.getThreadProjection(threadId)).subagents;
      yield* a.orchestrator.dispatch({
        type: "delegated_task.completion-delivery.dispose",
        commandId: CommandId.make("command:delegate:laptop-login:dispose"),
        parentThreadId: threadId,
        taskId: task!.id,
      });
      yield* a.threads.stopDelegatedTasks({
        threadId,
        commandId: CommandId.make("command:delegate:laptop-login:stop"),
      });
      // The subagent worked in a checkout of its own, and left a file there.
      const child = task!.childThreadId!;
      const own = path.join(root, "laptop-subagent");
      yield* git(laptopRepo, ["worktree", "add", "--quiet", "-b", "sub/bisect", own]);
      // Only the subagent branch uses LFS.
      yield* fileSystem.writeFileString(
        path.join(own, "asset.bin"),
        `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 123\n`,
      );
      yield* git(own, ["add", "asset.bin"]);
      yield* git(own, ["commit", "--quiet", "-m", "Add LFS asset"]);
      yield* git(own, ["push", "--quiet", "--no-verify", "origin", "HEAD"]);
      yield* fileSystem.writeFileString(path.join(own, "bisect.md"), "# first bad commit\n");
      yield* a.orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("command:delegate:laptop-login:checkout"),
        threadId: child,
        branch: "sub/bisect",
        worktreePath: own,
      });
      const [stopped] = (yield* until(a.orchestrator, threadId, (projection) =>
        ["cancelled", "interrupted"].includes(projection.subagents[0]?.status ?? ""),
      )).subagents;
      const answer = "LAPTOP_ANSWER: retry race. " + "trace ".repeat(1000);
      const replied = (yield* a.orchestrator.getThreadProjection(threadId)).turnItems.find(
        (item) => item.type === "assistant_message",
      )!;
      // The newest result alone exceeds one report chunk. Older reports exhaust both budgets.
      const newest = "結果".repeat(3900) + " NEWEST_RESULT";
      yield* a.sink.write({
        events: [
          {
            type: "message.updated",
            threadId,
            runId: asked.id,
            id: EventId.make("event:laptop:answer"),
            occurredAt: stopped!.updatedAt,
            payload: {
              id: MessageId.make("message:laptop:answer"),
              threadId,
              runId: asked.id,
              nodeId: asked.rootNodeId,
              role: "assistant",
              text: answer,
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "provider",
              createdAt: stopped!.updatedAt,
              updatedAt: stopped!.updatedAt,
            },
          },
          {
            type: "turn-item.updated",
            threadId,
            runId: asked.id,
            id: EventId.make("event:laptop:answer:item"),
            occurredAt: stopped!.updatedAt,
            payload: {
              ...replied,
              id: TurnItemId.make("turn-item:laptop:answer"),
              messageId: MessageId.make("message:laptop:answer"),
              text: answer,
              ordinal: replied.ordinal + 1,
            },
          },
          {
            type: "subagent.updated",
            threadId,
            id: EventId.make("event:report:latest"),
            occurredAt: stopped!.updatedAt,
            payload: { ...stopped!, startedAt: stopped!.updatedAt, result: newest },
          },
          ...Array.from({ length: 21 }, (_, index) => ({
            type: "subagent.updated" as const,
            threadId,
            id: EventId.make(`event:report:${index}`),
            occurredAt: stopped!.updatedAt,
            payload: {
              ...stopped!,
              id: NodeId.make(`node:report:${index}`),
              childThreadId: null,
              startedAt: null,
              origin: "provider_native" as const,
              status: "completed" as const,
              prompt: `Check log ${index} for retries`,
              result: `LOG_RESULT ${index} found retries ` + "x".repeat(7900),
            },
          })),
        ],
      });
      yield* a.handoff.start({ threadId, environmentId: box.environmentId });
      const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
      if (moved?.state !== "departed") return yield* Effect.die("the thread did not move");
      const there = yield* idle(b.orchestrator, moved.threadId);
      const reports = there.messages.find((message) =>
        message.text.includes("Task: SUBAGENT_TASK: bisect the flake"),
      );
      expect(reports?.role).toBe("assistant");
      expect(reports?.text).toContain("(interrupted)");
      const branch = `t3code/moved/${moved.handoffId.slice(0, 8)}/1-sub-bisect`;
      expect(there.thread.movedSubagentBranches).toEqual([branch]);
      const first = (yield* Ref.get(turns)).find((turn) => turn.threadId === moved.threadId);
      expect(first?.text).toContain(`${branch} (Git LFS pointers)`);
      expect(first?.text).toContain("LFS endpoint already trusted on this machine");
      expect(first?.text).toContain("LOG_RESULT");
      expect(first?.text).toContain("SUBAGENT_TASK");
      expect(first?.text).toContain("NEWEST_RESULT");
      expect(first?.text).toContain("LAPTOP_QUESTION");
      expect(first?.text).toContain("LAPTOP_ANSWER");
      const summary = there.contextHandoffs[0]?.summaryText;
      expect(summary).toContain("LAPTOP_QUESTION");
      expect(summary).toContain("LAPTOP_ANSWER");
      const history = there.messages.map((message) => message.text).join("\n");
      expect(history).toContain("Check log 0 for retries");
      expect(history).toContain("LOG_RESULT 0 found retries");
      expect(reports?.text).toContain(`here as the branch ${branch}, whose last commit holds`);
      expect((yield* git(boxRepo, ["show", `${branch}:bisect.md`])).trim()).toBe(
        "# first bad commit",
      );
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

const moveScratch = (format: "tar" | "gzip") =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-scratch-handoff-" });
      const scratch = path.join(root, "laptop-state", "scratch");
      const folder = path.join(scratch, "login");
      yield* fs.makeDirectory(path.join(folder, "results"), { recursive: true });
      const notes = "# findings\n".repeat(100_000);
      yield* fs.writeFileString(path.join(folder, "results", "notes.md"), notes);
      yield* fs.writeFileString(path.join(folder, ".gitignore"), "private.txt");
      yield* fs.writeFileString(path.join(folder, "private.txt"), "private");
      yield* fs.writeFileString(path.join(scratch, "other-thread.txt"), "other");
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const boxState = path.join(root, "box-state");
      const peer =
        format === "gzip"
          ? descriptorOf(box.environmentId, box.label, { scratchHandoffGzip: true })
          : box;
      const b = yield* serveBox(root, boxState, turns, [], peer);
      const uploads: number[][] = [];
      const a = yield* makeLaptop(
        path.join(root, "laptop"),
        turns,
        undefined,
        [lostImportReply, lostImportReply],
        undefined,
        [projectAt("project:laptop", scratch)],
      ).pipe(
        Effect.provideService(WrapFetch, (nativeFetch) => (input, init) => {
          if (
            new URL(String(input)).pathname.startsWith(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`) &&
            init?.body instanceof Uint8Array
          ) {
            uploads.push([...init.body.subarray(0, 2)]);
          }
          return nativeFetch(input, init);
        }),
      );
      yield* seedThread(a, folder);
      // Link and move needs the transfer kind before the first machine is linked.
      expect(yield* a.handoff.options(threadId)).toEqual({ scratch: true, options: [] });
      const checkout = path.join(scratch, "checkout");
      yield* fs.makeDirectory(checkout);
      yield* git(checkout, ["init", "--quiet", "--initial-branch=main"]);
      yield* git(checkout, ["commit", "--quiet", "--allow-empty", "-m", "initial"]);
      const checkoutId = ThreadId.make("thread:checkout");
      yield* createThread(a, checkout, checkoutId);
      expect((yield* a.handoff.options(checkoutId)).scratch).toBe(false);
      yield* linkTo(a.links, b, "auto");
      expect((yield* a.handoff.options(threadId)).options).toEqual([
        { environmentId: box.environmentId, label: "Box", projectId: null, reason: null },
      ]);
      const link = path.join(folder, "hardlink");
      yield* fs.link(path.join(folder, "results", "notes.md"), link);
      const refused = yield* Effect.flip(
        a.handoff.start({ threadId, environmentId: box.environmentId }),
      );
      expect(refused.reason).toBe("refused");
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
        "failed",
      );
      yield* fs.remove(link);
      yield* Effect.flip(a.handoff.start({ threadId, environmentId: box.environmentId }));
      expect(uploads).toEqual([format === "gzip" ? [0x1f, 0x8b] : [0x2e, 0x2f]]);
      yield* fs.remove(folder, { recursive: true });
      yield* a.handoff.settle(threadId);
      const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
      expect(moved?.state).toBe("departed");
      if (moved?.state !== "departed") return;
      const there = yield* idle(b.orchestrator, moved.threadId);
      expect(there.thread.runtimeMode).toBe("auto");
      expect(there.messages.some((message) => message.text.includes("LAPTOP_QUESTION"))).toBe(true);
      const cwd = there.thread.worktreePath!;
      const destination = path.join(boxState, "scratch");
      expect(path.dirname(cwd)).toBe(destination);
      // Starting the received thread also initializes the destination project's own memory.
      expect((yield* fs.readDirectory(destination)).toSorted()).toEqual(
        [MEMORY_FOLDER, path.basename(cwd)].toSorted(),
      );
      expect(yield* fs.readFileString(path.join(cwd, "results", "notes.md"))).toBe(notes);
      expect(yield* fs.exists(path.join(cwd, "private.txt"))).toBe(false);
      expect(yield* fs.exists(path.join(cwd, "other-thread.txt"))).toBe(false);
      const chatId = ThreadId.make("thread:empty-scratch");
      yield* fs.makeDirectory(folder);
      yield* fs.writeFileString(path.join(folder, "local.md"), "not moved");
      yield* createThread(a, folder, chatId);
      const chat = yield* a.handoff.start({
        threadId: chatId,
        environmentId: box.environmentId,
        contents: "conversation",
      });
      expect(chat.state).toBe("departed");
      if (chat.state !== "departed") return;
      const empty = yield* b.orchestrator.getThreadProjection(chat.threadId);
      expect(empty.runs).toHaveLength(0);
      expect(path.dirname(empty.thread.worktreePath!)).toBe(destination);
      expect(yield* fs.readDirectory(empty.thread.worktreePath!)).toEqual([]);
      expect(there.runs).toHaveLength(1);
    }),
  ).pipe(Effect.provide(layerTestHost));

it.live.each(["tar", "gzip"] as const)(
  "moves only this No project folder and resumes once after a lost reply (%s)",
  moveScratch,
);

it.live("rejects corrupt, nested and oversized No project archives before extraction", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const folder = path.join(root, "source");
      const destination = path.join(root, "destination");
      yield* fs.makeDirectory(folder);
      yield* fs.makeDirectory(destination);
      yield* fs.writeFileString(path.join(folder, "note"), "hello");
      const { bundlePath } = yield* HandoffScratch.pack(root, folder, root);
      const tar = yield* fs.readFile(bundlePath);
      const gzip = NodeZlib.gzipSync(tar);
      // A valid tar with trailing padding would extract successfully without the size limit.
      const oversized = Buffer.alloc(HandoffGit.MAX_HANDOFF_BUNDLE_BYTES + 1);
      oversized.set(tar);
      for (const upload of [
        gzip.subarray(0, -1),
        NodeZlib.gzipSync(gzip),
        NodeZlib.gzipSync(oversized, { level: 1 }),
        oversized,
      ]) {
        yield* fs.writeFile(bundlePath, upload);
        const error = yield* Effect.flip(HandoffScratch.unpack(bundlePath, destination));
        expect(error.code).toBe("invalid_request");
        expect(yield* fs.readDirectory(destination)).toEqual([]);
      }
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("a thread outside git does not arrive without its files", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-thread-handoff-" });
      const laptopFolder = path.join(root, "laptop-scratch");
      const boxFolder = path.join(root, "box-scratch");
      yield* fileSystem.makeDirectory(laptopFolder);
      yield* fileSystem.makeDirectory(boxFolder);
      yield* fileSystem.writeFileString(path.join(laptopFolder, "notes.md"), "# findings\n");
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxFolder, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopFolder, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopFolder);

      // The picker offers no destination it would refuse once accepted.
      expect((yield* a.handoff.options(threadId)).options).toEqual([
        {
          environmentId: box.environmentId,
          label: "Box",
          projectId: null,
          reason: "This thread's folder is not a Git repository with a commit, so it cannot move.",
        },
      ]);
      const started = yield* Effect.result(
        a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
        }),
      );
      const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
      // Either the move is refused, or the thread arrives with the folder's files.
      if (moved?.state !== "departed") {
        expect(started._tag).toBe("Failure");
        return;
      }
      const there = yield* idle(b.orchestrator, moved.threadId);
      const cwd = there.thread.worktreePath ?? boxFolder;
      expect(yield* fileSystem.exists(path.join(cwd, "notes.md"))).toBe(true);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

/** A second repository each side's project tracks beside its root, cloned from one origin. */
const makeLib = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const libOrigin = path.join(root, "lib-origin.git");
    const libSeed = path.join(root, "lib-seed");
    const laptopLib = path.join(root, "laptop-lib");
    const boxLib = path.join(root, "box-lib");
    yield* fileSystem.makeDirectory(libSeed);
    yield* git(root, ["init", "--quiet", "--bare", "--initial-branch=main", libOrigin]);
    yield* git(libSeed, ["init", "--quiet", "--initial-branch=main"]);
    yield* fileSystem.writeFileString(path.join(libSeed, "lib.ts"), "export const lib = 1;\n");
    yield* git(libSeed, ["add", "."]);
    yield* git(libSeed, ["commit", "--quiet", "-m", "start"]);
    yield* git(libSeed, ["push", "--quiet", libOrigin, "main"]);
    yield* git(root, ["clone", "--quiet", libOrigin, laptopLib]);
    yield* git(root, ["clone", "--quiet", libOrigin, boxLib]);
    return { laptopLib, boxLib };
  });

const trackLib = (project: Project, lib: string): Project => ({
  ...project,
  trackedFolders: [{ path: lib, name: "lib" }],
});

it.live("a thread does not arrive without the edits in its project's tracked repositories", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const { laptopLib, boxLib } = yield* makeLib(root);

      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns, [
        trackLib(projectAt("project:box", boxRepo), boxLib),
      ]);
      const a = yield* makeLaptop(laptopRepo, turns, undefined, undefined, undefined, [
        trackLib(projectAt("project:laptop", laptopRepo), laptopLib),
      ]);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);
      yield* fileSystem.writeFileString(
        path.join(laptopLib, "lib.ts"),
        "export const lib = 'SIBLING_EDIT';\n",
      );

      const started = yield* Effect.result(
        a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
        }),
      );
      const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
      // Either the move is refused, or the sibling's edit reaches a checkout on the box.
      if (moved?.state !== "departed") {
        expect(started._tag).toBe("Failure");
        return;
      }
      const boxFiles = yield* fileSystem.readDirectory(root, { recursive: true });
      const carried = yield* Effect.forEach(
        boxFiles.filter(
          (file) => file.endsWith("lib.ts") && !file.startsWith("laptop") && !file.includes(".git"),
        ),
        (file) => fileSystem.readFileString(path.join(root, file)),
      );
      expect(carried.some((text) => text.includes("SIBLING_EDIT"))).toBe(true);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a worktree thread is held to its own task folder's repositories", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const { laptopLib, boxLib } = yield* makeLib(root);
      // The thread's task folder: a worktree of the project folder and one of the tracked lib.
      const taskRoot = path.join(root, "task");
      const taskApp = path.join(taskRoot, "app");
      const taskLib = path.join(taskRoot, "lib");
      yield* git(laptopRepo, ["worktree", "add", "--quiet", "-b", "t3/task", taskApp]);
      yield* git(laptopLib, ["worktree", "add", "--quiet", "-b", "t3/task", taskLib]);
      const taskFolder: TaskFolder = {
        root: taskRoot,
        projectId: ProjectId.make("project:laptop"),
        projectRoot: laptopRepo,
        anchor: root,
        projectPath: taskApp,
        projectIsWorktree: true,
        repositories: [{ repositoryPath: laptopLib, worktreePath: taskLib, name: "lib" }],
      };

      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns, [
        trackLib(projectAt("project:box", boxRepo), boxLib),
      ]);
      const a = yield* makeLaptop(
        laptopRepo,
        turns,
        undefined,
        undefined,
        undefined,
        [trackLib(projectAt("project:laptop", laptopRepo), laptopLib)],
        taskFolder,
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, taskApp);
      // Someone else's work in the lib's own checkout is not this thread's to carry.
      yield* fileSystem.writeFileString(path.join(laptopLib, "notes.md"), "unrelated\n");
      yield* fileSystem.writeFileString(
        path.join(taskLib, "lib.ts"),
        "export const lib = 'SIBLING_EDIT';\n",
      );
      const move = a.handoff.start({
        threadId,
        environmentId: box.environmentId,
        projectId: ProjectId.make("project:box"),
      });

      const refused = yield* Effect.flip(move);
      expect(refused.message).toContain("Tracked repository lib has uncommitted changes");
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).not.toBe(
        "departed",
      );

      // A stash is saved work, not a change left in the working tree.
      yield* git(taskLib, ["config", "status.showStash", "true"]);
      yield* git(taskLib, ["stash", "push", "--quiet"]);
      yield* move;
      const departed = yield* until(
        a.orchestrator,
        threadId,
        (projection) => projection.thread.handoff?.state === "departed",
      );
      expect(departed.thread.handoff?.state).toBe("departed");
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a thread moved over a limited link stays fenced until its user there adopts it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "auto");
      yield* seedThread(a, laptopRepo);
      yield* git(laptopRepo, ["checkout", "--quiet", "-b", "fix/login"]);

      const moved = yield* a.handoff.start({ threadId, environmentId: box.environmentId });
      if (moved.state !== "departed") return yield* Effect.die("not departed");
      const origin = b.orchestrator
        .getThreadProjection(moved.threadId)
        .pipe(Effect.map((projection) => projection.thread.linkOrigin));
      // The box cannot tell that a person accepted the move, so the link's fence holds.
      const arrived = yield* origin;
      // The thread ran in full access on the laptop; here it gets the most its link allows.
      expect((yield* b.orchestrator.getThreadProjection(moved.threadId)).thread.runtimeMode).toBe(
        "auto",
      );
      expect(arrived?.access).toBe("auto");
      expect(arrived !== undefined && linkOriginIsFenced(arrived)).toBe(true);

      const adopt = b.orchestrator.dispatch({
        type: "thread.link-origin.adopt",
        commandId: CommandId.make("command:adopt"),
        threadId: moved.threadId,
      });
      yield* adopt;
      const adopted = yield* origin;
      expect(adopted).toMatchObject({ access: "auto", adopted: true });
      expect(adopted !== undefined && linkOriginIsFenced(adopted)).toBe(false);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a thread still held to a limited link cannot be moved on until it is adopted", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      // The link onward is broader than the one this thread came in over.
      yield* linkTo(a.links, b, "full-access");
      yield* a.orchestrator.dispatch({
        type: "thread.create",
        createdBy: "agent",
        creationSource: "mcp",
        commandId: CommandId.make("command:create:fenced"),
        threadId,
        projectId: ProjectId.make("project:laptop"),
        title: "Came over a limited link",
        modelSelection,
        runtimeMode: "auto",
        interactionMode: "default",
        branch: null,
        worktreePath: laptopRepo,
        linkOrigin: { sessionId: "session-elsewhere", label: "Elsewhere", access: "auto" },
      });

      const refused = yield* a.handoff
        .start({ threadId, environmentId: box.environmentId })
        .pipe(Effect.flip);
      expect(refused.message).toContain("started over a limited link");
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toBeUndefined();

      yield* a.orchestrator.dispatch({
        type: "thread.link-origin.adopt",
        commandId: CommandId.make("command:adopt:fenced"),
        threadId,
      });
      const moved = yield* a.handoff.start({ threadId, environmentId: box.environmentId });
      expect(moved.state).toBe("departed");
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live.each([{ lost: 0 }, { lost: 1 }])(
  "a move refused because the branch diverged releases the source thread after $lost lost import replies",
  ({ lost }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(
          laptopRepo,
          turns,
          undefined,
          Array.from({ length: lost }, () => lostImportReply),
        );
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, laptopRepo);
        // The box has its own commit on the branch the laptop's thread is on.
        yield* git(laptopRepo, ["checkout", "--quiet", "-b", "fix/login"]);
        yield* fileSystem.writeFileString(
          path.join(laptopRepo, "app.ts"),
          "export const version = 2;\n",
        );
        yield* git(laptopRepo, ["commit", "--quiet", "-am", "laptop fix"]);
        yield* git(boxRepo, ["checkout", "--quiet", "-b", "fix/login"]);
        yield* fileSystem.writeFileString(path.join(boxRepo, "box.ts"), "export const b = 1;\n");
        yield* git(boxRepo, ["add", "."]);
        yield* git(boxRepo, ["commit", "--quiet", "-m", "box fix"]);
        yield* git(boxRepo, ["checkout", "--quiet", "main"]);

        const failed = yield* a.handoff
          .start({ threadId, environmentId: box.environmentId })
          .pipe(Effect.flip);
        expect(failed.message).toContain("commits the handed-off work lacks");
        const here = yield* a.orchestrator.getThreadProjection(threadId);
        expect(here.thread.handoff).toMatchObject({ state: "failed" });
        // Released: the thread takes turns here again.
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:send:after-failure"),
          threadId,
          messageId: MessageId.make("message:after-failure"),
          text: "Keep going here then.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        // Nothing was created on the box.
        expect(
          (yield* b.orchestrator.getShellSnapshot()).threads.filter((shell) =>
            shell.title.includes("Flaky"),
          ),
        ).toEqual([]);
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live("a move stays closed here when the link ends after its import reply was lost", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns, undefined, [lostImportReply, linkRefused]);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);

      yield* a.handoff.start({ threadId, environmentId: box.environmentId }).pipe(Effect.flip);
      // The box took the thread, and the laptop can no longer ask it.
      expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(1);
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
        "departing",
      );
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a refused retry of a move whose import reply was lost releases the source thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);
      // The box has its own commit on the branch, so it refuses every import.
      yield* git(laptopRepo, ["checkout", "--quiet", "-b", "fix/login"]);
      yield* fileSystem.writeFileString(path.join(laptopRepo, "app.ts"), "export const v = 2;\n");
      yield* git(laptopRepo, ["commit", "--quiet", "-am", "laptop fix"]);
      yield* git(boxRepo, ["checkout", "--quiet", "-b", "fix/login"]);
      yield* fileSystem.writeFileString(path.join(boxRepo, "box.ts"), "export const b = 1;\n");
      yield* git(boxRepo, ["add", "."]);
      yield* git(boxRepo, ["commit", "--quiet", "-m", "box fix"]);
      yield* git(boxRepo, ["checkout", "--quiet", "main"]);
      // What an earlier attempt whose import reply was lost leaves behind.
      yield* a.orchestrator.dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make("command:handoff:fenced"),
        threadId,
        expected: null,
        handoff: {
          state: "departing",
          handoffId: "fenced-move",
          environmentId: box.environmentId,
          label: "Box",
          projectId: ProjectId.make("project:box"),
          confirmingImport: true,
        },
      });

      yield* a.handoff.start_();
      yield* until(a.orchestrator, threadId, ({ thread }) => thread.handoff?.state === "failed");
      expect(
        (yield* b.orchestrator.getShellSnapshot()).threads.filter((shell) =>
          shell.title.includes("Flaky"),
        ),
      ).toEqual([]);

      // Dismissing the failure clears it on the thread, so it closes on every client.
      yield* a.handoff.cancel({ threadId, handoffId: "fenced-move" });
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toBeUndefined();
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a move a restart left on an archived thread settles once it is unarchived", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* createThread(a, laptopRepo);
      yield* a.orchestrator.dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make("command:handoff:archived"),
        threadId,
        expected: null,
        handoff: {
          state: "departing",
          handoffId: "archived-move",
          environmentId: box.environmentId,
          label: "Box",
          projectId: ProjectId.make("project:box"),
          confirmingImport: true,
        },
      });
      // A move to an environment that is gone fails at once, which marks the sweep's pass.
      const active = ThreadId.make("thread:laptop-active");
      yield* createThread(a, laptopRepo, active);
      yield* a.orchestrator.dispatch({
        type: "thread.handoff.update",
        commandId: CommandId.make("command:handoff:active"),
        threadId: active,
        expected: null,
        handoff: {
          state: "departing",
          handoffId: "active-move",
          environmentId: EnvironmentId.make("environment-gone"),
          label: "Gone",
        },
      });
      yield* a.orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("command:archive"),
        threadId,
      });

      yield* a.handoff.start_();
      yield* until(a.orchestrator, active, ({ thread }) => thread.handoff?.state !== "departing");
      expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
        "departing",
      );
      yield* a.orchestrator.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("command:unarchive"),
        threadId,
      });
      yield* until(a.orchestrator, threadId, ({ thread }) => thread.handoff?.state !== "departing");
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live("a stalled upload does not block another thread's accepted move", () =>
  Effect.gen(function* () {
    const uploadStarted = Promise.withResolvers<void>();
    let stalled = false;
    const wrapFetch =
      (next: typeof globalThis.fetch): typeof globalThis.fetch =>
      (input, init) => {
        if (
          !stalled &&
          new URL(String(input)).pathname.startsWith(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`)
        ) {
          stalled = true;
          uploadStarted.resolve();
          return new Promise((_, reject) => {
            const signal = init?.signal;
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        return next(input, init);
      };
    yield* Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo, origin, forgeUrl } = yield* makeRepos;
        yield* git(laptopRepo, ["checkout", "-qb", "move-branch"]);
        const healthyRepo = path.join(root, "healthy");
        yield* git(root, ["clone", "--quiet", origin, healthyRepo]);
        yield* git(healthyRepo, ["remote", "set-url", "origin", forgeUrl]);
        yield* git(healthyRepo, ["config", `url.${origin}.insteadOf`, forgeUrl]);
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const healthy = descriptorOf("environment-healthy", "Healthy box");
        const secondServer = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
        const c = yield* serveBox(
          healthyRepo,
          path.join(root, "healthy-state"),
          turns,
          undefined,
          healthy,
        ).pipe(Effect.provideContext(secondServer));
        const releases = yield* Queue.unbounded<void>();
        const a = yield* makeLaptop(laptopRepo, turns, Queue.take(releases));
        yield* linkTo(a.links, b, "full-access");
        yield* linkTo(a.links, c, "full-access");
        yield* a.handoff.start_();

        const acceptDuringTurn = Effect.fnUntraced(function* (
          id: ThreadId,
          environmentId: EnvironmentId,
        ) {
          yield* createThread(a, laptopRepo, id);
          yield* a.orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:send:${id}`),
            threadId: id,
            messageId: MessageId.make(`message:${id}`),
            text: "Move this thread after you finish.",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          });
          yield* until(a.orchestrator, id, (p) => p.runs.some((run) => run.status === "running"));
          yield* a.handoff.propose(
            {
              environmentId: laptop.environmentId,
              requestNamespace: id,
              thread: {
                threadId: id,
                providerSessionId: id,
                providerInstanceId: modelSelection.instanceId,
              },
              client: undefined,
              capabilities: new Set(["orchestration"]),
              issuedAt: 0,
            },
            { environmentId },
          );
          const { turnItems } = yield* a.orchestrator.getThreadProjection(id);
          const card = turnItems.find((item) => item.type === "handoff_request");
          if (card === undefined) return yield* Effect.die("No move card");
          const move = yield* a.handoff.start({
            threadId: id,
            environmentId,
            projectId: ProjectId.make("project:box"),
            turnItemId: card.id,
          });
          expect(move.state).toBe("pending");
          yield* Queue.offer(releases, undefined);
        });

        yield* acceptDuringTurn(threadId, box.environmentId);
        yield* Effect.promise(() => uploadStarted.promise);
        const probesBefore = yield* Ref.get(b.probes);
        yield* Ref.set(c.descriptor, { ...healthy, label: "Renamed box" });
        const second = ThreadId.make("thread:laptop-other");
        yield* acceptDuringTurn(second, healthy.environmentId);
        expect(yield* Ref.get(b.probes)).toBe(probesBefore);
        yield* idle(a.orchestrator, second);
        yield* until(a.orchestrator, second, (p) => p.thread.handoff?.state === "departed").pipe(
          Effect.timeoutOption("10 seconds"),
        );
        const { thread } = yield* a.orchestrator.getThreadProjection(second);
        expect(thread.handoff).toMatchObject({ state: "departed", label: "Renamed box" });
      }),
    ).pipe(Effect.provideService(WrapFetch, wrapFetch));
  }).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "an agent's move waits for the user to accept and for its turn to end, and a message before then cancels it",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        yield* git(boxRepo, ["remote", "remove", "origin"]);
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        // The laptop's turns stay open until the test lets one finish; each
        // release lets exactly one waiting turn end.
        const releases = yield* Queue.unbounded<void>();
        const hold = Queue.take(releases);
        const releaseTurn = Queue.offer(releases, undefined);
        const a = yield* makeLaptop(laptopRepo, turns, hold);
        yield* linkTo(a.links, b, "full-access");
        yield* a.handoff.start_();
        yield* createThread(a, laptopRepo);
        expect((yield* a.handoff.options(threadId)).options).toMatchObject([
          { environmentId: box.environmentId, projectId: null, projectSelectionRequired: true },
        ]);
        const send = (id: string, text: string) =>
          a.orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:send:${id}`),
            threadId,
            messageId: MessageId.make(`message:${id}`),
            text,
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          });
        const handoffState = a.orchestrator
          .getThreadProjection(threadId)
          .pipe(Effect.map((projection) => projection.thread.handoff?.state ?? null));
        // The agent only asks, with a card in its turn; the user answers it in a client.
        const propose = (input: Parameters<typeof a.handoff.propose>[1]) =>
          a.handoff.propose(
            {
              environmentId: laptop.environmentId,
              requestNamespace: "test",
              thread: {
                threadId,
                providerSessionId: "session",
                providerInstanceId: modelSelection.instanceId,
              },
              client: undefined,
              capabilities: new Set(["orchestration"]),
              issuedAt: 0,
            },
            input,
          );
        const askToMove = propose({
          environmentId: EnvironmentId.make("unlinked-suggestion"),
          continuationPrompt: "SELF_HANDOFF_CONTINUE: run the e2e suite there.",
        });
        const cards = a.orchestrator
          .getThreadProjection(threadId)
          .pipe(
            Effect.map((projection) =>
              projection.turnItems.flatMap((item) =>
                item.type === "handoff_request"
                  ? [{ id: item.id, status: item.handoffStatus }]
                  : [],
              ),
            ),
          );
        const openCard = cards.pipe(
          Effect.map((all) => all.filter((card) => card.status === "pending")),
          Effect.flatMap((open) =>
            open.length === 1 ? Effect.succeed(open[0]!.id) : Effect.die("not one open card"),
          ),
        );
        const accept = Effect.flatMap(openCard, (turnItemId) =>
          a.handoff.start({
            threadId,
            environmentId: box.environmentId,
            projectId: ProjectId.make("project:box"),
            turnItemId,
          }),
        );
        const runTurn = (id: string, text: string) =>
          send(id, text).pipe(
            Effect.andThen(
              until(a.orchestrator, threadId, (projection) =>
                projection.runs.some((run) => run.status === "running"),
              ),
            ),
          );

        // Mid-turn, the agent asks to move: nothing moves yet.
        yield* runTurn("turn-1", "Wrap up and move this to the box.");
        // A project here is not a move between machines: no card, and the agent hears why.
        for (const input of [
          { projectId: ProjectId.make("project:laptop") },
          { environmentId: laptop.environmentId },
        ]) {
          const refused = yield* propose(input).pipe(Effect.flip);
          expect(refused).toMatchObject({ reason: "refused" });
          expect(refused.message).toContain("Move to project");
        }
        expect(yield* cards).toEqual([]);
        expect(yield* askToMove).toMatchObject({ environmentId: "unlinked-suggestion" });
        expect(yield* handoffState).toBe(null);
        expect((yield* accept).state).toBe("pending");
        expect((yield* cards).map((card) => card.status)).toEqual(["accepted"]);
        const [accepted] = (yield* a.orchestrator.getThreadProjection(threadId)).turnItems.filter(
          (item) => item.type === "handoff_request",
        );
        if (accepted?.runId == null || accepted.nodeId == null) {
          return yield* Effect.die("The accepted card lost its run or node.");
        }
        const lateDecline = yield* Effect.flip(
          a.orchestrator.dispatch({
            type: "handoff_request.record",
            commandId: CommandId.make("command:handoff:late-decline"),
            threadId,
            runId: accepted.runId,
            nodeId: accepted.nodeId,
            turnItemId: accepted.id,
            handoffStatus: "declined",
          }),
        );
        expect(lateDecline).toMatchObject({
          cause: "This request to move the thread was already answered.",
        });
        // An agent the user works through steers the same turn before it ends:
        // new instructions win.
        yield* until(a.orchestrator, threadId, (projection) =>
          projection.providerTurns.some((turn) => turn.status === "running"),
        );
        const running = (yield* a.orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.status === "running",
        );
        if (running === undefined) return yield* Effect.die("no running turn");
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "agent",
          creationSource: "web",
          commandId: CommandId.make("command:send:steer"),
          threadId,
          messageId: MessageId.make("message:steer"),
          text: "Actually, stay here.",
          attachments: [],
          dispatchMode: { type: "steer_active", targetRunId: running.id },
        });
        yield* releaseTurn;
        yield* until(
          a.orchestrator,
          threadId,
          (projection) => projection.thread.handoff === undefined,
        );
        yield* idle(a.orchestrator, threadId);
        expect(yield* handoffState).toBe(null);

        // A message queued behind the turn calls the move off too, and then gets its turn.
        yield* runTurn("turn-queued", "Ask once more.");
        yield* askToMove;
        expect((yield* accept).state).toBe("pending");
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:send:queued"),
          threadId,
          messageId: MessageId.make("message:queued"),
          text: "Do this here instead.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
        });
        yield* releaseTurn;
        yield* until(
          a.orchestrator,
          threadId,
          (projection) =>
            projection.thread.handoff === undefined &&
            projection.runs.some(
              (run) => run.userMessageId === "message:queued" && run.status === "running",
            ),
        );
        yield* releaseTurn;
        yield* idle(a.orchestrator, threadId);

        // Declined, the thread stays and the card cannot be answered again. A newer ask
        // replaces one still open.
        yield* runTurn("turn-2", "Ask again.");
        yield* askToMove;
        const declined = yield* openCard;
        yield* a.handoff.cancel({ threadId, turnItemId: declined });
        const rejectedMove = yield* Effect.flip(
          a.orchestrator.dispatch({
            type: "thread.handoff.update",
            commandId: CommandId.make("command:handoff:declined"),
            threadId,
            expected: null,
            handoff: {
              state: "pending",
              handoffId: "declined-move",
              environmentId: box.environmentId,
              label: "Box",
              projectId: ProjectId.make("project:box"),
              acceptedAt: "2026-01-01T00:00:00.000Z",
            },
            acceptRequestId: declined,
          }),
        );
        expect(rejectedMove).toMatchObject({
          cause: "This request to move the thread was already answered.",
        });
        expect(yield* handoffState).toBe(null);
        expect(
          yield* Effect.flip(a.handoff.cancel({ threadId, turnItemId: declined })),
        ).toMatchObject({ reason: "refused" });
        yield* askToMove;
        yield* askToMove;
        expect((yield* cards).map((card) => card.status)).toEqual([
          "accepted",
          "accepted",
          "declined",
          "cancelled",
          "pending",
        ]);
        // An unanswered ask moves nothing and holds nothing up: the thread still takes turns.
        yield* releaseTurn;
        yield* idle(a.orchestrator, threadId);
        expect(yield* handoffState).toBe(null);
        yield* runTurn("turn-3", "Now move it.");
        // Accepted with nothing after it: it moves once the turn ends.
        expect((yield* accept).state).toBe("pending");
        // Settling it while the turn still runs, as a restart's sweep does, leaves it waiting.
        yield* a.handoff.settle(threadId);
        expect(yield* handoffState).toBe("pending");
        yield* releaseTurn;
        yield* until(
          a.orchestrator,
          threadId,
          (projection) => projection.thread.handoff?.state === "departed",
        );
        const moved = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff;
        if (moved?.state !== "departed") return yield* Effect.die("not departed");
        yield* idle(b.orchestrator, moved.threadId);
        // The box's first turn is the agent's own continuation.
        expect((yield* Ref.get(turns)).at(-1)?.text).toContain("SELF_HANDOFF_CONTINUE");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live("a move accepted while startup recovery runs departs when its turn ends", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      yield* git(boxRepo, ["remote", "remove", "origin"]);
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const turnEnds = yield* Deferred.make<void>();
      // The startup sweep stops once it has seen the turn still running.
      const sweepSawTurn = yield* Deferred.make<void>();
      const sweepResumes = yield* Deferred.make<void>();
      const pauseSweep = yield* Ref.make(false);
      const a = yield* makeLaptop(
        laptopRepo,
        turns,
        Deferred.await(turnEnds),
        undefined,
        undefined,
        undefined,
        undefined,
        Ref.getAndSet(pauseSweep, false).pipe(
          Effect.flatMap((pause) =>
            pause
              ? Deferred.succeed(sweepSawTurn, undefined).pipe(
                  Effect.andThen(Deferred.await(sweepResumes)),
                )
              : Effect.void,
          ),
        ),
      );
      yield* linkTo(a.links, b, "full-access");
      yield* createThread(a, laptopRepo);
      yield* a.orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:send:startup"),
        threadId,
        messageId: MessageId.make("message:startup"),
        text: "Move this to the box.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      yield* until(a.orchestrator, threadId, (projection) =>
        projection.runs.some((run) => run.status === "running"),
      );
      yield* a.handoff.propose(
        {
          environmentId: laptop.environmentId,
          requestNamespace: "test",
          thread: {
            threadId,
            providerSessionId: "session",
            providerInstanceId: modelSelection.instanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        },
        { environmentId: box.environmentId, continuationPrompt: "SELF_HANDOFF_CONTINUE" },
      );
      const card = (yield* a.orchestrator.getThreadProjection(threadId)).turnItems.find(
        (item) => item.type === "handoff_request",
      );
      if (card === undefined) return yield* Effect.die("no card");
      const accepted = yield* a.handoff.start({
        threadId,
        environmentId: box.environmentId,
        projectId: ProjectId.make("project:box"),
        turnItemId: card.id,
      });
      expect(accepted.state).toBe("pending");

      yield* Ref.set(pauseSweep, true);
      // The turn ends after the sweep looked and before the server watches turns end.
      yield* a.handoff.start_();
      yield* Deferred.await(sweepSawTurn);
      yield* Deferred.succeed(turnEnds, undefined);
      // Its checkpoint lands too: that settles the run once more, and a watcher would see it.
      yield* until(a.orchestrator, threadId, (projection) =>
        projection.runs.every((run) => run.checkpointId != null),
      );
      yield* Deferred.succeed(sweepResumes, undefined);
      yield* until(
        a.orchestrator,
        threadId,
        (projection) => projection.thread.handoff?.state === "departed",
      );
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

const encodeTurnItem = Schema.encodeUnknownEffect(OrchestrationV2TurnItem);
/** A move card as clients built before `failure` decode it. */
const decodeBeforeFailure = Schema.decodeUnknownEffect(
  Schema.Struct({
    type: Schema.Literal("handoff_request"),
    handoffStatus: Schema.Literals(["pending", "accepted", "declined", "cancelled"]),
  }),
);

it.live("an agent's accepted move that then fails does not read as accepted", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-thread-handoff-" });
      // A folder with no commit: the move is refused only once it departs.
      const laptopFolder = path.join(root, "laptop-scratch");
      const boxFolder = path.join(root, "box-scratch");
      yield* fileSystem.makeDirectory(laptopFolder);
      yield* fileSystem.makeDirectory(boxFolder);
      yield* git(laptopFolder, ["init", "--quiet", "--initial-branch=main"]);
      yield* fileSystem.writeFileString(path.join(laptopFolder, "notes.md"), "# findings\n");
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxFolder, path.join(root, "box-state"), turns);
      const releases = yield* Queue.unbounded<void>();
      const a = yield* makeLaptop(laptopFolder, turns, Queue.take(releases));
      yield* linkTo(a.links, b, "full-access");
      yield* a.handoff.start_();
      yield* createThread(a, laptopFolder);
      yield* a.orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:send:move-fails"),
        threadId,
        messageId: MessageId.make("message:move-fails"),
        text: "Move this to the box.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      yield* until(a.orchestrator, threadId, (projection) =>
        projection.runs.some((run) => run.status === "running"),
      );
      yield* a.handoff.propose(
        {
          environmentId: laptop.environmentId,
          requestNamespace: "test",
          thread: {
            threadId,
            providerSessionId: "session",
            providerInstanceId: modelSelection.instanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        },
        { environmentId: box.environmentId },
      );
      const card = a.orchestrator.getThreadProjection(threadId).pipe(
        Effect.map((projection) =>
          projection.turnItems.find((item) => item.type === "handoff_request"),
        ),
        Effect.filterOrElse(
          (item) => item !== undefined,
          () => Effect.die("no card"),
        ),
      );
      expect(
        (yield* a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
          turnItemId: (yield* card).id,
        })).state,
      ).toBe("pending");
      yield* Queue.offer(releases, undefined);
      const failed = yield* until(
        a.orchestrator,
        threadId,
        (projection) => projection.thread.handoff?.state === "failed",
      );
      expect(failed.thread.handoff).toMatchObject({ state: "failed" });
      // The agent that asked reads the card, not the thread's move: it must carry the failure.
      const lastError =
        failed.thread.handoff?.state === "failed" ? failed.thread.handoff.lastError : "";
      expect(yield* card).toMatchObject({ handoffStatus: "accepted", failure: lastError });
      // Clients built before `failure` existed still decode the card: they knew only these statuses.
      const encoded = yield* encodeTurnItem(yield* card);
      expect(yield* decodeBeforeFailure(encoded)).toEqual({
        type: "handoff_request",
        handoffStatus: "accepted",
      });
      // The agent ended its turn waiting for the move, so the failure wakes it.
      const woken = yield* until(a.orchestrator, threadId, (projection) =>
        projection.messages.some((message) => message.notification?.outcome === "failed"),
      );
      expect(
        woken.messages.find((message) => message.notification?.outcome === "failed")?.text,
      ).toContain(lastError);
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "a conversation survives truncation and lost replies with its own attachments, without an automatic turn",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "move-files-" });
        const from = path.join(root, "from");
        const to = path.join(root, "to");
        yield* fs.makeDirectory(from);
        yield* fs.makeDirectory(to);
        yield* fs.writeFileString(path.join(from, "stay.txt"), "local");
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(to, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(
          from,
          yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
          undefined,
          [lostImportReply, lostImportReply],
        );
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, from);
        const seeded = yield* a.orchestrator.getThreadProjection(threadId);
        const asked = seeded.turnItems.find((item) => item.type === "user_message")!;
        const image = {
          type: "image" as const,
          id: createAttachmentId(threadId)!,
          name: "map.png",
          mimeType: "image/png",
          sizeBytes: 4,
        };
        const file = {
          type: "file" as const,
          id: createAttachmentId(threadId, "txt")!,
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 6,
        };
        const missing = { ...file, id: createAttachmentId(threadId, "txt")!, name: "absent.txt" };
        const large = {
          ...missing,
          id: createAttachmentId(threadId, "txt")!,
          name: "large.txt",
          sizeBytes: 60 * 1024 * 1024,
        };
        const stored = (attachment: typeof image | typeof file) =>
          resolveAttachmentPath({ attachmentsDir: a.attachmentsDir, attachment })!;
        yield* fs.writeFileString(stored(image), "abcd");
        yield* fs.writeFileString(stored(file), "secret");
        const rows = [
          ...Array.from({ length: 22 }, (_, i) => ({
            text: ("history " + i).padEnd(198000, "x"),
            attachments: [],
          })),
          { text: "", attachments: [image] },
          {
            text: "RECENT [Notes](t3-context://v1/file/notes)",
            attachments: [missing, file, image, large],
            context: {
              version: 1 as const,
              records: [
                {
                  kind: "file" as const,
                  version: 1 as const,
                  contextId: ComposerContextId.make("notes"),
                  label: "Notes",
                  attachmentId: file.id,
                  name: file.name,
                  mimeType: file.mimeType,
                  sizeBytes: file.sizeBytes,
                },
              ],
            },
          },
        ];
        const now = yield* DateTime.now;
        yield* a.sink.write({
          events: rows.map((row, index) => ({
            type: "turn-item.updated" as const,
            threadId,
            id: EventId.make("event:files:" + index),
            occurredAt: now,
            payload: {
              ...asked,
              ...row,
              id: TurnItemId.make("item:files:" + index),
              messageId: MessageId.make("message:files:" + index),
              ordinal: index + 100,
            },
          })),
        });
        const preview = yield* a.handoff.options(threadId, true);
        expect(preview.summary).toMatchObject({
          attachmentCount: 3,
          truncated: true,
          skippedAttachments: [
            { name: "absent.txt", reason: "missing" },
            { name: "large.txt", reason: "too_large" },
          ],
        });
        yield* Effect.flip(
          a.handoff.start({
            threadId,
            environmentId: box.environmentId,
            projectId: ProjectId.make("project:box"),
            contents: "conversation",
          }),
        );
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "departing",
        );
        yield* fs.remove(stored(image));
        yield* a.handoff.settle(threadId);
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "departed",
        );
        const { threads } = yield* b.orchestrator.getShellSnapshot();
        expect(threads).toHaveLength(1);
        const id = threads[0]!.id;
        const moved = yield* b.orchestrator.getThreadProjection(id);
        expect(moved.runs).toHaveLength(0);
        expect(moved.thread.worktreePath).toBeNull();
        expect(yield* fs.exists(path.join(to, "stay.txt"))).toBe(false);
        expect(moved.messages).toHaveLength(preview.summary!.messageCount + 1);
        const last = moved.messages.slice(-3);
        expect(last[0]).toMatchObject({
          text: "",
          attachments: [{ name: image.name, type: "image" }],
        });
        expect(last[1]?.attachments).toMatchObject([{ name: file.name }, { name: image.name }]);
        const received = last[1]!.attachments[0]!;
        expect(received.id).not.toBe(file.id);
        expect(last[1]?.context?.records[0]).toMatchObject({ attachmentId: received.id });
        expect(last[2]?.text).toContain("截断");
        expect(last[2]?.text).toContain("absent.txt");
        expect(last[2]?.text).toContain("large.txt");
        expect(last[2]?.text).toContain("50 MB");
        expect(last[2]?.text).toContain("t3-thread://");
        const local = resolveAttachmentPath({
          attachmentsDir: b.attachmentsDir,
          attachment: received,
        })!;
        expect(yield* fs.readFileString(local)).toBe("secret");
        expect(
          yield* fs.readFileString(
            resolveAttachmentPath({
              attachmentsDir: b.attachmentsDir,
              attachment: last[0]!.attachments[0]!,
            })!,
          ),
        ).toBe("abcd");
        expect(yield* fs.readDirectory(b.attachmentsDir)).toHaveLength(3);
        yield* b.orchestrator.dispatch({
          type: "message.dispatch",
          threadId: id,
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:continue"),
          messageId: MessageId.make("message:continue"),
          text: "read the notes",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        yield* idle(b.orchestrator, id);
        const [turn] = yield* Ref.get(turns);
        expect(turn?.text).toContain("RECENT");
        expect(turn?.text).toContain(local);
        expect(turn?.text).not.toContain(a.attachmentsDir);
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

const addUserImage = (a: Effect.Success<ReturnType<typeof makeLaptop>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const asked = (yield* a.orchestrator.getThreadProjection(threadId)).turnItems.find(
      (item) => item.type === "user_message",
    )!;
    const image = {
      type: "image" as const,
      id: createAttachmentId(threadId)!,
      name: "map.png",
      mimeType: "image/png",
      sizeBytes: 4,
    };
    yield* fs.writeFileString(
      resolveAttachmentPath({ attachmentsDir: a.attachmentsDir, attachment: image })!,
      "abcd",
    );
    yield* a.sink.write({
      events: [
        {
          type: "turn-item.updated",
          threadId,
          id: EventId.make("event:files:legacy"),
          occurredAt: yield* DateTime.now,
          payload: { ...asked, attachments: [image] },
        },
      ],
    });
  });

it.live(
  "a peer refusing messageAttachments does not receive a stripped retry or lock the sender",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "move-refused-" });
        const from = path.join(root, "from");
        const to = path.join(root, "to");
        yield* fs.makeDirectory(from);
        yield* fs.makeDirectory(to);
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(to, path.join(root, "box-state"), turns);
        const cleaning = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const a = yield* makeLaptop(
          from,
          turns,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          "messageAttachments",
          {
            discard: Deferred.succeed(cleaning, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
          },
        );
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, from);
        yield* addUserImage(a);
        expect((yield* a.handoff.options(threadId, true)).options[0]?.reasonCode).toBe(
          "update_required",
        );
        const move = yield* a.handoff
          .start({
            threadId,
            environmentId: box.environmentId,
            projectId: ProjectId.make("project:box"),
            contents: "conversation",
          })
          .pipe(Effect.flip, Effect.forkScoped);
        yield* Deferred.await(cleaning);
        const duringCleanup = (yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff
          ?.state;
        yield* Deferred.succeed(release, undefined);
        const reason = yield* Fiber.join(move);
        expect(duringCleanup).toBe("failed");
        expect(reason.message).toContain("更新");
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "failed",
        );
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(0);
        expect(yield* fs.readDirectory(b.attachmentsDir)).toEqual([]);
        yield* a.orchestrator.dispatch({
          type: "message.dispatch",
          threadId,
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:again"),
          messageId: MessageId.make("message:again"),
          text: "stay here",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        expect(
          (yield* idle(a.orchestrator, threadId)).messages.some((m) => m.text === "stay here"),
        ).toBe(true);
        const plain = ThreadId.make("thread:plain");
        yield* createThread(a, from, plain);
        expect((yield* a.handoff.options(plain, true)).options[0]?.reasonCode).toBeUndefined();
        const moved = yield* a.handoff.start({
          threadId: plain,
          environmentId: box.environmentId,
          projectId: ProjectId.make("project:box"),
          contents: "conversation",
        });
        expect(moved.state).toBe("departed");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "moves from a wrapper to its clone and back to the inner repository, including checkout recreation",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const wrapper = path.join(root, "wrapper");
        const repo = path.join(wrapper, "app");
        yield* fs.makeDirectory(wrapper);
        yield* fs.rename(laptopRepo, repo);
        yield* fs.writeFileString(path.join(repo, "local.ts"), "not pushed");
        yield* git(repo, ["add", "local.ts"]);
        yield* git(repo, ["commit", "-qm", "local"]);
        yield* fs.writeFileString(path.join(repo, "app.ts"), "local changes");
        const tip = (yield* git(repo, ["rev-parse", "HEAD"])).trim();
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const second = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
        const a = yield* serveBox(
          wrapper,
          path.join(root, "laptop-state"),
          turns,
          [projectAt("project:laptop", wrapper)],
          laptop,
        ).pipe(Effect.provideContext(second));
        const send = yield* a.asSender;
        const back = yield* b.asSender;
        yield* linkTo(send.links, b, "full-access");
        yield* linkTo(back.links, a, "full-access");
        yield* seedThread(send, wrapper);
        const preview = yield* send.handoff.options(threadId, true);
        const source = yield* fs.realPath(repo);
        expect(preview.summary?.repositories).toMatchObject([
          { path: source, selectable: true, uncommitted: 1, unpushed: 1 },
        ]);
        expect(preview.options[0]?.repositoryMatches).toMatchObject([
          { repositoryPath: source, projects: [{ id: "project:box" }] },
        ]);
        const moved = yield* send.handoff.start({
          threadId,
          environmentId: box.environmentId,
          contents: "full",
          repositoryPath: source,
        });
        expect(moved.state).toBe("departed");
        if (moved.state !== "departed") return;
        const there = yield* idle(b.orchestrator, moved.threadId);
        const checkout = there.thread.worktreePath!;
        expect(checkout).not.toBe(boxRepo);
        expect((yield* git(checkout, ["rev-parse", "HEAD"])).trim()).toBe(tip);
        expect(yield* fs.readFileString(path.join(checkout, "app.ts"))).toBe("local changes");
        expect(yield* fs.exists(path.join(boxRepo, "local.ts"))).toBe(false);
        // The existing first turn initializes project memory in a fresh test project.
        expect(
          yield* git(boxRepo, ["status", "--short", "--", ".", ":(exclude)" + MEMORY_FOLDER]),
        ).toBe("");
        yield* fs.writeFileString(path.join(checkout, "app.ts"), "edited on the other machine");
        const options = yield* back.handoff.options(moved.threadId, true);
        expect(options.options[0]?.repositoryMatches).toMatchObject([
          { projects: [{ id: "project:laptop" }] },
        ]);
        const returned = yield* back.handoff.start({
          threadId: moved.threadId,
          environmentId: laptop.environmentId,
          contents: "full",
        });
        expect(returned.state).toBe("departed");
        if (returned.state !== "departed") return;
        const home = yield* idle(a.orchestrator, returned.threadId);
        const copy = home.thread.worktreePath!;
        expect(yield* fs.readFileString(path.join(copy, "app.ts"))).toBe(
          "edited on the other machine",
        );
        expect(yield* fs.readFileString(path.join(repo, "app.ts"))).toBe("local changes");
        expect(yield* fs.exists(path.join(wrapper, ".git"))).toBe(false);
        expect(yield* git(repo, ["worktree", "list", "--porcelain"])).toContain(
          yield* fs.realPath(copy),
        );
        yield* git(repo, ["worktree", "remove", "--force", copy]);
        expect(yield* fs.exists(copy)).toBe(false);
        const restored = yield* send.restore(home.thread);
        expect(
          yield* send.launches.childWorktreeRepositories({
            projectId: home.thread.projectId,
            parentWorktreePath: copy,
          }),
        ).toEqual([{ path: repo }]);
        expect(restored?.worktreePath).toBe(copy);
        expect((yield* git(copy, ["rev-parse", "HEAD"])).trim()).toBe(tip);
        expect(yield* fs.readFileString(path.join(copy, "local.ts"))).toBe("not pushed");
        // A manual deletion leaves the later detached tip in the Git registration.
        yield* git(copy, ["commit", "--quiet", "--allow-empty", "-m", "later work"]);
        const latest = yield* git(copy, ["rev-parse", "HEAD"]);
        yield* fs.remove(copy, { recursive: true });
        yield* send.restore(home.thread);
        expect(yield* git(copy, ["rev-parse", "HEAD"])).toBe(latest);
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "moves only the chosen direct child and reports untouched siblings and deeper repositories",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const wrapper = path.join(root, "wrapper");
        const repo = path.join(wrapper, "app");
        yield* fs.makeDirectory(wrapper);
        yield* fs.rename(laptopRepo, repo);
        const other = [
          path.join(wrapper, "lib"),
          path.join(wrapper, "docs"),
          path.join(wrapper, "extra", "deep"),
        ];
        for (const dir of other) {
          yield* fs.makeDirectory(dir, { recursive: true });
          yield* git(dir, ["init", "--quiet", "--initial-branch=main"]);
          yield* git(dir, ["commit", "--quiet", "--allow-empty", "-m", "start"]);
          yield* fs.writeFileString(path.join(dir, "other.txt"), "staged here");
          yield* git(dir, ["add", "other.txt"]);
          yield* fs.writeFileString(path.join(dir, "other.txt"), "changed here");
        }
        yield* fs.writeFileString(path.join(repo, "picked.txt"), "chosen");
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(wrapper, turns);
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, wrapper);
        const preview = yield* a.handoff.options(threadId, true);
        const repos = preview.summary!.repositories;
        const source = yield* fs.realPath(repo);
        expect(repos.filter((r) => r.selectable)).toHaveLength(3);
        expect(repos.find((repo) => !repo.selectable)?.reasonCode).toBe("nested");
        expect(repos.filter((r) => r.path !== source)).toHaveLength(3);
        for (const dir of other) {
          const rootPath = yield* fs.realPath(dir);
          expect(repos.find((r) => r.path === rootPath)).toMatchObject({
            selectable: dir !== other[2],
            uncommitted: 1,
            unpushed: 1,
          });
        }
        const refused = yield* Effect.flip(
          a.handoff.start({
            threadId,
            environmentId: box.environmentId,
            contents: "full",
            repositoryPath: yield* fs.realPath(other[2]!),
          }),
        );
        expect(refused.reason).toBe("refused");
        const moved = yield* a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          contents: "full",
          repositoryPath: source,
        });
        expect(moved.state).toBe("departed");
        if (moved.state !== "departed") return;
        const there = yield* idle(b.orchestrator, moved.threadId);
        const checkout = there.thread.worktreePath!;
        expect(yield* fs.readFileString(path.join(checkout, "picked.txt"))).toBe("chosen");
        expect(yield* fs.exists(path.join(checkout, "other.txt"))).toBe(false);
        const notice = there.messages.find((m) => m.text.includes("打开原会话"))!.text;
        for (const dir of other) {
          expect(notice).toContain(path.basename(dir));
          expect(yield* fs.readFileString(path.join(dir, "other.txt"))).toBe("changed here");
          expect(yield* git(dir, ["show", ":other.txt"])).toBe("staged here");
        }
        expect(notice.match(/未提交 1，当前分支未推送 1/g)).toHaveLength(3);
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "rechecks the receiving repository after upload and rolls back claims when a second clone appears",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo, origin, forgeUrl } = yield* makeRepos;
        const wrapper = path.join(root, "wrapper");
        const repo = path.join(wrapper, "app");
        const duplicate = path.join(wrapper, "second");
        yield* fs.makeDirectory(wrapper);
        yield* fs.rename(boxRepo, repo);
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(wrapper, path.join(root, "box-state"), turns);
        const other = path.join(root, "other");
        yield* git(root, ["clone", "--quiet", origin, other]);
        yield* git(other, ["remote", "set-url", "origin", forgeUrl]);
        const addClone = fs.rename(other, duplicate).pipe(Effect.orDie);
        const discarded = yield* Queue.unbounded<void>();
        const a = yield* makeLaptop(
          laptopRepo,
          turns,
          undefined,
          undefined,
          addClone,
          undefined,
          undefined,
          undefined,
          undefined,
          { discard: Queue.offer(discarded, undefined).pipe(Effect.asVoid) },
        );
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, laptopRepo);
        yield* addUserImage(a);
        const failure = yield* Effect.flip(
          a.handoff.start({ threadId, environmentId: box.environmentId, contents: "full" }),
        );
        expect(failure.message).toContain("ambiguous");
        expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
          "failed",
        );
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(0);
        yield* Queue.take(discarded);
        yield* Queue.take(discarded);
        expect(yield* fs.readDirectory(b.attachmentsDir)).toEqual([]);
        expect(
          (yield* a.handoff.options(threadId, true)).options[0]?.repositoryMatches?.[0],
        ).toMatchObject({ projects: [], reasonCode: "ambiguous" });
        const ambiguous = yield* Effect.flip(
          a.handoff.start({
            threadId,
            environmentId: box.environmentId,
            contents: "full",
            projectId: ProjectId.make("project:box"),
          }),
        );
        expect(ambiguous.reason).toBe("project_required");
        yield* fs.rename(duplicate, path.join(root, "out-of-project"));
        const moved = yield* a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          contents: "full",
        });
        expect(moved.state).toBe("departed");
        if (moved.state !== "departed") return;
        const arrived = yield* idle(b.orchestrator, moved.threadId);
        expect(arrived.runs).toHaveLength(1);
        const image = arrived.messages.find((m) => m.attachments.length)!.attachments[0]!;
        expect(
          yield* fs.readFileString(
            resolveAttachmentPath({ attachmentsDir: b.attachmentsDir, attachment: image })!,
          ),
        ).toBe("abcd");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live.each(["legacy", "modern", "different remote"] as const)(
  "moves an unmatched root only to a manually selected project (%s)",
  (peer) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo, origin } = yield* makeRepos;
        if (peer === "different remote") {
          const fork = "https://github.com/acme/fork.git";
          yield* git(laptopRepo, ["config", "url." + origin + ".insteadOf", fork]);
          yield* git(laptopRepo, ["remote", "set-url", "origin", fork]);
        } else yield* git(laptopRepo, ["remote", "remove", "origin"]);
        yield* fs.writeFileString(path.join(laptopRepo, "local.md"), "unpublished");
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(
          laptopRepo,
          turns,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          peer === "legacy" ? "messageAttachments" : undefined,
        );
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, laptopRepo);
        const option = (yield* a.handoff.options(threadId, true)).options[0]!;
        expect(option.repositoryMatches).toMatchObject([
          { projects: [], reasonCode: "choose_project" },
        ]);
        const input = { threadId, environmentId: box.environmentId, contents: "full" as const };
        expect((yield* Effect.flip(a.handoff.start(input))).reason).toBe("project_required");
        const moved = yield* a.handoff.start({
          ...input,
          projectId: ProjectId.make("project:box"),
        });
        expect(moved.state).toBe("departed");
        if (moved.state !== "departed") return;
        const copy = (yield* idle(b.orchestrator, moved.threadId)).thread.worktreePath!;
        expect(yield* fs.readFileString(path.join(copy, "local.md"))).toBe("unpublished");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "moves from one repository subdirectory to another with edits outside both subdirectories",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const from = path.join(laptopRepo, "src");
        const to = path.join(boxRepo, "other");
        yield* fs.makeDirectory(from);
        yield* fs.makeDirectory(to);
        yield* fs.writeFileString(path.join(laptopRepo, "outside.md"), "root edit");
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(to, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(from, turns);
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, from);
        const preview = yield* a.handoff.options(threadId, true);
        expect(preview.summary!.repositories).toMatchObject([
          { path: yield* fs.realPath(laptopRepo), selectable: true },
        ]);
        expect(preview.options[0]?.projectId).toBe("project:box");
        const moved = yield* a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          contents: "full",
        });
        expect(moved.state).toBe("departed");
        if (moved.state !== "departed") return;
        const copy = (yield* idle(b.orchestrator, moved.threadId)).thread.worktreePath!;
        expect(yield* fs.readFileString(path.join(copy, "outside.md"))).toBe("root edit");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "names a checkout after its repository and lists only changed sibling worktrees as unavailable",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const folder = path.join(root, "wrapper");
        const child = path.join(folder, "app");
        const empty = path.join(folder, "new");
        const dirty = path.join(folder, "w123");
        const clean = path.join(folder, "w456");
        const ahead = path.join(folder, "w789");
        yield* fs.makeDirectory(folder);
        yield* fs.rename(laptopRepo, child);
        yield* git(folder, ["init", "--quiet", empty]);
        for (const dir of [dirty, clean, ahead])
          yield* git(child, ["worktree", "add", "--quiet", "--detach", dir]);
        yield* git(ahead, ["commit", "--allow-empty", "-m", "unpublished"]);
        yield* fs.writeFileString(path.join(dirty, "untracked"), "edit");
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(folder, turns);
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, folder);
        const otherId = ThreadId.make("thread:checkout");
        yield* createThread(a, dirty, otherId);
        expect((yield* a.handoff.options(otherId, true)).summary!.repositories).toMatchObject([
          { name: "app", selectable: true },
        ]);
        const preview = yield* a.handoff.options(threadId, true);
        const repos = preview.summary!.repositories;
        expect(repos).toHaveLength(4);
        expect(repos).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              path: yield* fs.realPath(empty),
              reasonCode: "no_commit",
              selectable: false,
              unpushed: 0,
            }),
            expect.objectContaining({
              path: yield* fs.realPath(dirty),
              name: "w123",
              reasonCode: "worktree",
              selectable: false,
              uncommitted: 1,
            }),
            expect.objectContaining({
              path: yield* fs.realPath(ahead),
              reasonCode: "worktree",
              selectable: false,
              unpushed: 1,
            }),
          ]),
        );
        const moved = yield* a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          contents: "full",
        });
        expect(moved.state).toBe("departed");
        if (moved.state !== "departed") return;
        const there = yield* idle(b.orchestrator, moved.threadId);
        const notice = there.messages.find((m) => m.text.includes("打开原会话"))!.text;
        expect(notice).toContain("未提交 1，当前分支未推送 0");
        expect(notice).toContain("未提交 0，当前分支未推送 1");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live("keeps an unidentified inner repository strict even with an explicit project", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      yield* git(laptopRepo, ["remote", "remove", "origin"]);
      const wrapper = path.join(root, "wrapper");
      yield* fs.makeDirectory(wrapper);
      yield* fs.rename(laptopRepo, path.join(wrapper, "app"));
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(
        wrapper,
        turns,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "messageAttachments",
      );
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, wrapper);
      expect(
        (yield* a.handoff.options(threadId, true)).options[0]?.repositoryMatches,
      ).toMatchObject([{ projects: [], reasonCode: "no_match" }]);
      const refused = yield* Effect.flip(
        a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          contents: "full",
          projectId: ProjectId.make("project:box"),
        }),
      );
      expect(refused.reason).toBe("project_required");
    }),
  ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "moves a scratch checkout as an empty scratch chat or a Git bundle, excluding scratch from choices",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const scratch = path.join(root, "laptop-state", "scratch");
        const checkout = path.join(scratch, "session");
        yield* fs.makeDirectory(scratch, { recursive: true });
        yield* fs.rename(laptopRepo, checkout);
        yield* git(checkout, ["remote", "remove", "origin"]);
        yield* fs.writeFileString(path.join(checkout, "local.md"), "work");
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const boxState = path.join(root, "box-state");
        const destination = path.join(boxState, "scratch");
        yield* fs.makeDirectory(destination, { recursive: true });
        const b = yield* serveBox(boxRepo, boxState, turns, [
          projectAt("project:box", boxRepo),
          projectAt("project:scratch", destination),
        ]);
        const a = yield* makeLaptop(laptopRepo, turns, undefined, undefined, undefined, [
          projectAt("project:laptop", scratch),
        ]);
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, checkout);
        expect((yield* a.handoff.options(threadId)).scratch).toBe(false);
        const preview = yield* a.handoff.options(threadId, true);
        expect(preview.scratch).toBe(true);
        expect(preview.options[0]?.repositoryMatches).toMatchObject([
          { reasonCode: "choose_project" },
        ]);
        expect(preview.options[0]?.projectChoices).toMatchObject([{ id: "project:box" }]);
        const moved = yield* a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          contents: "conversation",
        });
        expect(moved.state).toBe("departed");
        if (moved.state !== "departed") return;
        const empty = yield* b.orchestrator.getThreadProjection(moved.threadId);
        expect(path.dirname(empty.thread.worktreePath!)).toBe(destination);
        expect(yield* fs.readDirectory(empty.thread.worktreePath!)).toEqual([]);
        const fullId = ThreadId.make("thread:full");
        yield* createThread(a, checkout, fullId);
        const full = yield* a.handoff.start({
          threadId: fullId,
          environmentId: box.environmentId,
          contents: "full",
          projectId: ProjectId.make("project:box"),
        });
        expect(full.state).toBe("departed");
        if (full.state !== "departed") return;
        const copy = (yield* idle(b.orchestrator, full.threadId)).thread.worktreePath!;
        expect(yield* fs.readFileString(path.join(copy, "local.md"))).toBe("work");
        expect(yield* git(copy, ["rev-parse", "HEAD"])).toBe(
          yield* git(checkout, ["rev-parse", "HEAD"]),
        );
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "reports only the independent child checkout as left behind when moving an inner repository",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const wrapper = path.join(root, "wrapper");
        const repo = path.join(wrapper, "app");
        const other = path.join(root, "own");
        yield* fs.makeDirectory(wrapper);
        yield* fs.rename(laptopRepo, repo);
        yield* git(repo, ["worktree", "add", "--quiet", "--detach", other]);
        yield* fs.writeFileString(path.join(other, "child.md"), "child edit");
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(wrapper, turns);
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, wrapper);
        for (const [name, folder] of [
          ["shared", wrapper],
          ["independent", other],
        ] as const) {
          const childThreadId = ThreadId.make("thread:" + name);
          yield* createThread(a, folder, childThreadId);
          const now = yield* DateTime.now;
          yield* a.sink.write({
            events: [
              {
                type: "subagent.updated",
                threadId,
                id: EventId.make("event:" + name),
                occurredAt: now,
                payload: {
                  id: NodeId.make("node:" + name),
                  threadId,
                  runId: null,
                  parentNodeId: NodeId.make("node:parent"),
                  origin: "app_owned",
                  createdBy: "agent",
                  driver: ProviderDriverKind.make("codex"),
                  providerInstanceId: modelSelection.instanceId,
                  providerThreadId: null,
                  childThreadId,
                  nativeTaskRef: null,
                  prompt: name,
                  title: name,
                  model: modelSelection.model,
                  status: "completed",
                  result: "Done",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                },
              },
            ],
          });
        }
        const moved = yield* a.handoff.start({
          threadId,
          environmentId: box.environmentId,
          contents: "full",
        });
        expect(moved.state).toBe("departed");
        if (moved.state !== "departed") return;
        const there = yield* idle(b.orchestrator, moved.threadId);
        const text = there.messages.find((m) => m.text.includes("Task: independent"))!.text;
        expect(text).toContain("Task: shared");
        expect(text).not.toContain("stayed on the source machine");
        expect(text).not.toContain("no longer available");
        expect(text.match(/stayed on that machine/g)).toHaveLength(1);
        expect(text).not.toContain("here as the branch");
        expect(yield* fs.readFileString(path.join(other, "child.md"))).toBe("child edit");
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live(
  "stays locked when a lost import reply is followed by a missing probe and failed attachment retry",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { root, laptopRepo, boxRepo } = yield* makeRepos;
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
        const a = yield* makeLaptop(
          laptopRepo,
          turns,
          undefined,
          [lostImportReply, lostImportReply],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { missThenFailUpload: true },
        );
        yield* linkTo(a.links, b, "full-access");
        yield* seedThread(a, laptopRepo);
        yield* addUserImage(a);
        yield* Effect.flip(
          a.handoff.start({
            threadId,
            environmentId: box.environmentId,
            contents: "conversation",
            projectId: ProjectId.make("project:box"),
          }),
        );
        const state = () =>
          a.orchestrator
            .getThreadProjection(threadId)
            .pipe(Effect.map((p) => p.thread.handoff?.state));
        expect(yield* state()).toBe("departing");
        yield* a.handoff.settle(threadId);
        expect(yield* state()).toBe("departing");
        yield* a.handoff.settle(threadId);
        expect(yield* state()).toBe("departed");
        expect((yield* b.orchestrator.getShellSnapshot()).threads).toHaveLength(1);
      }),
    ).pipe(Effect.provide(layerTestHost)),
);

it.live("moves a thread whose title is longer than the import accepts", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { root, laptopRepo, boxRepo } = yield* makeRepos;
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const b = yield* serveBox(boxRepo, path.join(root, "box-state"), turns);
      const a = yield* makeLaptop(laptopRepo, turns);
      yield* linkTo(a.links, b, "full-access");
      yield* seedThread(a, laptopRepo);
      yield* a.orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("command:rename:long-title"),
        threadId,
        // The flag straddles the limit.
        title: `${"a".repeat(509)} 🇺🇸 tail`,
      });

      const moved = yield* a.handoff.start({ threadId, environmentId: box.environmentId });
      expect(moved.state).toBe("departed");
      if (moved.state !== "departed") return;
      const there = yield* idle(b.orchestrator, moved.threadId);
      expect(there.thread.title).toBe("a".repeat(509));
    }),
  ).pipe(Effect.provide(layerTestHost)),
);
