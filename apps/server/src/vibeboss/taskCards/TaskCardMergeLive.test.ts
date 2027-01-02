import { it, expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { RemoteDelegation } from "../../peer/RemoteDelegation.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as Live from "./TaskCardLive.ts";
import { Runtime } from "./TaskCardRuntime.ts";
import * as Store from "./TaskCardStore.ts";

it.effect(
  "TaskCardLive reconciles outstanding merges at startup and every minute only while needed",
  () =>
    Effect.gen(function* () {
      yield* ensureVibeBossSchema();
      const store = yield* Store.make;
      const projectId = ProjectId.make("p");
      const ref = { number: 1, host: "github.com", repository: "org/test" };
      const pr = {
        ...ref,
        title: "Change",
        baseBranch: "main",
        headBranch: "feature",
        headSha: "a",
        url: "https://github.com/org/test/pull/1",
        changedFiles: 1,
        additions: 1,
        deletions: 0,
      };
      yield* store.create({
        id: "a",
        projectId,
        projectTitle: "Test",
        leadThreadId: null,
        stage: "active",
        origin: "lead",
        kind: "feature",
        size: "small",
        description: "Ship",
        title: "Ship",
      });
      const seed = store.change({ kind: "seed", input: { id: "a" } }, (s) => ({
        ...s,
        pullRequests: [{ ...pr, state: "open", checks: null }],
        meta: {
          merges: [
            {
              ...ref,
              projectId,
              id: "click",
              state: "sent",
              approved: true,
              expectedHeadSha: "a",
              pins: [{ number: 1, headSha: "a", baseBranch: "main" }],
              planVersion: 1,
            },
          ],
        },
      }));
      const submitted = yield* seed;
      let reads = 0;
      const services = Layer.mergeAll(
        Layer.succeed(ServerEnvironment, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make("local")),
        } as ServerEnvironment["Service"]),
        Layer.succeed(ThreadManagementService, {} as ThreadManagementService["Service"]),
        Layer.succeed(OrchestratorV2, {
          streamReactorEvents: () => Stream.never,
        } as unknown as OrchestratorV2["Service"]),
        Layer.succeed(ProjectService, {
          listShells: () => Effect.succeed([]),
        } as unknown as ProjectService["Service"]),
        Layer.succeed(ProviderRegistry, {} as ProviderRegistry["Service"]),
        Layer.succeed(RemoteDelegation, {} as RemoteDelegation["Service"]),
        Layer.succeed(ServerSettingsService, {} as ServerSettingsService["Service"]),
        Layer.succeed(PullRequestService, {
          invalidate: () => Effect.void,
          detail: () =>
            Effect.sync(() => ({
              ...pr,
              state: ++reads === 1 ? "open" : "merged",
              autoMergeEnabled: reads === 1,
              checks: [],
            })),
        } as unknown as PullRequestService["Service"]),
        ServerConfig.layerTest(process.cwd(), { prefix: "task-card-merge-" }),
      );
      yield* Effect.gen(function* () {
        const runtime = yield* Runtime;
        yield* TestClock.adjust("59 seconds");
        expect(reads).toBe(1);
        yield* TestClock.adjust("1 second");
        expect(reads).toBe(2);
        expect((yield* runtime.store.get("a")).pullRequests[0]?.state).toBe("merged");
        yield* TestClock.adjust("2 minutes");
        expect(reads).toBe(2);
        yield* runtime.store.change({ kind: "new", input: { id: "a" } }, () => submitted);
        yield* TestClock.adjust("1 minute");
        expect(reads).toBe(3);
      }).pipe(
        Effect.provide(Live.layer.pipe(Layer.provide(DocumentText.layer), Layer.provide(services))),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" }), NodeServices.layer),
      ),
    ),
);
