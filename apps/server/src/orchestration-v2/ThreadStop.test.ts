import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Ref from "effect/Ref";
import { FetchHttpClient } from "effect/http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Config from "../config.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as Knowledge from "../vibeboss/Knowledge.ts";
import * as KnowledgeSelection from "../vibeboss/KnowledgeSelection.ts";
import * as TasteRecall from "../vibeboss/TasteRecall.ts";
import * as TasteStore from "../vibeboss/TasteStore.ts";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../testkit/CapturingCodexAdapter.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const layerDatabase = SqlitePersistence.layerMemory;

const send = (threadId: ThreadId, text: string, type: "start_immediately" | "queue_after_active") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type },
      createdBy: "user",
      creationSource: "web",
    });
  });

it.effect(
  "the effect worker closes the provider subscription when Stop cancels a pending taste request",
  () =>
    Effect.gen(function* () {
      const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(
        "stop-during-taste-recall",
      );
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const runtime = ProviderReplayHarness.layerWithRegistry(
        { name: "stop-during-taste-recall" },
        ProviderAdapterRegistry.layerFromAdapters([
          makeCapturingCodexAdapter(turns, { response: "done", modelSelection }),
        ]),
        { databaseLayer: layerDatabase, runEffectWorker: false, serverConfig },
      );
      yield* Effect.gen(function* () {
        const threadId = ThreadId.make("thread:stop-during-taste");
        const projectId = ProjectId.make("project:thread-stop");
        const { stateDir } = serverConfig;
        const db = yield* SqlClient.SqlClient;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
        // Enable prompt context for this thread so its normal turn goes through taste recall.
        yield* Knowledge.saveConfig({ version: 1, folder: stateDir + "/knowledge" });
        yield* KnowledgeSelection.setSelection({
          threadId,
          projectId,
          selection: { enabled: true, categories: null },
        });
        const entry = yield* TasteStore.create(db, {
          scene: "ui",
          title: "按钮",
          recallWhen: "界面",
          want: "清晰",
          avoid: "重复",
        });
        TasteRecall.activate(stateDir, {
          db,
          entries: [entry],
          resolver: yield* SecretResolver.SecretResolver,
          stop: yield* Deferred.make<void>(),
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            tasteJudgeDualOrder: false,
            judgeModel: {
              protocol: "systemone",
              model: "test",
              baseUrl: "https://judge.test",
              apiKey: "fake",
            },
          },
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => TasteRecall.deactivate(stateDir)));

        const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const open = sessions.open;
        let closes = 0;
        const instrument = vi.spyOn(sessions, "open").mockImplementation((input) =>
          open(input).pipe(
            Effect.map((session) => ({
              ...session,
              subscribeEvents: (accept) =>
                session.subscribeEvents!(accept).pipe(
                  Effect.map((subscription) => ({
                    ...subscription,
                    close: subscription.close.pipe(Effect.tap(() => Effect.sync(() => closes++))),
                  })),
                ),
            })),
          ),
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => instrument.mockRestore()));

        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:stop-during-taste"),
          threadId,
          projectId,
          title: "Stop during recall",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* send(threadId, "设计界面", "start_immediately");
        const requested = yield* Deferred.make<AbortSignal>();
        const job = yield* worker.runOnce().pipe(
          Effect.provideService(
            FetchHttpClient.Fetch,
            (_url, init) =>
              new Promise<Response>((_resolve, reject) => {
                const signal = init?.signal;
                assert.exists(signal);
                signal.addEventListener("abort", () => reject(signal.reason), { once: true });
                Deferred.doneUnsafe(requested, Effect.succeed(signal));
              }),
          ),
          Effect.forkChild,
        );
        const signal = yield* Deferred.await(requested);
        yield* TestClock.adjust(100);
        assert.isTrue(yield* activity.active(threadId));
        assert.equal(closes, 0);
        yield* orchestrator.dispatch({
          type: "thread.stop",
          threadId,
          commandId: CommandId.make("stop:pending-taste"),
        });
        assert.isTrue(yield* Fiber.join(job));
        assert.deepEqual(
          yield* db`
            SELECT status FROM orchestration_v2_effect_outbox
            WHERE thread_id = ${threadId} AND effect_type = 'provider-turn.start'
          `,
          [{ status: "cancelled" }],
        );
        assert.isTrue(signal.aborted);
        assert.deepEqual(yield* Ref.get(turns), []);
        assert.deepEqual(yield* db`SELECT 1 FROM vibeboss_taste_runs`, []);
        assert.equal(closes, 1);
        assert.isFalse(yield* activity.active(threadId));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            runtime,
            layerDatabase,
            Layer.succeed(Config.ServerConfig, serverConfig),
            PreviewAgentActivity.layer,
            Layer.mock(SecretResolver.SecretResolver)({}),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
