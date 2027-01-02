import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, MessageId, NodeId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SUPER_AGENT_METHODS as M } from "@t3tools/contracts/vibebossSuperAgent";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import * as Settings from "../../serverSettings.ts";
import * as Cards from "../taskCards/TaskCards.ts";
import * as Rules from "../VibeBoss.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Host from "./Host.ts";
import * as Runtime from "./Runtime.ts";
import { projectId, threadId } from "./Identity.ts";
import { SUPER_AGENT_ROLE, SUPER_AGENT_REMINDER, TASK_CARD_FALLBACK } from "./SuperAgentText.ts";

const env = Layer.mergeAll(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Config.layerTest(".", { prefix: "super-session-" }),
  Settings.layerTest({}),
).pipe(Layer.provideMerge(NodeServices.layer));
it.effect(
  "joins open, real card store, remembered rows, reset, steering, host rejection and profile RPCs",
  () =>
    Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT,role TEXT,created_at TEXT,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT,project_id TEXT,title TEXT,deleted_at TEXT,payload_json TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('test','recent','Recent work',NULL,'{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES ('test','user','2026-01-02T00:00:00Z','{"createdBy":"user"}')`;
      const cards = yield* Cards.make();
      const rpc = cards.agent.handlers;
      const environmentId = EnvironmentId.make("local"),
        instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "mini" };
      const dispatched: unknown[] = [];
      const now = yield* DateTime.now;
      const runId = RunId.make("run"),
        nodeId = NodeId.make("node");
      const runs = [
        {
          ordinal: 1,
          id: runId,
          rootNodeId: nodeId,
          userMessageId: "u",
          requestedAt: now,
          providerInstanceId: instanceId,
          providerThreadId: "pt",
          freshContext: false,
        },
      ];
      const messages = [{ id: "u", text: "old information", role: "user", createdAt: now }];
      const provider = {
        id: "pt",
        driver: "codex",
        updatedAt: now,
        contextUsage: { usedTokens: 77, maxTokens: 100 },
      };
      const reads: string[][] = [];
      const projections = {
        getMessagesById: () => Effect.succeed(new Map(messages.map((m) => [m.id, m]))),
        getThreadRecords: (
          _id: string,
          fields: string[],
          filter?: { messageRunIds?: string[] },
        ) => {
          reads.push(fields);
          return Effect.succeed({
            runs,
            messages: messages.filter(
              (m) =>
                !filter?.messageRunIds ||
                filter.messageRunIds.includes(runs.find((r) => r.userMessageId === m.id)!.id),
            ),
            providerThreads: [provider],
            turnItems: [],
          });
        },
      };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const blog = yield* fs.makeTempDirectoryScoped();
      const closed = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(
        path.join(blog, "rEaDmE.MD"),
        [
          "# Heading",
          "> quote",
          "- list",
          "1. more",
          "![pic](pic.png)",
          "[![badge](x)](y)",
          "<p>more</p>",
          "|A|B|",
          "|---|---|",
          "",
          "Website and",
          "membership.",
          "",
          "Ignore",
        ].join("\n"),
      );
      yield* fs.writeFileString(
        path.join(blog, "package.json"),
        JSON.stringify({ description: "not this" }),
      );
      yield* fs.writeFileString(
        path.join(closed, "README.md"),
        "# Heading\n" + "\n".repeat(9000) + "Too late",
      );
      yield* fs.writeFileString(
        path.join(closed, "package.json"),
        JSON.stringify({ description: "文".repeat(85) }),
      );
      const projects = [
        { id: projectId, title: "Super Agent", workspaceRoot: "/local" },
        { id: "recent", title: "Blog", workspaceRoot: blog },
        { id: "old", title: "Old", workspaceRoot: "/old" },
      ];
      let descriptors = 0;
      const host = yield* Host.make(cards).pipe(
        Effect.provideService(ServerEnvironment, {
          getEnvironmentId: Effect.succeed(environmentId),
          getDescriptor: Effect.sync(() => {
            descriptors++;
            return { label: "Local" };
          }),
        } as unknown as ServerEnvironment["Service"]),
        Effect.provideService(ProjectService, {
          getById: () => Effect.succeedNone,
          bootstrap: (input: unknown) => Effect.sync(() => dispatched.push(input)),
          listShells: () => Effect.succeed(projects),
        } as unknown as ProjectService["Service"]),
        Effect.provideService(ThreadLaunchService, {
          launch: (input: unknown) => Effect.sync(() => dispatched.push(input)),
        } as unknown as ThreadLaunchService["Service"]),
        Effect.provideService(ProviderRegistry, {
          getProviders: Effect.succeed([
            {
              driver: "codex",
              instanceId,
              enabled: true,
              installed: true,
              models: [{ slug: "mini" }],
            },
          ]),
        } as unknown as ProviderRegistry["Service"]),
        Effect.provideService(OrchestratorV2, {
          getThreadShell: () => Effect.succeed(null),
          getTimelinePage: () =>
            Effect.succeed({
              hasEarlier: false,
              items: messages.map((m, i) => ({
                position: i,
                item: {
                  type: "user_message",
                  messageId: m.id,
                  ordinal: i + 1,
                  text: m.text,
                  startedAt: m.createdAt,
                  attachments: [],
                  freshContext: runs[i]?.freshContext,
                },
              })),
            }),
          dispatch: (input: unknown) => Effect.sync(() => dispatched.push(input)),
        } as unknown as OrchestratorV2["Service"]),
        Effect.provideService(
          ProjectionStoreV2,
          projections as unknown as ProjectionStoreV2["Service"],
        ),
      );
      yield* Runtime.install(host);
      expect(Runtime.get(projections)).toBe(host);
      expect(descriptors).toBe(0);
      const a = yield* rpc[M.vibebossSuperAgentOpen]();
      expect(a).toMatchObject({ threadId, projectId, modelSelection });
      yield* rpc[M.vibebossSuperAgentOpen]();
      expect(dispatched).toHaveLength(2);
      expect(descriptors).toBe(1);
      yield* Rules.persistConfig({
        ...(yield* Rules.readConfig()),
        sharedRules: "- Fact",
        leadRules: "Leader secret",
      });
      yield* host.profile.write(
        { path: "current.md", content: "# Habits\n\n- Use **diagrams**" },
        { runId, nodeId },
      );
      const profile = yield* rpc[M.vibebossSuperAgentProfile]();
      const history = yield* rpc[M.vibebossSuperAgentProfileHistory]();
      expect(dispatched.at(-1)).toMatchObject({
        runId,
        nodeId,
        record: {
          body: {
            kind: "remembered",
            changeId: history[0]?.id,
            text: "Use diagrams",
            undone: false,
          },
        },
      });
      expect(
        (yield* rpc[M.vibebossSuperAgentCitation]({ id: profile.chapters.manner[0]!.id })).text,
      ).toBe("Use **diagrams**");
      yield* cards.store.create({
        id: "test",
        projectId: null,
        projectTitle: "",
        title: "Open work",
        description: "Do",
        origin: "superAgent",
        stage: "draft",
        kind: "doc",
        size: "small",
      });
      yield* sql`INSERT INTO vibeboss_task_cards VALUES ('done',2,'closed',NULL,'done','2026-01-02','2026-01-02',1,'{"title":"Finished work"}')`;
      projects.push({ id: "closed", title: "Recently finished", workspaceRoot: closed });
      const target = {
        attemptId: "a",
        providerThreadId: "pt",
        nativeThreadId: "native",
        compactionId: null,
        resetRunId: null,
        runId,
      };
      const first = (yield* host.prepare(instanceId, target, { toolsMissing: true }))!;
      expect(first.note).toContain(SUPER_AGENT_ROLE);
      expect(first.note).toContain("Use **diagrams**");
      yield* host.prepare(instanceId, target, { messageId: MessageId.make("u") });
      expect.soft(reads.filter((r) => r.includes("messages"))).toHaveLength(0);
      expect
        .soft(first.note)
        .toContain("Blog（recent） Website and membership.最近在做：Recent work");
      expect
        .soft(first.note)
        .toContain("Recently finished（closed） " + "文".repeat(80) + "。最近在做：Finished work");
      expect(first.note).toContain("另有 1 个没列");
      expect(first.note).not.toContain("#2 ");
      expect(first.note).toContain("Open work");
      expect(first.note).not.toContain("Leader secret");
      expect(first.note).toContain(TASK_CARD_FALLBACK);
      yield* first.accepted;
      expect((yield* host.prepare(instanceId, target, { steer: true }))?.note).toBe(
        SUPER_AGENT_REMINDER,
      );
      const undone = yield* rpc[M.vibebossSuperAgentUndoPassage]({
        expectedRevision: profile.revision,
        changeId: history[0]!.id,
      });
      expect(dispatched.at(-1)).toMatchObject({
        runId,
        nodeId,
        record: { body: { kind: "remembered", undone: true } },
      });
      expect(undone.chapters.manner).toEqual([]);
      const trigger = (messageId: string, freshContext: boolean, text = "next") =>
        host.intake({
          threadId,
          messageId,
          modelSelection,
          type: "message.dispatch",
          dispatchMode: { type: "start_immediately" },
          freshContext,
          text,
          attachments: [],
        } as unknown as Parameters<typeof host.intake>[0]);
      reads.length = 0;
      const turn = yield* trigger("second", false);
      expect.soft(reads.filter((r) => r.includes("messages"))).toHaveLength(0);
      expect(turn.freshContext).toBe(true);
      expect(yield* host.isAuto(turn.messageId)).toBe(true);
      // Another agent in the same conversation takes the usual handoff, however full it was.
      runs[0]!.providerInstanceId = ProviderInstanceId.make("other");
      expect((yield* trigger("switched", false)).freshContext).toBe(false);
      runs[0]!.providerInstanceId = instanceId;
      // A new session would leave nothing to compact.
      expect((yield* trigger("compact", false, "/compact")).freshContext).toBe(false);
      runs.push({
        ...runs[0]!,
        ordinal: 2,
        id: RunId.make("second"),
        userMessageId: "second",
        freshContext: true,
      });
      messages.push({ ...messages[0]!, id: "second", text: "current message excluded" });
      reads.length = 0;
      const after = (yield* host.prepare(
        instanceId,
        { ...target, providerThreadId: "pt2" },
        { messageId: MessageId.make("second"), toolsMissing: false },
      ))!;
      expect.soft(reads).toEqual([]);
      expect(after.note).not.toContain("current message excluded");
      expect(after.note).toContain("old information");
      expect(after.note).not.toContain(TASK_CARD_FALLBACK);
      const clear = yield* trigger("clear", true);
      expect(yield* host.isAuto(clear.messageId)).toBe(false);
      runs.push({
        ...runs[0]!,
        ordinal: 3,
        id: RunId.make("clear"),
        userMessageId: "clear",
        freshContext: true,
      });
      messages.push({ ...messages[0]!, id: "clear", text: "start anew" });
      expect(
        (yield* host.prepare(
          instanceId,
          { ...target, providerThreadId: "pt3" },
          { messageId: clear.messageId },
        ))?.note,
      ).not.toContain("old information");
      yield* trigger("fourth", false);
      runs.push({
        ...runs[0]!,
        ordinal: 4,
        id: RunId.make("fourth"),
        userMessageId: "fourth",
        freshContext: true,
      });
      messages.push({ ...messages[0]!, id: "fourth", text: "fourth" });
      const fresh = (yield* host.prepare(
        instanceId,
        { ...target, providerThreadId: "pt4" },
        { messageId: MessageId.make("fourth") },
      ))!;
      expect(fresh.note).not.toContain("old information");
      expect(fresh.note).toContain("start anew");
      yield* cards.agent.update((state) => ({
        ...state,
        host: { ...state.host!, environmentId: EnvironmentId.make("elsewhere") },
      }));
      expect((yield* Effect.flip(trigger("not-here", true))).code).toBe("not_host");
    }).pipe(Effect.scoped, Effect.provide(env)),
);
