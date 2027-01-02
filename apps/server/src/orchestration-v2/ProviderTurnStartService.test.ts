import * as SuperRuntime from "../vibeboss/superAgent/Runtime.ts";
import { projectId as specialProject } from "../vibeboss/superAgent/Identity.ts";
import { SUPER_AGENT_ROLE, SUPER_AGENT_REMINDER } from "../vibeboss/superAgent/SuperAgentText.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import {
  CheckpointScopeId,
  ContextHandoffId,
  ContextTransferId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";
import { setSelection } from "../vibeboss/KnowledgeSelection.ts";
import { isReceipt, readTurnContext } from "../vibeboss/TasteContext.ts";
import * as ProjectMemory from "../vibeboss/ProjectMemory.ts";
import { LeadRulesBySession } from "../vibeboss/VibeBoss.ts";
import { IsSuperAgent } from "../vibeboss/superAgent/Identity.ts";
import * as TasteLinks from "../vibeboss/TasteLinks.ts";
import { packPicks } from "../vibeboss/TastePicks.ts";
import { backfillQuestions } from "../vibeboss/TasteQuestions.ts";
import * as TasteRecall from "../vibeboss/TasteRecall.ts";
import * as TasteStore from "../vibeboss/TasteStore.ts";
import { makeContextReader } from "../vibeboss/TurnMemory.ts";
import { digest, renderGenerated } from "../vibeboss/knowledge/GeneratedFormat.ts";
import { rebuild } from "../vibeboss/knowledge/GeneratedIndex.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderUsageAnalytics from "../telemetry/ProviderUsageAnalytics.ts";
import { ThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

const isDomainEvent = Schema.is(OrchestrationV2DomainEvent);

const managedWorktreesDir = "/tmp/provider-turn-start-worktrees";
const layerWorktreeLocation = (
  worktreesDir = managedWorktreesDir,
  stateDir = "/tmp/provider-turn-start-state",
  judgeModel?: typeof DEFAULT_SERVER_SETTINGS.judgeModel,
) =>
  Layer.mergeAll(
    Path.layer,
    NodeCrypto.layer,
    Layer.mock(ServerConfig.ServerConfig)({
      worktreesDir,
      stateDir,
    } as ServerConfig.ServerConfig["Service"]),
    ServerSettings.layerTest(judgeModel ? { judgeModel } : {}),
  );

function makeLocalCommandHarness(input: {
  readonly turnNumber?: number;
  readonly withRules?: boolean;
  readonly claude?: boolean;
  readonly text: string;
  readonly manualContinuation?: boolean;
  readonly nativeResumeUnsupported?: boolean;
  readonly steeringRestart?: boolean;
  readonly nativeGoals?: boolean;
  readonly canForkWhileSourceRunning?: boolean;
  readonly exposesNativeTurnId?: boolean;
  readonly goalDriver?: "opencode" | "antigravity";
  readonly worktreePath?: string;
  readonly worktreesDir?: string;
  readonly stateDir?: string;
  readonly judgeModel?: typeof DEFAULT_SERVER_SETTINGS.judgeModel;
  readonly workspaceRoot?: string;
  readonly gitWorkflow?: GitWorkflow.GitWorkflowService["Service"];
  readonly fileSystem?: FileSystem.FileSystem;
  readonly runSetup?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  readonly recreatedBeforeDispatch?: boolean;
  readonly previousNativeSession?: boolean;
  readonly previousMessages?: ReadonlyArray<string>;
  readonly createdBy?: "agent" | "system";
  readonly scheduledTaskId?: ScheduledTaskId;
  readonly logoutFailure?: string;
  readonly openFailure?: unknown;
  readonly ensureThreadFailure?: unknown;
  readonly historyReadFailureAfterFallback?: unknown;
  readonly resumeFailure?: ProviderAdapter.ProviderAdapterError;
  readonly interruptOpen?: boolean;
  readonly interruptRunBeforeOpenFailure?: boolean;
  readonly writeFailure?: unknown;
  readonly failReadsAfterRunning?: boolean;
  readonly missingProviderSession?: boolean;
  readonly recoveryReadFailure?: string;
  readonly previousTurn?: {
    readonly runStatus: "failed" | "completed" | "interrupted";
    readonly turnStatus: "running" | "completed" | "interrupted";
    readonly differentThread?: boolean;
    readonly liveSession?: boolean;
    readonly interruptFailure?: boolean;
    readonly interruptCurrentRun?: boolean;
    /** Puts the running turn on an attempt a steering restart superseded. */
    readonly supersededTurn?: boolean;
  };
  /**
   * A side chat whose context targets this run, an earlier run that failed or was cancelled before
   * the provider, or an earlier run that delivered it. `nativeForkFrom` plans a native fork of the
   * parent. `switchedProvider` puts the earlier run and its context on another provider thread.
   */
  readonly sideChat?: {
    readonly modelContextWindow?: number;
    readonly contextRun: "current" | "failed" | "cancelled" | "delivered";
    readonly unsentResume?: boolean;
    readonly repeatedResume?: boolean;
    readonly acceptedResume?: boolean;
    readonly restartedResume?: boolean;
    readonly nativeForkFrom?: "idle" | "busy";
    readonly sourceBoundary?: "native" | "synthetic";
    readonly sourceRolledBack?: boolean;
    readonly switchedProvider?: boolean;
    readonly threadRuntimeMode?: OrchestrationV2ThreadProjection["thread"]["runtimeMode"];
  };
}) {
  const settledRuns: Array<string> = [];
  const now = DateTime.makeUnsafe("2026-09-04T12:00:00Z");
  const threadId = ThreadId.make("thread-native-account-command");
  const runId = RunId.make("run-native-account-command" + (input.turnNumber ?? ""));
  const rootNodeId = NodeId.make("root-native-account-command");
  const attemptId = RunAttemptId.make("attempt-native-account-command" + (input.turnNumber ?? ""));
  const providerThreadId = ProviderThreadId.make("new-provider-thread");
  const providerSessionId = ProviderSessionId.make("new-provider-session");
  const oldProviderThreadId = ProviderThreadId.make("existing-native-provider-thread");
  const oldInstanceId = ProviderInstanceId.make("antigravity-personal");
  const newInstanceId = ProviderInstanceId.make("codex-personal");
  const checkpointScopeId = CheckpointScopeId.make("scope-native-account-command");
  const messageId = MessageId.make("message-native-account-command");
  const run: OrchestrationV2ThreadProjection["runs"][number] = {
    ...(input.manualContinuation ? { manualContinuationOfRunId: RunId.make("stopped-run") } : {}),
    id: runId,
    threadId,
    ordinal: input.turnNumber ?? 2,
    providerInstanceId: newInstanceId,
    modelSelection: { instanceId: newInstanceId, model: "gpt-5.4" },
    providerThreadId,
    userMessageId: messageId,
    rootNodeId,
    activeAttemptId: attemptId,
    status: "starting",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const providerThread: OrchestrationV2ThreadProjection["providerThreads"][number] = {
    id: providerThreadId,
    driver: ProviderDriverKind.make(
      input.claude
        ? "claudeAgent"
        : input.nativeGoals === undefined
          ? "codex"
          : (input.goalDriver ?? "opencode"),
    ),
    providerInstanceId: newInstanceId,
    providerSessionId: input.missingProviderSession === true ? null : providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "not_loaded",
    firstRunOrdinal: input.turnNumber === undefined ? 2 : 1,
    lastRunOrdinal: 2,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  const message: OrchestrationV2ThreadProjection["messages"][number] = {
    id: messageId,
    threadId,
    runId,
    nodeId: rootNodeId,
    role: "user",
    text: input.text,
    attachments: [],
    streaming: false,
    createdBy: input.createdBy ?? "user",
    creationSource: input.createdBy === undefined ? "web" : "mcp",
    ...(input.scheduledTaskId === undefined ? {} : { scheduledTaskId: input.scheduledTaskId }),
    createdAt: now,
    updatedAt: now,
  };
  let projection: OrchestrationV2ThreadProjection = {
    thread: {
      id: threadId,
      activeProviderThreadId: providerThreadId,
      projectId: ProjectId.make("project-native-account-command"),
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: input.worktreePath === undefined ? null : "feature/restore",
      worktreePath: input.worktreePath ?? null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    } as OrchestrationV2ThreadProjection["thread"],
    runs: [
      ...(input.previousNativeSession
        ? [
            {
              ...run,
              id: RunId.make("previous-native-run"),
              ordinal: 1,
              status: "completed" as const,
              providerInstanceId: oldInstanceId,
              providerThreadId: oldProviderThreadId,
            },
          ]
        : []),
      run,
    ],
    attempts: [
      {
        id: attemptId,
        runId,
        rootNodeId,
        attemptOrdinal: 1,
        providerInstanceId: newInstanceId,
        providerThreadId,
        providerTurnId: null,
        reason: input.steeringRestart ? "steering_restart" : "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      },
    ],
    nodes: [
      {
        id: rootNodeId,
        threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId,
        startedAt: null,
        completedAt: null,
      },
    ],
    providerThreads: [
      ...(input.previousNativeSession
        ? [
            {
              ...providerThread,
              id: oldProviderThreadId,
              providerInstanceId: oldInstanceId,
              driver: ProviderDriverKind.make("antigravity"),
              lastRunOrdinal: 1,
              nativeThreadRef: {
                driver: ProviderDriverKind.make("antigravity"),
                nativeId: "existing-session",
                strength: "strong" as const,
              },
            },
          ]
        : []),
      providerThread,
    ],
    messages: [
      ...(input.previousMessages ?? []).map((text, index) => ({
        ...message,
        id: MessageId.make(`previous-message-${index}`),
        text,
      })),
      message,
    ],
    checkpointScopes: [
      {
        id: checkpointScopeId,
        threadId,
        runId,
        nodeId: rootNodeId,
        parentScopeId: null,
        providerThreadId,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/tmp/native-account-command",
        createdAt: now,
      },
    ],
    providerSessions: [],
    providerTurns: [],
    contextHandoffs: [],
    contextTransfers: [],
    turnItems: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    subagents: [],
    plans: [],
    checkpoints: [],
    updatedAt: now,
  };
  const parentThreadId = ThreadId.make("side-chat-parent");
  const parentRunId = RunId.make("side-chat-parent-run");
  const parentProviderThread = {
    ...providerThread,
    id: ProviderThreadId.make("side-chat-parent-provider-thread"),
    appThreadId: parentThreadId,
    nativeThreadRef: {
      driver: providerThread.driver,
      nativeId: "side-chat-parent-native",
      strength: "strong" as const,
    },
  };
  const parentProviderTurn = (ordinal: number, attemptRunId: RunId) => ({
    attempt: {
      ...projection.attempts[0]!,
      id: RunAttemptId.make(`side-chat-parent-attempt-${ordinal}`),
      runId: attemptRunId,
      providerThreadId: parentProviderThread.id,
      status: "completed" as const,
    },
    turn: {
      id: ProviderTurnId.make(`side-chat-parent-turn-${ordinal}`),
      providerThreadId: parentProviderThread.id,
      nodeId: rootNodeId,
      runAttemptId: RunAttemptId.make(`side-chat-parent-attempt-${ordinal}`),
      nativeTurnRef:
        ordinal === 1 && input.sideChat?.sourceBoundary === "synthetic"
          ? null
          : {
              driver: providerThread.driver,
              nativeId: `side-chat-parent-native-turn-${ordinal}`,
              strength: "strong" as const,
            },
      ordinal,
      status: "completed" as const,
      startedAt: now,
      completedAt: now,
    },
  });
  const parentRolledBackRunId = RunId.make("side-chat-parent-rolled-back-run");
  const parentTurns = [
    parentProviderTurn(1, parentRunId),
    parentProviderTurn(2, parentRolledBackRunId),
  ];
  const parentRecords = {
    ...projection,
    thread: { ...projection.thread, id: parentThreadId },
    runs: [
      {
        ...run,
        id: parentRunId,
        threadId: parentThreadId,
        ordinal: 1,
        providerThreadId: parentProviderThread.id,
        activeAttemptId: parentTurns[0]!.attempt.id,
        status:
          input.sideChat?.sourceRolledBack === true
            ? ("rolled_back" as const)
            : ("completed" as const),
        completedAt: now,
      },
      {
        ...run,
        id: parentRolledBackRunId,
        threadId: parentThreadId,
        ordinal: 2,
        providerThreadId: parentProviderThread.id,
        activeAttemptId: parentTurns[1]!.attempt.id,
        status: "rolled_back" as const,
        completedAt: now,
      },
      ...(input.sideChat?.nativeForkFrom === "busy"
        ? [
            {
              ...run,
              id: RunId.make("side-chat-parent-busy-run"),
              threadId: parentThreadId,
              ordinal: 3,
              providerThreadId: parentProviderThread.id,
              status: "running" as const,
            },
          ]
        : []),
    ],
    providerThreads: [parentProviderThread],
    attempts: parentTurns.map(({ attempt }) => attempt),
    providerTurns: parentTurns.map(({ turn }) => turn),
    turnItems: [],
  };
  if (input.sideChat !== undefined) {
    const earlierRunId = RunId.make("side-chat-earlier-run");
    projection = {
      ...projection,
      thread: {
        ...projection.thread,
        runtimeMode: input.sideChat.threadRuntimeMode ?? "full-access",
        lineage: input.withRules
          ? projection.thread.lineage
          : {
              parentThreadId,
              relationshipToParent: "fork",
              rootThreadId: parentThreadId,
              sideChat: true,
            },
      },
      runs:
        input.sideChat.contextRun === "current"
          ? projection.runs
          : [
              {
                ...run,
                id: earlierRunId,
                ordinal: 1,
                userMessageId: MessageId.make("side-chat-earlier-message"),
                activeAttemptId: RunAttemptId.make("side-chat-earlier-attempt"),
                ...(input.sideChat.switchedProvider
                  ? { providerThreadId: oldProviderThreadId }
                  : {}),
                status:
                  input.sideChat.contextRun === "delivered"
                    ? "completed"
                    : input.sideChat.contextRun,
                completedAt: now,
              },
              run,
            ],
      contextTransfers:
        input.sideChat.nativeForkFrom === undefined
          ? []
          : [
              {
                id: ContextTransferId.make("side-chat-fork"),
                type: "fork",
                sourceThreadId: parentThreadId,
                targetThreadId: threadId,
                sourcePoint: { threadId: parentThreadId, runId: parentRunId },
                basePoint: null,
                sourceProviderInstanceId: newInstanceId,
                targetProviderInstanceId: newInstanceId,
                targetRunId: runId,
                status: "pending",
                resolution: null,
                createdBy: "user",
                error: null,
                createdAt: now,
                updatedAt: now,
                consumedAt: null,
              },
            ],
      contextHandoffs: [
        {
          id: ContextHandoffId.make("side-chat-context"),
          transferId: ContextTransferId.make("side-chat-fork"),
          threadId,
          targetRunId: input.sideChat.contextRun === "current" ? runId : earlierRunId,
          fromProviderThreadIds: [],
          toProviderThreadId: input.sideChat.switchedProvider
            ? oldProviderThreadId
            : providerThreadId,
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          status: "ready",
          summaryMessageId: null,
          summaryText: "SIDE_CHAT_CONTEXT",
          createdByProviderInstanceId: null,
          createdAt: now,
          updatedAt: now,
          ...(input.sideChat.contextRun === "delivered"
            ? {
                delivery: {
                  nativeThreadId: "side-chat-native",
                  status: "inline" as const,
                  itemIds: [],
                },
              }
            : {}),
        },
      ],
    };
  }
  if (input.sideChat?.unsentResume) {
    const originalMessageId = MessageId.make("original-unsent-message");
    projection = {
      ...projection,
      runs: [
        {
          ...run,
          id: RunId.make("stopped-run"),
          manualContinuationOfRunId: undefined,
          userMessageId: originalMessageId,
          status: "interrupted",
          ordinal: 1,
        },
        ...projection.runs,
      ],
      messages: [
        { ...message, id: originalMessageId, text: "Original request" },
        ...projection.messages,
      ],
    };
  }
  if (input.sideChat?.repeatedResume) {
    const retry = RunId.make("stopped-resume");
    projection = {
      ...projection,
      runs: projection.runs
        .map((r) => (r.id === runId ? { ...r, manualContinuationOfRunId: retry } : r))
        .concat({
          ...run,
          id: retry,
          manualContinuationOfRunId: RunId.make("stopped-run"),
          status: "interrupted",
        }),
    };
  }
  if (input.sideChat?.acceptedResume) {
    const acceptedId = RunAttemptId.make("accepted-original");
    projection = {
      ...projection,
      attempts: [
        ...projection.attempts,
        {
          ...projection.attempts[0]!,
          id: acceptedId,
          runId: RunId.make("stopped-run"),
          providerThreadId: oldProviderThreadId,
          status: "interrupted",
        },
        ...(input.sideChat.restartedResume
          ? [
              {
                ...projection.attempts[0]!,
                id: RunAttemptId.make("unaccepted-replacement"),
                runId: RunId.make("stopped-run"),
                attemptOrdinal: 2,
                reason: "steering_restart" as const,
                status: "interrupted" as const,
              },
            ]
          : []),
      ],
      providerTurns: [
        ...projection.providerTurns,
        {
          id: ProviderTurnId.make("accepted-original-turn"),
          runAttemptId: acceptedId,
          providerThreadId: oldProviderThreadId,
          nodeId: rootNodeId,
          ordinal: 1,
          nativeTurnRef: null,
          status: "interrupted",
          startedAt: now,
          completedAt: now,
        },
      ],
    };
  }
  if ("historyReadFailureAfterFallback" in input || "resumeFailure" in input) {
    const nativeThreadRef = {
      driver: providerThread.driver,
      nativeId: "native-resume-thread",
      strength: "strong" as const,
    };
    projection = {
      ...projection,
      providerThreads: projection.providerThreads.map((candidate) =>
        candidate.id === providerThreadId ? { ...candidate, nativeThreadRef } : candidate,
      ),
    };
  }
  const previousTurnId = ProviderTurnId.make("previous-provider-turn");
  if (input.previousTurn !== undefined) {
    const previousRunId = RunId.make("previous-failed-run");
    const previousAttemptId = RunAttemptId.make("previous-failed-attempt");
    const steeredAttemptId = RunAttemptId.make("previous-steered-attempt");
    const previousProviderThreadId = input.previousTurn.differentThread
      ? oldProviderThreadId
      : providerThreadId;
    projection = {
      ...projection,
      attempts: [
        {
          id: previousAttemptId,
          runId: previousRunId,
          attemptOrdinal: 1,
          rootNodeId: NodeId.make("previous-root"),
          providerInstanceId: newInstanceId,
          providerThreadId: previousProviderThreadId,
          providerTurnId: null,
          reason: "initial",
          status: input.previousTurn.supersededTurn === true ? "superseded" : "interrupted",
          startedAt: now,
          completedAt: now,
        },
        ...(input.previousTurn.supersededTurn === true
          ? [
              {
                id: steeredAttemptId,
                runId: previousRunId,
                attemptOrdinal: 2,
                rootNodeId: NodeId.make("previous-steered-root"),
                providerInstanceId: newInstanceId,
                providerThreadId: previousProviderThreadId,
                providerTurnId: null,
                reason: "steering_restart" as const,
                status: "interrupted" as const,
                startedAt: null,
                completedAt: now,
              },
            ]
          : []),
        ...projection.attempts,
      ],
      runs: [
        {
          ...run,
          id: previousRunId,
          ordinal: 1,
          status: input.previousTurn.runStatus,
          rootNodeId:
            input.previousTurn.supersededTurn === true
              ? NodeId.make("previous-steered-root")
              : NodeId.make("previous-root"),
          activeAttemptId:
            input.previousTurn.supersededTurn === true ? steeredAttemptId : previousAttemptId,
          providerThreadId: previousProviderThreadId,
          completedAt: now,
        },
        run,
      ],
      providerThreads: [
        {
          ...providerThread,
          nativeThreadRef: {
            driver: providerThread.driver,
            nativeId: "existing-native-conversation",
            strength: "strong",
          },
        },
      ],
      providerTurns: [
        // The steered attempt reached the provider once; only the earlier attempt's
        // turn is still running when the run was interrupted.
        ...(input.previousTurn.supersededTurn === true
          ? [
              {
                id: ProviderTurnId.make("previous-steered-turn"),
                providerThreadId: previousProviderThreadId,
                nodeId: NodeId.make("previous-steered-root"),
                runAttemptId: steeredAttemptId,
                ordinal: 0,
                nativeTurnRef: null,
                status: "interrupted" as const,
                startedAt: now,
                completedAt: now,
              },
            ]
          : []),
        {
          id: previousTurnId,
          providerThreadId: previousProviderThreadId,
          nodeId: NodeId.make("previous-root"),
          runAttemptId: previousAttemptId,
          ordinal: 1,
          nativeTurnRef: null,
          status: input.previousTurn.turnStatus,
          startedAt: now,
          completedAt: input.previousTurn.turnStatus === "running" ? null : now,
        },
      ],
    };
  }
  let providerBusy =
    (input.previousTurn?.runStatus === "failed" ||
      input.previousTurn?.runStatus === "interrupted") &&
    input.previousTurn.turnStatus === "running" &&
    !input.previousTurn.differentThread &&
    input.previousTurn.liveSession !== false;
  const interruptTurn = vi.fn((request: ProviderAdapter.ProviderAdapterInterruptInput) =>
    Effect.gen(function* () {
      expect(request.providerTurnId).toBe(previousTurnId);
      expect(request.providerThread.id).toBe(providerThreadId);
      if (input.previousTurn?.interruptFailure) {
        return yield* new ProviderAdapter.ProviderAdapterInterruptError({
          driver: providerThread.driver,
          providerThreadId,
          providerTurnId: request.providerTurnId,
          cause: "provider interrupt failed",
        });
      }
      providerBusy = false;
      if (input.previousTurn?.interruptCurrentRun) interruptRun();
    }),
  );
  const events: Array<OrchestrationV2DomainEvent> = [];
  const interruptRun = () => {
    projection = {
      ...projection,
      runs: projection.runs.map((candidate) =>
        candidate.id === runId
          ? { ...candidate, status: "interrupted", completedAt: now }
          : candidate,
      ),
    };
  };
  const ensureThread = vi.fn(() =>
    Effect.sync(() => {
      if (input.interruptRunBeforeOpenFailure === true) interruptRun();
    }).pipe(
      Effect.andThen(
        Effect.fail(
          new ProviderAdapter.ProviderAdapterEventStreamError({
            driver: providerThread.driver,
            providerSessionId,
            cause: input.ensureThreadFailure,
          }),
        ),
      ),
    ),
  );
  const fallbackEnsureThread = vi.fn(() => Effect.succeed(providerThread));
  const providerSession = {
    id: providerSessionId,
    driver: providerThread.driver,
    providerInstanceId: newInstanceId,
    status: "ready",
    cwd: "/tmp/native-account-command",
    model: null,
    capabilities: {
      ...CodexProviderCapabilities,
      threads: {
        ...CodexProviderCapabilities.threads,
        canForkWhileSourceRunning:
          input.canForkWhileSourceRunning ??
          CodexProviderCapabilities.threads.canForkWhileSourceRunning,
      },
      turns: {
        ...CodexProviderCapabilities.turns,
        exposesNativeTurnId:
          input.exposesNativeTurnId ?? CodexProviderCapabilities.turns.exposesNativeTurnId,
        ...(input.nativeGoals === undefined ? {} : { supportsNativeGoals: input.nativeGoals }),
      },
    },
    createdAt: now,
    updatedAt: now,
    lastError: null,
  };
  const resumeFallbackSession = {
    driver: providerThread.driver,
    providerSession,
    resumeThread: () =>
      Effect.fail(
        input.resumeFailure ??
          new ProviderAdapter.ProviderAdapterEventStreamError({
            driver: providerThread.driver,
            providerSessionId,
            cause: "native thread is gone",
          }),
      ),
    ensureThread: fallbackEnsureThread,
  };
  const startTurn = vi.fn((_turn: ProviderAdapter.ProviderAdapterTurnInput) => Effect.void);
  const sideChatThread = {
    ...providerThread,
    nativeThreadRef: {
      driver: providerThread.driver,
      nativeId: "side-chat-native",
      strength: "strong" as const,
    },
  };
  const forkThread = vi.fn<ProviderAdapter.ProviderAdapterSessionRuntime["forkThread"]>(() =>
    Effect.succeed(sideChatThread),
  );
  const sideChatSession = {
    driver: providerThread.driver,
    providerSession,
    getModelContextWindow: () => input.sideChat?.modelContextWindow,
    ensureThread: () => Effect.succeed(sideChatThread),
    resumeThread: () => Effect.succeed(sideChatThread),
    forkThread,
    startTurn,
    resumeTurn: input.nativeResumeUnsupported
      ? undefined
      : (input: ProviderAdapter.ProviderAdapterResumeTurnInput) =>
          startTurn(ProviderAdapter.resumeTurnInput(input)),
  };
  const open = vi.fn(() =>
    input.sideChat !== undefined
      ? Effect.succeed(sideChatSession as never)
      : input.interruptOpen === true
        ? Effect.interrupt
        : "historyReadFailureAfterFallback" in input || "resumeFailure" in input
          ? Effect.succeed(resumeFallbackSession as never)
          : "ensureThreadFailure" in input
            ? Effect.succeed({ driver: providerThread.driver, ensureThread } as never)
            : "openFailure" in input
              ? Effect.sync(() => {
                  if (input.interruptRunBeforeOpenFailure === true) interruptRun();
                }).pipe(
                  Effect.andThen(
                    Effect.fail(
                      new ProviderSessionManager.ProviderSessionOpenError({
                        instanceId: newInstanceId,
                        providerSessionId,
                        cause: input.openFailure,
                      }),
                    ),
                  ),
                )
              : input.failReadsAfterRunning === true || input.previousTurn !== undefined
                ? Effect.succeed({
                    driver: providerThread.driver,
                    providerSession,
                    ensureThread: () => Effect.succeed(providerThread),
                    resumeThread: () => Effect.succeed(projection.providerThreads[0]),
                  } as never)
                : Effect.die("A local command must not open a native session."),
  );
  const startRootRun = vi.fn<
    (
      input: RunExecutionService.RunExecutionServiceV2StartRootRunInput,
    ) => Effect.Effect<void, RunExecutionService.RunExecutionServiceV2Error>
  >((runInput) =>
    input.sideChat !== undefined
      ? (runInput.resume
          ? runInput.session.resumeTurn!({
              ...runInput,
              messageId: runInput.message.messageId,
            } as never)
          : runInput.session.startTurn(runInput as never)
        ).pipe(Effect.orDie)
      : input.failReadsAfterRunning === true || input.previousTurn !== undefined
        ? Effect.suspend(() =>
            providerBusy ? Effect.die("The previous provider turn is still running.") : Effect.void,
          )
        : Effect.die("A local command must not start a native turn."),
  );
  const failReadIfRunning = Effect.suspend(() =>
    input.failReadsAfterRunning === true &&
    projection.runs.find((candidate) => candidate.id === runId)?.status === "running"
      ? Effect.fail(
          new ProjectionStore.ProjectionStoreReadError({ threadId, cause: "database unavailable" }),
        )
      : Effect.void,
  );
  const tryHandlePromptCommand = vi.fn(() =>
    input.logoutFailure === undefined
      ? Effect.succeed(true)
      : Effect.fail(
          new ProviderSetupError({
            instanceId: oldInstanceId,
            operation: "logout",
            detail: input.logoutFailure,
          }),
        ),
  );
  const writeIfRunCurrent = vi.fn<EventSink.EventSinkV2["Service"]["writeIfRunCurrent"]>(
    ({ events: incoming, activeAttemptId, expectedStatus }) =>
      "writeFailure" in input
        ? Effect.fail(
            new EventSink.EventSinkWriteError({
              eventCount: incoming.length,
              cause: input.writeFailure,
            }),
          )
        : Effect.sync(() => {
            const current = projection.runs.find((candidate) => candidate.id === runId);
            const committed =
              current !== undefined &&
              current.activeAttemptId === activeAttemptId &&
              current.status === expectedStatus;
            const storedEvents: OrchestrationV2StoredEvent[] = [];
            if (committed) {
              for (const event of incoming) {
                expect(isDomainEvent(event)).toBe(true);
                events.push(event);
                storedEvents.push({ sequence: events.length, commandId: null, event });
                projection = ProjectionStore.applyToProjection(projection, event);
              }
            }
            return { committed, storedEvents };
          }),
  );
  const resolveRuntimePolicy = vi.fn(
    ({ thread }: Parameters<RuntimePolicy.RuntimePolicyV2Shape["resolve"]>[0]) =>
      Effect.succeed({
        cwd: thread.worktreePath ?? "/tmp/native-account-command",
        runtimeMode: thread.runtimeMode,
      } as never),
  );
  const updateWorktreeSubmodules = vi.fn<
    GitWorkflow.GitWorkflowService["Service"]["updateWorktreeSubmodules"]
  >(() => Effect.void);
  const createWorktree = vi.fn<GitWorkflow.GitWorkflowService["Service"]["createWorktree"]>(() =>
    Effect.succeed({} as never),
  );
  const getThreadRecords = vi.fn<ProjectionStore.ProjectionStoreV2Shape["getThreadRecords"]>((id) =>
    Effect.succeed(id === parentThreadId ? parentRecords : projection),
  );
  const prepareProviderHandoff = vi.fn<
    ContextHandoffService.ContextHandoffServiceV2["Service"]["prepareProviderHandoff"]
  >((handoff) =>
    input.sideChat?.nativeForkFrom === undefined
      ? Effect.die("history read must fail first")
      : Effect.succeed({
          ...handoff,
          id: ContextHandoffId.make("side-chat-fork-context"),
          createdByProviderInstanceId: handoff.toProviderInstanceId,
          status: "ready",
          summaryMessageId: null,
          summaryText: "PARENT_HISTORY",
          updatedAt: handoff.createdAt,
        }),
  );
  const getTurnStartContext = vi.fn(() =>
    Effect.succeed({
      ...projection,
      omittedCompletedRuns: false,
      routableSubagents: (projection.subagents ?? [])
        .filter(
          (subagent) => subagent.origin === "provider_native" && subagent.status === "completed",
        )
        .map(({ childThreadId, providerThreadId }) => ({
          childThreadId,
          providerThreadId,
        })),
      hasConversation: projection.messages.some(
        (m) =>
          m.role === "user" &&
          (m.text.trim().toLowerCase() !== "/compact" || m.attachments.length > 0),
      ),
    }),
  );
  const getInheritedBackgroundTurnItems = vi.fn<
    ProjectionStore.ProjectionStoreV2Shape["getInheritedBackgroundTurnItems"]
  >((params) =>
    input.recoveryReadFailure !== undefined
      ? Effect.fail(
          new ProjectionStore.ProjectionStoreReadError({
            threadId,
            cause: input.recoveryReadFailure,
          }),
        )
      : Effect.as(
          failReadIfRunning,
          RunExecutionService.selectInheritedBackgroundTurnItems({
            threadId: params.threadId,
            currentProviderThreadId: params.currentProviderThreadId,
            currentRunOrdinal: params.currentRunOrdinal,
            runs: projection.runs,
            turnItems: projection.turnItems,
          }),
        ),
  );
  const getThread = vi.fn<ProjectionStore.ProjectionStoreV2Shape["getThread"]>(() =>
    Effect.as(failReadIfRunning, projection.thread),
  );
  const getRun = vi.fn<ProjectionStore.ProjectionStoreV2Shape["getRun"]>((_threadId, id) =>
    Effect.as(
      failReadIfRunning,
      projection.runs.find((candidate) => candidate.id === id),
    ),
  );
  const recreatedBeforeDispatch = { pending: input.recreatedBeforeDispatch === true };
  const stream = vi.fn<EventSink.EventSinkV2Shape["stream"]>(() => Stream.never);
  const markSetupPending = vi.fn(() => Effect.void);
  const setupDone = vi.fn<ThreadWorktreeRestore["Service"]["setupDone"]>(() => Effect.void);
  const layer = ProviderTurnStart.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ContextHandoffService.ContextHandoffServiceV2)({
          prepareProviderHandoff,
        }),
        Layer.mock(EventSink.EventSinkV2)({
          watchDispatch: (run, attempt) =>
            Effect.succeed(() =>
              projection.runs.some(
                (item) =>
                  item.id === run && item.activeAttemptId === attempt && item.status === "running",
              ),
            ),
          latestSequence: () => Effect.succeed(events.length),
          stream,
          writeIfRunCurrent,
          write: ({ events: incoming }) =>
            Effect.sync(() => {
              for (const event of incoming) {
                events.push(event);
                projection = ProjectionStore.applyToProjection(projection, event);
              }
              return [];
            }),
        }),
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
        BackgroundCompactionService.layer,
        DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
        Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({}),
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread: input.runSetup ?? (() => Effect.succeed({ status: "no-script" })),
        }),
        Layer.mock(ThreadWorktreeRestore)({
          markSetupPending,
          setupDone,
          runSetupOnce: (_worktreePath, setup) => setup,
          pendingSetup: () =>
            Effect.sync(() => {
              if (!recreatedBeforeDispatch.pending || input.worktreePath === undefined) return;
              recreatedBeforeDispatch.pending = false;
              return {
                project: {
                  workspaceRoot: input.workspaceRoot ?? "/tmp/native-account-project",
                  trackedFolders: [],
                } as never,
                worktreePath: input.worktreePath,
              };
            }),
        }),
        layerWorktreeLocation(input.worktreesDir, input.stateDir, input.judgeModel),
        input.withRules
          ? Layer.merge(
              Layer.mock(ProviderRegistry.ProviderRegistry)({
                getProviders: Effect.succeed([
                  {
                    instanceId: newInstanceId,
                    driver: providerThread.driver,
                    enabled: true,
                  } as ServerProvider,
                ]),
              }),
              ServerSettings.layerTest({
                providerInstances: {
                  [newInstanceId]: { driver: providerThread.driver, enabled: true },
                },
              }),
            )
          : Layer.empty,
        layerNoTaskFolders,
        input.fileSystem === undefined
          ? FileSystem.layerNoop({ exists: () => Effect.succeed(true) })
          : Layer.succeed(FileSystem.FileSystem, input.fileSystem),
        input.gitWorkflow === undefined
          ? Layer.mock(GitWorkflow.GitWorkflowService)({
              repositoryRoot: () => Effect.succeed(null),
              pruneWorktrees: () => Effect.void,
              listLocalBranchNames: () => Effect.succeed(["feature/restore"]),
              createWorktree,
              updateWorktreeSubmodules,
            })
          : Layer.succeed(GitWorkflow.GitWorkflowService, input.gitWorkflow),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: () =>
            Effect.succeedSome({
              workspaceRoot: input.workspaceRoot ?? "/tmp/native-account-project",
              trackedFolders: [],
            } as never),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getForkSourceRunIds: () => Effect.succeed(parentRecords.runs.map((run) => run.id)),
          getThreadRecords,
          getTurnStartContext,
          getProviderWakeUpIds: (id, messageIds) =>
            Effect.succeed(
              new Set(
                projection.messages
                  .filter(
                    (message) =>
                      message.threadId === id &&
                      messageIds.includes(message.id) &&
                      message.createdBy === "agent" &&
                      message.creationSource === "provider",
                  )
                  .map((message) => message.id),
              ),
            ),
          getTurnItem: () => Effect.succeed(null),
          getInheritedBackgroundTurnItems,
          getThread,
          getRun,
          getTurnStartHistory: () =>
            input.sideChat !== undefined || input.previousTurn !== undefined
              ? Effect.succeed([])
              : Effect.fail(
                  new ProjectionStore.ProjectionStoreReadError({
                    threadId,
                    cause: input.historyReadFailureAfterFallback,
                  }),
                ),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          open,
          get: () =>
            Effect.succeed(
              input.previousTurn?.liveSession === false
                ? Option.none()
                : Option.some({
                    driver: providerThread.driver,
                    providerSessionId,
                    interruptTurn,
                  } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime),
            ),
        }),
        Layer.mock(ProviderAuthService.ProviderAuthService)({ tryHandlePromptCommand }),
        Layer.mock(RunExecutionService.RunExecutionServiceV2)({
          startRootRun,
          forkBaseline: () => Effect.succeed(Effect.void),
        }),
        Layer.succeed(ProviderUsageAnalytics.ProviderTurnAnalytics, {
          runStarted: () => Effect.void,
          turnCompleted: () => Effect.void,
          runSettled: (report) => Effect.sync(() => void settledRuns.push(report.status)),
        }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({
          resolve: resolveRuntimePolicy,
        }),
      ),
    ),
  );
  return {
    layer,
    stream,
    interruptRun,
    settledRuns,
    getThreadRecords,
    getTurnStartContext,
    getInheritedBackgroundTurnItems,
    getThread,
    getRun,
    setProjection: (next: OrchestrationV2ThreadProjection) => {
      projection = next;
    },
    resolveRuntimePolicy,
    createWorktree,
    updateWorktreeSubmodules,
    markSetupPending,
    setupDone,
    open,
    fallbackEnsureThread,
    writeIfRunCurrent,
    startRootRun,
    startTurn,
    forkThread,
    prepareProviderHandoff,
    interruptTurn,
    tryHandlePromptCommand,
    events,
    oldInstanceId,
    newInstanceId,
    attemptId,
    projection: () => projection,
    start: Effect.gen(function* () {
      yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({ threadId, runId });
    }).pipe(Effect.provide(layer)),
    startWithRetry: Effect.gen(function* () {
      yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({
        threadId,
        runId,
        willRetry: true,
      });
    }).pipe(Effect.provide(layer)),
  };
}

effectIt.effect(
  "ignores command and receipt replies past eight runs while retaining accepted interrupted inputs",
  () =>
    Effect.gen(function* () {
      const h = makeLocalCommandHarness({ text: "继续做" });
      const p = h.projection();
      const m = p.messages[0]!,
        run = p.runs[0]!;
      const provider = p.providerThreads[0]!;
      const target = {
        ...provider,
        nativeThreadRef: {
          driver: provider.driver,
          nativeId: "native",
          strength: "strong" as const,
        },
      };
      const history = Array.from({ length: 10 }, (_, i) => ({
        ...run,
        id: RunId.make("history-" + i),
        ordinal: i + 1,
        status: "completed" as const,
        completedAt: m.createdAt,
        providerThreadId: provider.id,
      }));
      const first = history[0]!;
      const attempts = [
        {
          ...p.attempts[0]!,
          id: RunAttemptId.make("accepted"),
          providerThreadId: provider.id,
          nativeThreadId: "native",
          runId: first.id,
        },
      ];
      const messages = history.map((r, i) => ({
        ...m,
        id: MessageId.make("memory-aaa-" + i + "-receipt"),
        runId: r.id,
        text: i === 0 ? "真实任务" : i % 2 ? "/status" : "回执",
        ...(i > 0 && i % 2 === 0
          ? {
              notification: {
                source: { kind: "system" as const },
                outcome: "completed" as const,
                summary: "已保存",
              },
            }
          : {}),
      }));
      const turnItems = history.map(
        (r, i) =>
          ({
            type: "assistant_message",
            runId: r.id,
            status: "completed",
            streaming: false,
            text: i === 0 ? "真实答复" : "已处理",
            updatedAt: m.createdAt,
          }) as OrchestrationV2ThreadProjection["turnItems"][number],
      );
      const current = { ...run, ordinal: 12, startedAt: m.createdAt };
      const projection = { ...p, runs: [...history, current], messages, turnItems, attempts };
      h.setProjection(projection);
      const readMemory = makeContextReader(
        h,
        { ...projection, runs: [current], attempts: [] },
        Effect.succeed(projection),
        m,
        0,
      );
      const context = yield* readMemory(current, target);
      expect(context).toMatchObject({ previousUser: "真实任务", previousAssistant: "真实答复" });
      const interrupted = {
        ...first,
        status: "interrupted" as const,
        activeAttemptId: attempts[0]!.id,
      };
      const read = (delivered: boolean) =>
        readTurnContext(
          h,
          { ...projection, runs: [interrupted, current] },
          current,
          m,
          target,
          new Set(delivered ? [first.id] : []),
          0,
        );
      expect((yield* read(true)).priorAttempts).toEqual({ [first.id]: "accepted" });
      expect((yield* read(false)).priorAttempts).toEqual({});
    }),
);

effectIt.effect(
  "keeps assignment results out of earlier questions and distinguishes receipts",
  () =>
    Effect.gen(function* () {
      const h = makeLocalCommandHarness({ text: "交回" });
      const p = h.projection();
      const m = p.messages[0]!;
      const run = { ...p.runs[0]!, startedAt: m.createdAt };
      const taskIds = [NodeId.make("a"), NodeId.make("b")];
      const tasks = taskIds.map(
        (id, i) =>
          ({
            id,
            prompt: "task " + i,
            startedAt: m.createdAt,
            status: "failed",
            result: "result " + i,
            completedAt: i === 0 ? m.createdAt : DateTime.add(m.createdAt, { seconds: 1 }),
          }) as OrchestrationV2ThreadProjection["subagents"][number],
      );
      h.setProjection({ ...p, subagents: tasks });
      const read = (message: typeof m) =>
        readTurnContext(h, p, run, message, p.providerThreads[0]!, new Set(), 0);
      const question = yield* read({
        ...m,
        notification: {
          source: { kind: "delegated_task", taskIds },
          outcome: "updated",
          summary: "提问",
        },
      });
      expect(question.currentEvent).toBe("question");
      expect(question.delegatedTasks).toEqual([
        { prompt: "task 0", status: "waiting", result: null },
        { prompt: "task 1", status: "waiting", result: null },
      ]);
      const result = yield* read({
        ...m,
        delegatedCompletion: { parentRunId: run.id, generation: 1, taskIds },
      });
      expect(result.currentEvent).toBe("failed_return");
      expect(result.delegatedTasks).toEqual([
        { prompt: "task 0", status: "failed", result: "result 0" },
        { prompt: "task 1", status: "running", result: null },
      ]);
      const receipt = {
        id: MessageId.make("memory-auto-abc-1-receipt"),
        notification: {
          source: { kind: "system" as const },
          outcome: "completed" as const,
          summary: "已保存",
        },
      };
      expect(isReceipt(receipt)).toBe(true);
      expect(isReceipt({ ...receipt, id: MessageId.make("message:launch-notice:1") })).toBe(false);
      expect(isReceipt({ id: receipt.id })).toBe(false);
    }),
);

effectIt.effect("checks a local design assignment only on the child's first run", () =>
  Effect.gen(function* () {
    const h = makeLocalCommandHarness({ text: "做页面" });
    const p = h.projection();
    const parent = ThreadId.make("assignment-parent");
    const lineage = {
      parentThreadId: parent,
      relationshipToParent: "subagent" as const,
      rootThreadId: parent,
    };
    const taskId = NodeId.make("design-task");
    const read = (ordinal: number, thread: typeof p.thread) =>
      readTurnContext(
        h,
        { ...p, thread },
        { ...p.runs[0]!, ordinal, delegatedTaskId: taskId },
        p.messages[0]!,
        p.providerThreads[0]!,
        new Set(),
        0,
      );
    const child = { ...p.thread, lineage };
    expect((yield* read(1, child)).designAssignment).toEqual({ parentId: parent, taskId });
    expect((yield* read(2, child)).designAssignment).toBeUndefined();
    expect((yield* read(1, p.thread)).designAssignment).toBeUndefined();
  }),
);

const tasteTestLayer = Layer.merge(
  SqlitePersistence.layerMemory,
  Layer.mock(SecretResolver.SecretResolver)({}),
);
const scoringState = Effect.gen(function* () {
  const root = "/tmp/provider-turn-start-state";
  const db = yield* SqlClient.SqlClient;
  const entry = yield* TasteStore.create(db, {
    scene: "ui",
    title: "按钮",
    recallWhen: "界面",
    want: "清晰",
    avoid: "重复",
  });
  yield* backfillQuestions(db, () =>
    Effect.succeed(
      JSON.stringify({ questions: [{ id: entry.id, question: "设计界面吗？", generalUi: false }] }),
    ),
  );
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    // These startup tests also exercise the optional pre-dispatch link recheck.
    tasteRelationRecallEnabled: true,
    judgeModel: {
      protocol: "systemone" as const,
      model: "test",
      baseUrl: "https://judge.test",
      // The per-key request window outlives each fixture's test clock.
      apiKey: "fake-" + entry.id,
    },
  };
  const state = {
    db,
    resolver: yield* SecretResolver.SecretResolver,
    entries: [entry],
    stop: yield* Deferred.make<void>(),
    settings,
  };
  yield* Effect.addFinalizer(() => Effect.sync(() => TasteRecall.deactivate(root)));
  const answer = (questions: Record<string, unknown>) =>
    Response.json({
      answers: Object.fromEntries(
        Object.keys(questions).map((id) => [
          id,
          { type: "noul", noul: id === "entry:" + entry.id ? 1 : 0 },
        ]),
      ),
    });
  return { root, entry, state, settings, db, answer };
});

function traceTaste(onRecheck?: () => void) {
  const spans: Tracer.Span[] = [];
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      if (span.name === "TasteRecall.recheck") onRecheck?.();
      return span;
    },
  });
  const ended = () => spans.filter((s) => s.status._tag === "Ended");
  return {
    tracer,
    selected: () => ended().some((s) => s.name === "TasteRecall.select"),
    counts: () =>
      ended()
        .filter((s) => s.attributes.has("tasteRecall.earlyRequests"))
        .map((s) => [
          s.attributes.get("tasteRecall.earlyRequests"),
          s.attributes.get("tasteRecall.unusedRequests"),
        ]),
  };
}

const linkPeer = Effect.fn("test.linkPeer")(function* (
  root: string,
  { db, entry }: Effect.Success<typeof scoringState>,
) {
  const peer = yield* TasteStore.create(db, {
    scene: "ui",
    title: "来源标注",
    recallWhen: "报表",
    want: "附上出处",
    avoid: "省去出处",
  });
  const link = (connected: boolean) =>
    TasteLinks.setRelation(db, {
      id: entry.id,
      relatedId: peer.id,
      expectedVersion: entry.version,
      expectedRelatedVersion: peer.version,
      connected,
    });
  yield* link(true);
  yield* TasteRecall.refresh(root, false);
  return { peer, unlink: link(false) };
});

effectIt.effect.each(["accepted", "interrupted", "stopped during recheck"] as const)(
  "rechecks links and counts early requests once when provider startup is %s",
  (outcome) =>
    Effect.gen(function* () {
      const fixture = yield* scoringState;
      const { root, state, db, entry, answer } = fixture;
      TasteRecall.activate(root, state);
      const { peer, unlink } = yield* linkPeer(root, fixture);
      const h = makeLocalCommandHarness({
        text: "设计界面",
        sideChat: { contextRun: "delivered" },
      });
      // Simulate a committed stop whose event has not reached the listener yet.
      const trace = traceTaste(outcome === "stopped during recheck" ? h.interruptRun : undefined);
      const readRun = h.getRun.getMockImplementation()!;
      let disconnected = false;
      h.getRun.mockImplementation((...args) =>
        Effect.gen(function* () {
          if (!disconnected && trace.selected()) {
            expect(h.startTurn).not.toHaveBeenCalled();
            yield* unlink.pipe(Effect.orDie);
            disconnected = true;
          }
          return yield* readRun(...args);
        }),
      );
      if (outcome === "interrupted") h.startTurn.mockImplementation(() => Effect.interrupt);
      let calls = 0;
      const exit = yield* h.start.pipe(
        Effect.withTracer(trace.tracer),
        Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
          calls++;
          const { questions } = (await new Request(url, init).json()) as {
            questions: Record<string, unknown>;
          };
          return answer(questions);
        }),
        Effect.exit,
      );
      expect(disconnected).toBe(true);
      expect(calls).toBe(4);
      expect(trace.counts()).toEqual([[calls, outcome === "accepted" ? 0 : calls]]);
      expect(exit._tag).toBe(outcome === "accepted" ? "Success" : "Failure");
      if (outcome === "stopped during recheck") {
        expect(exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
        expect(h.startTurn).not.toHaveBeenCalled();
        expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toEqual([]);
        return;
      }
      expect(h.startTurn).toHaveBeenCalledOnce();
      const text = h.startTurn.mock.calls[0]![0].message.text;
      expect(text).toContain(entry.want);
      expect(text).not.toContain(peer.want);
      const rows = yield* db<{
        matched: string;
        selected: string;
        selection_meta: string;
      }>`SELECT matched, selected, selection_meta FROM vibeboss_taste_runs`;
      expect(rows).toHaveLength(outcome === "accepted" ? 1 : 0);
      if (outcome === "accepted") {
        expect(JSON.parse(rows[0]!.matched)).toEqual([entry.id]);
        expect(JSON.parse(rows[0]!.selected)).toEqual([entry.id]);
        expect(rows[0]!.selection_meta).not.toContain(peer.id);
      }
    }).pipe(Effect.scoped, Effect.provide(tasteTestLayer)),
);

effectIt.effect.each(["current", "delivered"] as const)(
  "counts all early requests as unused when disabled with %s side context",
  (contextRun) =>
    Effect.gen(function* () {
      const { root, state, db, entry, answer } = yield* scoringState;
      TasteRecall.activate(root, state);
      const h = makeLocalCommandHarness({ text: "设计界面", sideChat: { contextRun } });
      const trace = traceTaste();
      const asked = yield* Deferred.make<void>();
      const open = h.open.getMockImplementation()!;
      h.open.mockImplementation(() =>
        Effect.gen(function* () {
          yield* Deferred.await(asked);
          TasteRecall.deactivate(root);
          return yield* open();
        }),
      );
      let calls = 0;
      yield* h.start.pipe(
        Effect.withTracer(trace.tracer),
        Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
          const { questions } = (await new Request(url, init).json()) as {
            questions: Record<string, unknown>;
          };
          if (++calls === 4) Deferred.doneUnsafe(asked, Effect.void);
          return answer(questions);
        }),
      );
      expect(calls).toBe(4);
      expect(h.startTurn).toHaveBeenCalledOnce();
      const text = h.startTurn.mock.calls[0]![0].message.text;
      expect(text.includes("SIDE_CHAT_CONTEXT")).toBe(contextRun === "current");
      expect(text).not.toContain(entry.want);
      expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toEqual([]);
      expect(trace.counts()).toEqual([[calls, calls]]);
    }).pipe(Effect.scoped, Effect.provide(tasteTestLayer)),
);

// Same final projection and mock answers. For the serial control, enable the
// judge only when preparation finishes so both arms use the real delivery path.
effectIt.effect.each([
  { driver: "Claude", setup: 300, delay: 1200 },
  { driver: "Codex", setup: 2500, delay: 1200 },
  { driver: "Claude", setup: 300, delay: 6000 },
  { driver: "Claude", setup: 300, delay: 9000 },
  { driver: "Codex", setup: 2500, delay: 9000 },
  { driver: "Claude", setup: 300, delay: 150 },
  { driver: "Codex", setup: 2500, delay: 150 },
])(
  "measures $driver startup with $setup ms of preparation and $delay ms of judgment",
  ({ driver, setup, delay }) =>
    Effect.gen(function* () {
      const { root, entry, state, db, answer } = yield* scoringState;
      const wait = Math.min(delay, 8000);
      const run = Effect.fn(function* (parallel: boolean) {
        const h = makeLocalCommandHarness({
          text: "设计界面",
          sideChat: { contextRun: "delivered" },
        });
        const opened = yield* Deferred.make<void>();
        const asked = yield* Deferred.make<void>();
        const response = Promise.withResolvers<void>();
        const requests: string[] = [];
        const mock: typeof fetch = async (url, init) => {
          const packet = (await new Request(url, init).json()) as {
            questions: Record<string, unknown>;
          };
          requests.push(JSON.stringify(packet));
          init?.signal?.addEventListener("abort", () => response.reject(new Error("aborted")), {
            once: true,
          });
          if (requests.length === 4) Deferred.doneUnsafe(asked, Effect.void);
          await response.promise;
          if (delay === 150) return new Response(null, { status: 503 });
          return answer(packet.questions);
        };
        const open = h.open.getMockImplementation()!;
        h.open.mockImplementation(() =>
          Deferred.succeed(opened, undefined).pipe(
            Effect.andThen(Effect.sleep(setup)),
            Effect.tap(() => Effect.sync(() => TasteRecall.activate(root, state))),
            Effect.andThen(open()),
          ),
        );
        if (parallel) TasteRecall.activate(root, state);
        let sent = -1;
        const start = (yield* DateTime.now).epochMilliseconds;
        h.startTurn.mockImplementation(() =>
          Effect.map(DateTime.now, (t) => {
            sent = t.epochMilliseconds - start;
          }),
        );
        const pending = yield* h.start.pipe(
          Effect.provideService(FetchHttpClient.Fetch, mock),
          Effect.forkChild,
        );
        yield* Deferred.await(opened);
        if (!parallel) yield* TestClock.adjust(setup);
        yield* Deferred.await(asked);
        yield* TestClock.adjust(wait);
        if (delay <= wait) response.resolve();
        if (parallel && setup > delay) yield* TestClock.adjust(setup - delay);
        yield* Fiber.join(pending);
        if (delay > wait) {
          yield* TestClock.adjust(delay - wait);
          response.resolve();
        }
        expect(requests).toHaveLength(4);
        expect(h.startTurn).toHaveBeenCalledOnce();
        const text = h.startTurn.mock.calls[0]![0].message.text;
        expect(text.includes(entry.want)).toBe(delay === 1200 || delay === 6000);
        const [row] = yield* db<{
          matched: string;
          selected: string;
          selection_meta: string;
          latency_ms: number;
        }>`select matched,selected,selection_meta,latency_ms from vibeboss_taste_runs`;
        expect(row!.latency_ms).toBe(wait);
        const { sources, overBudget, present, status } = JSON.parse(row!.selection_meta);
        yield* db`delete from vibeboss_taste_runs`;
        return {
          sent,
          selection: {
            requests: requests.sort(),
            text,
            sources,
            overBudget,
            present,
            status,
            matched: row!.matched,
            selected: row!.selected,
          },
        };
      });
      const serial = yield* run(false);
      const parallel = yield* run(true);
      yield* Console.log("simulated recall", {
        driver,
        setup,
        delay,
        serial: serial.sent,
        parallel: parallel.sent,
        saved: serial.sent - parallel.sent,
      });
      expect(parallel.selection).toEqual(serial.selection);
      expect(serial.sent).toBe(setup + wait);
      expect(parallel.sent).toBe(Math.max(setup, wait));
    }).pipe(Effect.scoped, Effect.provide(tasteTestLayer)),
);

effectIt.effect.each(["open failure", "stop while opening", "replaced attempt"] as const)(
  "cancels every early request on %s before running",
  (reason) =>
    Effect.gen(function* () {
      const { root, state, db } = yield* scoringState;
      TasteRecall.activate(root, state);
      const h = makeLocalCommandHarness({ text: "设计界面", openFailure: "provider unavailable" });
      const release = yield* Deferred.make<void>();
      const pendingEvent = yield* Deferred.make<OrchestrationV2StoredEvent>();
      h.stream.mockReturnValue(Stream.fromEffect(Deferred.await(pendingEvent)));
      const open = h.open.getMockImplementation()!;
      h.open.mockImplementation(() => Deferred.await(release).pipe(Effect.andThen(open())));
      const asked = yield* Deferred.make<void>();
      const cancelled = yield* Deferred.make<void>();
      let calls = 0,
        aborts = 0;
      const pending = yield* h.start.pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          (_url, init) =>
            new Promise<Response>((_ok, fail) => {
              init?.signal?.addEventListener("abort", () => {
                fail(new Error("cancelled"));
                if (++aborts === 4) Deferred.doneUnsafe(cancelled, Effect.void);
              });
              if (++calls === 4) Deferred.doneUnsafe(asked, Effect.void);
            }),
        ),
        Effect.exit,
        Effect.forkChild,
      );
      yield* Deferred.await(asked);
      expect(h.stream).toHaveBeenCalledWith({
        threadId: h.projection().thread.id,
        eventType: "run.updated",
        afterSequence: 0,
      });
      if (reason !== "open failure") {
        const run = h.projection().runs.find((r) => r.activeAttemptId === h.attemptId)!;
        yield* Deferred.succeed(pendingEvent, {
          sequence: 1,
          commandId: null,
          event: {
            id: EventId.make("stop"),
            type: "run.updated",
            threadId: run.threadId,
            runId: run.id,
            occurredAt: yield* DateTime.now,
            payload:
              reason === "replaced attempt"
                ? { ...run, activeAttemptId: RunAttemptId.make("new") }
                : { ...run, status: "interrupted" },
          },
        });
        yield* Deferred.await(cancelled);
      }
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(pending);
      expect(aborts).toBe(4);
      expect(h.startTurn).not.toHaveBeenCalled();
      expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(tasteTestLayer)),
);

effectIt.effect.each(["resume", "command", "compact", "receipt", "remote"] as const)(
  "does not send %s input for scoring or inject a memory in the prompt",
  (mode) =>
    Effect.gen(function* () {
      const { root, state, db } = yield* scoringState;
      TasteRecall.activate(root, state);
      const h = makeLocalCommandHarness({
        text:
          mode === "command" ? "/preview 设计界面" : mode === "compact" ? "/compact" : "设计界面",
        manualContinuation: mode === "resume",
        previousMessages: mode === "compact" ? ["上一轮"] : [],
        sideChat: { contextRun: "delivered" },
      });
      // These slash commands reach the provider, unlike the local sign-out command.
      h.tryHandlePromptCommand.mockReturnValue(Effect.succeed(false));
      const p = h.projection();
      if (mode === "remote")
        h.setProjection({
          ...p,
          thread: {
            ...p.thread,
            delegatedFrom: {
              environmentId: EnvironmentId.make("remote"),
              threadId: ThreadId.make("parent"),
              title: "Linked parent",
            },
          },
        });
      if (mode === "receipt") {
        const id = MessageId.make("memory-auto-abc-1-receipt");
        h.setProjection({
          ...p,
          runs: p.runs.map((r) => ({ ...r, userMessageId: id })),
          messages: [
            {
              ...p.messages[0]!,
              id,
              notification: { source: { kind: "system" }, outcome: "completed", summary: "已保存" },
            },
          ],
        });
      }
      const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
      yield* h.start.pipe(Effect.provideService(FetchHttpClient.Fetch, send));
      expect(send).not.toHaveBeenCalled();
      const input = h.startTurn.mock.calls[0]![0];
      if (mode === "resume") expect(input.resume).toBe(true);
      expect(input.message.text).not.toContain("避坑记忆");
      expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(tasteTestLayer)),
);

const pointFixture = Effect.fn(function* (root: string, fillTo?: number) {
  const fs = yield* FileSystem.FileSystem;
  const dir = root + "/library/业务知识/生成文档/知识点";
  yield* fs.makeDirectory(dir, { recursive: true });
  const body = "撤单数除以总订单数，排除测试订单。";
  const frame =
    "## 知识库（本轮相关）\n\n取消率（酒店）\n\n出处　本地 · 取消率 · 你说的 · 对话 business · 消息 message-1";
  const point = renderGenerated(
    {
      kind: "point",
      title: "取消率",
      type: "口径",
      aliases: ["退订比例"],
      scope: "酒店",
      revision: 1,
      sources: [
        {
          kind: "conversation",
          threadId: "business",
          messageId: "message-1",
          quote: "不发送的原话",
        },
      ],
    },
    fillTo ? body.padEnd(fillTo - frame.length, "文") : body,
  );
  const path = dir + "/取消率.md";
  yield* fs.writeFileString(path, point.text);
  yield* rebuild(root + "/library").pipe(Effect.provide(Path.layer));
  return { ...point, path };
});

effectIt.effect.each(["available", "unavailable"] as const)(
  "packs complete preferences within the small remaining budget when history is %s",
  (history) =>
    Effect.gen(function* () {
      const { root, entry, db, state } = yield* scoringState;
      const long = yield* TasteStore.create(db, {
        scene: "ui",
        title: "界面配色",
        recallWhen: "界面",
        want: "保持统一色调".repeat(45),
        avoid: "相近颜色",
      });
      TasteRecall.activate(root, {
        ...state,
        settings: DEFAULT_SERVER_SETTINGS,
        entries: [entry, long],
      });
      // Half the window is reserved for work. Fewer than 171 characters remain
      // for the two memory blocks after accounting for the user's text.
      const h = makeLocalCommandHarness({
        text: "设计界面按钮和界面配色",
        sideChat: { contextRun: "delivered", modelContextWindow: 1024 },
      });
      const read = h.getThreadRecords.getMockImplementation()!;
      let failures = 0;
      h.getThreadRecords.mockImplementation((threadId, fields, filter) => {
        if (history === "unavailable" && filter?.turnItemTypes?.includes("compaction")) {
          failures++;
          return Effect.fail(new ProjectionStore.ProjectionStoreReadError({ threadId }));
        }
        return read(threadId, fields, filter);
      });
      yield* h.start;
      expect(failures).toBe(history === "unavailable" ? 1 : 0);
      expect(h.startTurn).toHaveBeenCalledOnce();
      const text = h.startTurn.mock.calls[0]![0].message.text;
      expect(text).toContain(entry.want);
      expect(text).not.toContain("保持统一色调");
      const rows = yield* db<{
        selected: string;
        selection_meta: string;
      }>`SELECT selected,selection_meta FROM vibeboss_taste_runs`;
      expect(rows).toHaveLength(1);
      expect(JSON.parse(rows[0]!.selected)).toEqual([entry.id]);
      expect(JSON.parse(rows[0]!.selection_meta).overBudget).toContain(long.id);
    }).pipe(Effect.scoped, Effect.provide(tasteTestLayer)),
);

// Exercise the real wrapper, including the point and both types of receipts.
effectIt.effect.each([
  { taste: true, knowledge: false },
  { taste: false, knowledge: true },
  { taste: true, knowledge: true },
  { taste: false, knowledge: false },
  { taste: true, knowledge: true, variant: "exact" },
  { taste: true, knowledge: true, variant: "over" },
  { taste: true, knowledge: true, variant: "failed" },
])(
  "sends independent notes (taste=$taste, knowledge=$knowledge, variant=$variant) and retracts the dropped attempt",
  ({ taste, knowledge, variant }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "turn-memory-" });
      const db = yield* SqlClient.SqlClient;
      const base = yield* TasteStore.create(db, {
        scene: "ui",
        title: "按钮",
        recallWhen: "界面",
        want: "清晰",
        avoid: "重复",
      });
      const boundary = variant === "exact" || variant === "over";
      const entry = boundary
        ? {
            ...base,
            want:
              base.want + "偏".repeat(2000 - packPicks([{ entry: base }], new Set()).note.length),
          }
        : base;
      if (taste) {
        TasteRecall.activate(root, {
          db,
          resolver: yield* SecretResolver.SecretResolver,
          entries: [entry],
          stop: yield* Deferred.make<void>(),
          settings: DEFAULT_SERVER_SETTINGS,
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => TasteRecall.deactivate(root)));
      }
      const harness = makeLocalCommandHarness({
        text: "设计界面按钮，说明退订比例",
        sideChat: { contextRun: "delivered" },
        workspaceRoot: root,
        stateDir: root,
        fileSystem: fs,
      });
      const { id, projectId } = harness.projection().thread;
      yield* fs.makeDirectory(root + "/vibeboss");
      yield* fs.writeFileString(
        root + "/vibeboss/knowledge.json",
        JSON.stringify({ version: 1, folder: root + "/library" }),
      );
      // A conversation's explicit choice overrides the opposite project default.
      yield* fs.writeFileString(
        root + "/vibeboss/knowledge-selections.json",
        JSON.stringify({
          version: 1,
          threads: { [id]: { enabled: knowledge, categories: null } },
          projects: { [projectId]: { enabled: !knowledge, categories: null } },
        }),
      );
      const point = yield* pointFixture(
        root,
        boundary ? (variant === "over" ? 1599 : 1598) : undefined,
      );
      if (variant === "failed") {
        harness.startTurn.mockReturnValue(Effect.die("provider refused the prompt"));
        // The worker logs a failure after the running write. The observable
        // outcome here is a refused prompt with no receipt on either side.
        yield* harness.start;
        expect(harness.startTurn).toHaveBeenCalledOnce();
        expect(harness.startTurn.mock.calls[0]![0].message.text).toContain("排除测试订单");
        expect(yield* db`SELECT entry_id FROM vibeboss_kb_deliveries`).toEqual([]);
        expect(yield* db`SELECT selected FROM vibeboss_taste_runs`).toEqual([]);
        return;
      }
      yield* harness.start;
      const text = harness.startTurn.mock.calls[0]![0].message.text;
      expect(text.includes(entry.want)).toBe(taste);
      expect(text.includes("<knowledge_base>")).toBe(knowledge);
      const delivered = knowledge && variant !== "over";
      expect(text.includes("撤单数除以总订单数，排除测试订单。")).toBe(delivered);
      expect(text.includes("你说的 · 对话 business · 消息 message-1")).toBe(delivered);
      if (boundary) {
        const actual = text.slice(text.indexOf("## 避坑记忆"), text.indexOf("\n\nUser message:"));
        expect(actual.length).toBe(variant === "exact" ? 3600 : 2000);
      }
      expect(text).not.toContain("不发送的原话");
      expect(text.endsWith("设计界面按钮，说明退订比例")).toBe(true);
      expect(yield* db`SELECT entry_id,revision,method FROM vibeboss_kb_deliveries`).toEqual(
        delivered ? [{ entry_id: point.id, revision: 1, method: "name" }] : [],
      );
      expect(yield* db`SELECT selected FROM vibeboss_taste_runs`).toEqual(
        taste ? [{ selected: JSON.stringify([entry.id]) }] : [],
      );
      expect(yield* db`SELECT delivered FROM vibeboss_taste_runs`).toEqual(
        taste ? [{ delivered: 0 }] : [],
      );
      expect(yield* db`SELECT delivered FROM vibeboss_kb_deliveries`).toEqual(
        delivered ? [{ delivered: 0 }] : [],
      );
      yield* harness.startRootRun.mock.calls[0]![0].loadDroppedInlineHandoffs!();
      expect(yield* db`SELECT entry_id FROM vibeboss_kb_deliveries`).toEqual([]);
      expect(yield* db`SELECT selected FROM vibeboss_taste_runs`).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(tasteTestLayer, NodeFileSystem.layer))),
);

effectIt.effect.each(["stop event", "judge response"] as const)(
  "stops before sending when the run is interrupted during taste recall and %s arrives first",
  (first) =>
    Effect.gen(function* () {
      const root = "/tmp/provider-turn-start-state";
      const db = yield* SqlClient.SqlClient;
      const entry = yield* TasteStore.create(db, {
        scene: "ui",
        title: "按钮",
        recallWhen: "界面",
        want: "清晰",
        avoid: "重复",
      });
      TasteRecall.activate(root, {
        db,
        resolver: yield* SecretResolver.SecretResolver,
        entries: [entry],
        stop: yield* Deferred.make<void>(),
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          judgeModel: {
            protocol: "systemone",
            model: "test",
            baseUrl: "https://judge.test",
            apiKey: "fake-" + entry.id,
          },
        },
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => TasteRecall.deactivate(root)));
      const harness = makeLocalCommandHarness({
        text: "设计界面",
        sideChat: { contextRun: "current" },
      });
      const stop = yield* Deferred.make<OrchestrationV2StoredEvent>();
      harness.stream.mockReturnValue(Stream.fromEffect(Deferred.await(stop)));
      const requested = yield* Deferred.make<void>();
      const response = Promise.withResolvers<Response>();
      let aborted = false;
      const trace = traceTaste();
      let calls = 0;
      const pending = yield* harness.start.pipe(
        Effect.withTracer(trace.tracer),
        Effect.provideService(FetchHttpClient.Fetch, (_url, init) => {
          calls++;
          init?.signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              response.reject(new Error("aborted"));
            },
            { once: true },
          );
          Deferred.doneUnsafe(requested, Effect.void);
          return response.promise.then((r) => r.clone());
        }),
        Effect.exit,
        Effect.forkChild,
      );
      yield* Deferred.await(requested);
      yield* TestClock.adjust(100);
      expect(harness.stream).toHaveBeenCalledWith({
        threadId: harness.projection().thread.id,
        eventType: "run.updated",
        afterSequence: harness.events.length,
      });
      harness.interruptRun();
      if (first === "stop event") {
        const event = harness.events.findLast((event) => event.type === "run.updated")!;
        yield* Deferred.succeed(stop, {
          sequence: harness.events.length + 1,
          commandId: null,
          event: { ...event, payload: { ...event.payload, status: "interrupted" } },
        });
      } else {
        response.resolve(Response.json({ answers: { [entry.id]: { type: "noul", noul: 1 } } }));
      }
      // Joining without advancing the clock again rules out waiting for the judge deadline.
      const exit = yield* Fiber.join(pending);
      expect(exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      expect(aborted).toBe(first === "stop event");
      expect(calls).toBeGreaterThan(0);
      expect(trace.counts()).toEqual([[calls, calls]]);
      expect(harness.startTurn).not.toHaveBeenCalled();
      expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toEqual([]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(SqlitePersistence.layerMemory, Layer.mock(SecretResolver.SecretResolver)({})),
      ),
    ),
);
effectIt.effect.each([
  "yes",
  "none",
  "unavailable",
  "timeout",
  "closed",
  "changed",
  "changed during status read",
  "stopped",
  "both",
  "taste disabled during knowledge wait",
  "linked with default settings",
  "linked after knowledge wait",
  "unlinked after knowledge wait",
  "stopped during recheck",
  "stopped after snapshot",
  "stopped on acceptance",
  "edited after snapshot",
  "missing after snapshot",
] as const)("delivers knowledge only after the actual session is ready (%s)", (mode) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "knowledge-judge-" });
    const fixture = yield* scoringState;
    const { db, state, entry } = fixture;
    const withLink =
      mode === "linked with default settings" ||
      mode === "linked after knowledge wait" ||
      mode === "unlinked after knowledge wait" ||
      mode === "stopped during recheck";
    const disableTaste = mode === "taste disabled during knowledge wait";
    const both =
      mode === "both" ||
      withLink ||
      disableTaste ||
      mode === "stopped after snapshot" ||
      mode === "edited after snapshot" ||
      mode === "missing after snapshot" ||
      mode === "stopped on acceptance";
    const judgeBoth = both || mode === "timeout";
    if (judgeBoth) {
      TasteRecall.activate(
        root,
        mode === "linked with default settings"
          ? {
              ...state,
              settings: { ...DEFAULT_SERVER_SETTINGS, judgeModel: state.settings.judgeModel },
            }
          : state,
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => TasteRecall.deactivate(root)));
    }
    const linked = withLink ? yield* linkPeer(root, fixture) : null;
    const harness = makeLocalCommandHarness({
      text: "设计界面按钮，说明退订比例",
      stateDir: root,
      workspaceRoot: root,
      fileSystem: fs,
      sideChat: { contextRun: "delivered" },
      judgeModel: state.settings.judgeModel,
    });
    const { id, projectId } = harness.projection().thread;
    yield* fs.makeDirectory(root + "/vibeboss");
    yield* fs.writeFileString(
      root + "/vibeboss/knowledge.json",
      JSON.stringify({ version: 1, folder: root + "/library" }),
    );
    const set = (enabled: boolean) =>
      setSelection({
        threadId: id,
        projectId,
        selection: { enabled, categories: ["业务知识"] },
      }).pipe(Effect.provide(layerWorktreeLocation(managedWorktreesDir, root)));
    const point = yield* pointFixture(root);
    yield* set(true);
    const requested = yield* Deferred.make<void>();
    const finish = Promise.withResolvers<Response>();
    const calls: string[] = [];
    const stop = yield* Deferred.make<OrchestrationV2StoredEvent>();
    const active = yield* Deferred.make<void>();
    const interrupt = () => {
      expect(harness.startTurn).not.toHaveBeenCalled();
      const last = harness.events.findLast((e) => e.type === "run.updated")!;
      expect(last.payload.status).toBe("running");
      harness.interruptRun();
      Deferred.doneUnsafe(
        stop,
        Effect.succeed({
          sequence: harness.events.length + 1,
          commandId: null,
          event: { ...last, payload: { ...last.payload, status: "interrupted" } },
        }),
      );
    };
    const trace = traceTaste(mode === "stopped during recheck" ? interrupt : undefined);
    if (mode === "stopped on acceptance")
      harness.startTurn.mockImplementation(() => Effect.sync(harness.interruptRun));
    harness.stream.mockImplementation(() =>
      Stream.fromEffect(
        Effect.gen(function* () {
          // A stop listener can be constructed before the status read. Wait for subscription.
          if ((!both || trace.selected()) && harness.events.some((e) => e.type === "run.updated"))
            yield* Deferred.succeed(active, undefined);
          return yield* Deferred.await(stop);
        }),
      ),
    );
    let aborted = false;
    const mock: typeof fetch = async (url, init) => {
      const packet = (await new Request(url, init).json()) as {
        questions: Record<string, unknown>;
      };
      const keys = Object.keys(packet.questions);
      if (!keys.includes(point.id)) {
        calls.push("taste");
        if (mode === "timeout") {
          return new Promise<Response>((_, reject) => {
            init!.signal!.addEventListener("abort", () => reject(new Error("cancelled")), {
              once: true,
            });
          });
        }
        return Response.json({
          answers: Object.fromEntries(
            keys.map((k) => [
              k,
              { type: "noul", noul: !linked || k === "entry:" + entry.id ? 1 : 0 },
            ]),
          ),
        });
      }
      calls.push("knowledge");
      expect(keys).toEqual([point.id]);
      expect(JSON.stringify(packet)).not.toContain("不发送的原话");
      init?.signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          finish.reject(new Error("cancelled"));
        },
        { once: true },
      );
      Deferred.doneUnsafe(requested, Effect.void);
      return finish.promise;
    };
    const pending = yield* harness.start.pipe(
      Effect.withTracer(trace.tracer),
      Effect.provideService(FetchHttpClient.Fetch, mock),
      Effect.exit,
      Effect.forkChild,
    );
    yield* Deferred.await(requested);
    yield* TestClock.adjust(20);
    expect(yield* db`SELECT entry_id FROM vibeboss_kb_deliveries`).toEqual([]);
    if (mode === "timeout") {
      expect(calls).toHaveLength(5);
      yield* TestClock.adjust(8_000 - 20 - 1);
      expect(harness.startTurn).not.toHaveBeenCalled();
      yield* TestClock.adjust(1);
    } else if (mode === "stopped") {
      yield* Deferred.await(active);
      interrupt();
    } else if (mode === "closed") yield* set(false);
    else {
      if (mode === "changed") yield* fs.writeFileString(point.path, point.text + "用户已修改。");
      if (disableTaste) {
        yield* Deferred.await(active);
        expect(harness.startTurn).not.toHaveBeenCalled();
        TasteRecall.deactivate(root);
      }
      if (
        mode === "changed during status read" ||
        (mode === "unlinked after knowledge wait" && linked)
      ) {
        // Arm the pre-verification status read before the knowledge judge replies.
        yield* Deferred.await(active);
        expect(harness.startTurn).not.toHaveBeenCalled();
        const getRun = harness.getRun.getMockImplementation()!;
        const change: Effect.Effect<void> = linked
          ? Effect.orDie(linked.unlink)
          : Effect.orDie(fs.writeFileString(point.path, point.text + "文件被改写。"));
        harness.getRun.mockImplementationOnce((...args) =>
          change.pipe(Effect.andThen(getRun(...args))),
        );
      }
      if (mode.endsWith("after snapshot")) {
        yield* Deferred.await(active);
        const read = harness.getRun.getMockImplementation()!;
        let reads = 0;
        harness.getRun.mockImplementation((...args) =>
          read(...args).pipe(
            Effect.tap(() => {
              if (++reads !== 2) return Effect.void;
              if (mode === "missing after snapshot")
                return fs.remove(point.path).pipe(Effect.orDie);
              if (mode === "edited after snapshot")
                return fs
                  .writeFileString(
                    point.path,
                    point.text.replace("撤单数除以总订单数，排除测试订单。", "只计算已支付订单。"),
                  )
                  .pipe(Effect.orDie);
              return Effect.sync(interrupt);
            }),
          ),
        );
      }
      finish.resolve(
        mode === "unavailable"
          ? new Response(null, { status: 503 })
          : Response.json({
              answers: { [point.id]: { type: "noul", noul: mode === "none" ? 0 : 1 } },
            }),
      );
    }
    const exit = yield* Fiber.join(pending);
    expect(calls.filter((c) => c === "knowledge")).toHaveLength(1);
    expect(calls.filter((c) => c === "taste")).toHaveLength(judgeBoth ? 4 : 0);
    if (mode === "stopped on acceptance") {
      expect(harness.startTurn).toHaveBeenCalledOnce();
      expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toEqual([]);
      expect(yield* db`SELECT 1 FROM vibeboss_kb_deliveries`).toEqual([]);
      return;
    }
    if (mode === "stopped during recheck" || mode === "stopped after snapshot") {
      expect(Deferred.isDoneUnsafe(stop)).toBe(true);
      expect(harness.startTurn).not.toHaveBeenCalled();
      expect(exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toEqual([]);
      expect(yield* db`SELECT 1 FROM vibeboss_kb_deliveries`).toEqual([]);
      expect(trace.counts()).toEqual([[4, 4]]);
      return;
    }
    if (mode === "stopped") expect(harness.startTurn).not.toHaveBeenCalled();
    else expect(harness.startTurn).toHaveBeenCalledOnce();
    if (mode === "stopped" || mode === "closed" || mode === "timeout") expect(aborted).toBe(true);
    const text = harness.startTurn.mock.calls[0]?.[0].message.text ?? "";
    const edited =
      mode === "changed" ||
      mode === "changed during status read" ||
      mode === "edited after snapshot";
    const sent =
      mode !== "missing after snapshot" &&
      (edited || both || ["yes", "unavailable", "timeout"].includes(mode));
    expect(text.includes("排除测试订单")).toBe(sent && mode !== "edited after snapshot");
    if (edited) {
      const disk = yield* fs.readFileString(point.path);
      expect(text).toContain(
        mode === "edited after snapshot"
          ? "只计算已支付订单。"
          : mode === "changed"
            ? "用户已修改。"
            : "文件被改写。",
      );
      expect(yield* db`SELECT revision,digest FROM vibeboss_kb_deliveries`).toEqual([
        { revision: 2, digest: digest(disk) },
      ]);
    }
    if (mode === "closed") expect(text).not.toContain("<knowledge_base>");
    if (mode === "changed during status read")
      expect(yield* fs.readFileString(point.path)).toContain("文件被改写。");
    if (disableTaste) {
      expect(text).not.toContain(entry.want);
      expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toEqual([]);
      expect(trace.counts()).toEqual([[4, 4]]);
    } else if (both) expect(text).toContain(entry.want);
    if (linked) {
      const kept = mode === "linked after knowledge wait";
      expect(text.includes(linked.peer.want)).toBe(kept);
      const rows = yield* db<{
        matched: string;
        selected: string;
        selection_meta: string;
      }>`SELECT matched,selected,selection_meta FROM vibeboss_taste_runs`;
      expect(rows).toHaveLength(1);
      for (const list of [rows[0]!.matched, rows[0]!.selected]) {
        expect(JSON.parse(list)).toContain(entry.id);
        expect(JSON.parse(list).includes(linked.peer.id)).toBe(kept);
      }
      if (!kept) expect(rows[0]!.selection_meta).not.toContain(linked.peer.id);
      expect(trace.counts()).toEqual([[4, 0]]);
    }
    expect(yield* db`SELECT method FROM vibeboss_kb_deliveries`).toEqual(
      sent
        ? [
            {
              method: mode === "yes" || both || edited ? "judge" : "fallback",
            },
          ]
        : [],
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(tasteTestLayer, NodeFileSystem.layer))),
);

const projectTurns = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "project-turns-" });
  const stateDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "project-state-" });
  const write = (path: string, content: string) =>
    ProjectMemory.writeFile(
      root,
      { path, content },
      { author: "user", threadId: "thread-native-account-command", source: "" },
    ).pipe(
      Effect.provideService(ServerConfig.ServerConfig, {
        stateDir,
      } as ServerConfig.ServerConfig["Service"]),
      Effect.provide(Path.layer),
    );
  const turn = Effect.fnUntraced(function* (
    turnNumber: number,
    compacted: boolean | "failed" | "interrupted" = false,
    mode: "prompt" | "refused" | "slash" | "resume" | "member" | "provider" | "special" = "prompt",
    withRules: boolean | "claudeAgent" | "codex" | "antigravity" = false,
  ) {
    const h = makeLocalCommandHarness({
      text: mode === "slash" ? "/preview 继续" : "继续",
      ...(withRules
        ? {
            withRules: true,
            claude: withRules === "claudeAgent",
            ...(withRules === "codex" ? {} : { nativeGoals: false }),
            ...(withRules === "antigravity" ? { goalDriver: withRules } : {}),
          }
        : { claude: true }),
      manualContinuation: mode === "resume",
      turnNumber,
      fileSystem,
      workspaceRoot: withRules ? root + "/absent" : root,
      stateDir,
      sideChat: { contextRun: "delivered" },
    });
    if (mode === "special") {
      const p = h.projection();
      h.setProjection({ ...p, thread: { ...p.thread, projectId: specialProject } });
      yield* SuperRuntime.install({
        stateDir,
        projections: {},
        prepare: () =>
          Effect.succeed({
            note: SUPER_AGENT_ROLE + "\n" + SUPER_AGENT_REMINDER,
            accepted: Effect.void,
            dropped: Effect.void,
          }),
      } as unknown as Parameters<typeof SuperRuntime.install>[0]);
    }
    if (mode === "member") {
      const p = h.projection();
      h.setProjection({
        ...p,
        thread: {
          ...p.thread,
          lineage: {
            ...p.thread.lineage,
            parentThreadId: ThreadId.make("parent"),
            relationshipToParent: "subagent",
          },
        },
      });
    }
    if (mode === "provider") {
      const projection = h.projection();
      h.setProjection({
        ...projection,
        messages: projection.messages.map((m) =>
          m.id === projection.runs.at(-1)?.userMessageId
            ? { ...m, createdBy: "agent", creationSource: "provider" }
            : m,
        ),
      });
    }
    if (compacted) {
      const read = h.getThreadRecords.getMockImplementation()!;
      h.getThreadRecords.mockImplementation((id, fields, filter) => {
        if (!filter?.turnItemTypes?.includes("compaction")) return read(id, fields, filter);
        const p = h.projection();
        const provider = p.providerThreads.at(-1)!;
        return Effect.succeed({
          ...p,
          turnItems: [
            {
              type: "compaction",
              id: TurnItemId.make(compacted === true ? "compacted" : compacted),
              status: compacted === true ? "completed" : compacted,
              title: "Context compacted",
              threadId: p.thread.id,
              runId: null,
              nodeId: null,
              providerThreadId: provider.id,
              driver: provider.driver,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              startedAt: provider.createdAt,
              updatedAt: provider.updatedAt,
              completedAt: provider.updatedAt,
            },
          ],
        });
      });
    }
    if (mode === "slash") h.tryHandlePromptCommand.mockReturnValue(Effect.succeed(false));
    if (mode === "refused") h.startTurn.mockReturnValue(Effect.die("refused"));
    yield* h.start;
    return {
      text: h.startTurn.mock.calls[0]![0].message.text,
      compact: h.startTurn.mock.calls[0]![0].prepareCompactionContext!,
      harness: h,
      drop: h.startRootRun.mock.calls[0]![0].loadDroppedInlineHandoffs!,
    };
  });
  return { write, turn, root, fileSystem, stateDir };
});

const leadTurns = Effect.gen(function* () {
  const { turn, fileSystem, stateDir } = yield* projectTurns;
  yield* fileSystem.makeDirectory(stateDir + "/vibeboss");
  const save = (leadRules = "Leader only", providerInstanceId = "codex-personal") =>
    fileSystem.writeFileString(
      stateDir + "/vibeboss/config.json",
      JSON.stringify({
        version: 2,
        leadRules,
        sharedRules: "Personal fact",
        commonRules: "Show the total",
        perAgent: { opencode: "OpenCode only" },
        lead: { providerInstanceId, note: "" },
        members: [],
      }),
    );
  yield* save();
  return { turn, save };
});

effectIt.effect.each(["codex", "claudeAgent", "antigravity", true] as const)(
  "sends only the dedicated pack on %s and leaves other threads unchanged",
  (driver) =>
    Effect.gen(function* () {
      const { turn } = yield* leadTurns;
      const { text, harness } = yield* turn(1, false, "special", driver);
      expect(text.split(SUPER_AGENT_ROLE)).toHaveLength(2);
      expect(text).toContain(SUPER_AGENT_REMINDER);
      expect(text).not.toContain("Leader only");
      expect(text).not.toContain("<project_memory>");
      expect(harness.startTurn.mock.calls[0]![0].leadRules).toBeUndefined();
      expect((yield* turn(2, false, "member", driver)).text).not.toContain(SUPER_AGENT_REMINDER);
      expect((yield* turn(3, false, "prompt", driver)).text).not.toContain(SUPER_AGENT_ROLE);
    }).pipe(
      Effect.provideService(LeadRulesBySession, true),
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
    ),
);

effectIt.effect.each(["member", "super", "other"] as const)(
  "keeps personal and common rules but withholds lead rules from %s sessions",
  (role) =>
    Effect.gen(function* () {
      const { turn, save } = yield* leadTurns;
      if (role === "other") yield* save("Leader only", "other-instance");
      const { text } = yield* turn(1, false, role === "member" ? "member" : "prompt", true).pipe(
        Effect.provideService(IsSuperAgent, ({ projectId }) =>
          Effect.succeed(role === "super" && projectId === "project-native-account-command"),
        ),
      );
      expect(text).toContain("Personal fact\n\nShow the total\n\nOpenCode only");
      expect(text).toContain("被派活时");
      expect(text).not.toContain("Leader only");
      expect(text).not.toContain("personal_memory_update");
    }).pipe(
      Effect.provideService(LeadRulesBySession, true),
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
    ),
);

effectIt.effect(
  "retries changed lead instructions until sent and only resends changed sections",
  () =>
    Effect.gen(function* () {
      const { turn, save } = yield* leadTurns;
      const first = yield* turn(1, false, "prompt", true);
      expect(first.text.match(/Leader only/g)).toHaveLength(1);
      expect(first.text.match(/personal_memory_update/g)).toHaveLength(1);
      expect((yield* turn(2, false, "prompt", true)).text).not.toContain("<global_rules>");
      yield* save("Revised lead");
      expect((yield* turn(3, false, "refused", true)).text).toContain("Revised lead");
      const retry = yield* turn(4, false, "prompt", true);
      expect(retry.text).toContain("Revised lead");
      expect(retry.text).not.toContain("Personal fact");
      expect((yield* turn(5, false, "prompt", true)).text).not.toContain("<global_rules>");
      const compacted = yield* turn(6, true, "prompt", true);
      expect(compacted.text).toContain("Revised lead");
      expect(compacted.text).toContain("Show the total");
      yield* compacted.drop();
      expect((yield* turn(7, true, "prompt", true)).text).toContain("Revised lead");
    }).pipe(
      Effect.provideService(LeadRulesBySession, true),
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
    ),
);

effectIt.effect("sends only lead rules by message to Antigravity, including after compaction", () =>
  Effect.gen(function* () {
    const { turn } = yield* leadTurns;
    const first = yield* turn(1, false, "prompt", "antigravity");
    expect(first.text).toContain("Leader only");
    expect(first.text).not.toContain("Personal fact");
    expect((yield* turn(2, false, "prompt", "antigravity")).text).not.toContain("Leader only");
    expect((yield* turn(3, true, "prompt", "antigravity")).text).toContain("Leader only");
  }).pipe(
    Effect.provideService(LeadRulesBySession, true),
    Effect.scoped,
    Effect.provide(NodeFileSystem.layer),
  ),
);

effectIt.effect.each(["claudeAgent", "codex"] as const)(
  "supplies lead rules to the %s adapter on each turn without repeating them in the message",
  (driver) =>
    Effect.gen(function* () {
      const { turn, save } = yield* leadTurns;
      const send = Effect.fnUntraced(function* (
        n: number,
        mode: "prompt" | "member" | "provider" = "prompt",
      ) {
        const { text, harness } = yield* turn(n, n > 2, mode, driver);
        expect(text).not.toContain("Leader only");
        expect(text).not.toContain("<global_rules>");
        return harness.startTurn.mock.calls[0]![0].leadRules;
      });
      expect(yield* send(1).pipe(Effect.provideService(LeadRulesBySession, false))).toBeUndefined();
      expect(yield* send(2)).toContain("Leader only");
      expect(yield* send(3)).toContain("Leader only");
      yield* save("Revised lead");
      if (driver === "claudeAgent") expect(yield* send(4, "provider")).toBeUndefined();
      expect(yield* send(5)).toContain("Revised lead");
      expect(yield* send(6, "member")).toBeUndefined();
      expect(
        yield* send(7).pipe(
          Effect.provideService(IsSuperAgent, ({ threadId }) =>
            Effect.succeed(threadId === "thread-native-account-command"),
          ),
        ),
      ).toBeUndefined();
    }).pipe(
      Effect.provideService(LeadRulesBySession, true),
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
    ),
);

effectIt.effect(
  "delivers global rules once per session and after compaction even without project memory",
  () =>
    Effect.gen(function* () {
      const { turn, fileSystem, stateDir } = yield* projectTurns;
      yield* fileSystem.makeDirectory(stateDir + "/vibeboss");
      yield* fileSystem.writeFileString(
        stateDir + "/vibeboss/config.json",
        JSON.stringify({
          version: 2,
          leadRules: "Leader only",
          sharedRules: "Personal fact",
          commonRules: "Show the total",
          perAgent: { opencode: "OpenCode only" },
          lead: { providerInstanceId: "codex-personal", note: "" },
          members: [],
        }),
      );
      const first = yield* turn(1, false, "prompt", true);
      expect(first.text).toContain("Personal fact\n\nShow the total\n\nOpenCode only");
      expect(first.text).toContain("Leader only");
      expect(first.text).not.toContain("由 VibeBoss 生成");
      expect(first.text).not.toContain("<project_memory>");
      expect((yield* turn(2, false, "prompt", true)).text).not.toContain("<global_rules>");
      expect((yield* turn(3, true, "slash", true)).text).not.toContain("<global_rules>");
      const after = yield* turn(4, true, "prompt", true);
      expect(after.text).toContain("Show the total");
      yield* after.drop();
      expect((yield* turn(5, true, "prompt", true)).text).toContain("Show the total");
      expect((yield* turn(6, true, "prompt", true)).text).not.toContain("Show the total");
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

effectIt.effect("resends the current overview after compaction until the prompt sticks", () =>
  Effect.gen(function* () {
    const { write, turn } = yield* projectTurns;
    yield* write("current.md", "初始内容");
    expect((yield* turn(1)).text).toContain("初始内容");
    expect((yield* turn(2)).text).not.toContain("初始内容");
    yield* write("current.md", "最新内容");
    expect((yield* turn(3, true, "slash")).text).not.toContain("<project_memory>");
    expect((yield* turn(4, true, "resume")).text).not.toContain("<project_memory>");
    expect((yield* turn(5, true, "refused")).text).toContain("最新内容");
    const retry = yield* turn(6, true);
    expect(retry.text).toContain("最新内容");
    yield* retry.drop();
    expect((yield* turn(7, true)).text).toContain("最新内容");
    expect((yield* turn(8, true)).text).not.toContain("最新内容");
    expect((yield* turn(9, "failed")).text).toContain("最新内容");
    expect((yield* turn(10, "failed")).text).not.toContain("最新内容");
    expect((yield* turn(11, "interrupted")).text).toContain("最新内容");
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

effectIt.effect(
  "confirms only the active Claude compaction and reads the overview again at each hook",
  () =>
    Effect.gen(function* () {
      const { write, turn } = yield* projectTurns;
      yield* write("current.md", "首次说明");
      const { compact, harness } = yield* turn(1);
      expect(yield* compact("another-native")).toBeNull();
      yield* write("current.md", "第一次更新");
      const first = (yield* compact("side-chat-native"))!;
      expect(first.text).toContain("第一次更新");
      yield* first.accepted("first", () => true);
      yield* write("current.md", "第二次更新");
      const second = (yield* compact("side-chat-native"))!;
      expect(second.text).toContain("第二次更新");
      yield* second.accepted("compacted", () => true);
      const before = harness.projection();
      harness.setProjection({
        ...before,
        providerThreads: before.providerThreads.map((p) => ({
          ...p,
          providerSessionId: ProviderSessionId.make("replacement"),
        })),
      });
      expect(yield* compact("side-chat-native")).toBeNull();
      yield* second.accepted("wrong-session", () => true);
      harness.setProjection({
        ...before,
        runs: before.runs.map((r) => ({ ...r, activeAttemptId: RunAttemptId.make("replacement") })),
      });
      expect(yield* compact("side-chat-native")).toBeNull();
      yield* second.accepted("replaced", () => true);
      harness.setProjection(before);
      harness.interruptRun();
      yield* second.accepted("stopped", () => true);
      expect(yield* compact("side-chat-native")).toBeNull();
      expect((yield* turn(2, true)).text).not.toContain("第二次更新");
      const member = yield* turn(3, false, "member");
      const readOnly = (yield* member.compact("side-chat-native"))!;
      expect(readOnly.text).toContain("成员只读");
      expect(readOnly.text).not.toContain("project_memory_write");
      yield* readOnly.accepted("compacted", () => true);
      expect((yield* turn(4, true, "member")).text).not.toContain("第二次更新");
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

effectIt.effect(
  "leaves an oversized Claude hook for the next prompt and never initializes a missing folder",
  () =>
    Effect.gen(function* () {
      const { write, turn, root, fileSystem } = yield* projectTurns;
      const { compact } = yield* turn(1, false, "slash");
      const folder = root + "/" + ProjectMemory.MEMORY_FOLDER;
      expect(yield* compact("side-chat-native")).toBeNull();
      expect(yield* fileSystem.exists(folder)).toBe(false);
      yield* write("current.md", "核对现状");
      const active = yield* turn(2);
      for (let i = 0; i < 35; ++i) {
        yield* fileSystem.writeFileString(
          folder + "/spec/" + i + "a".repeat(145) + ".md",
          "# 示例\n介绍：" + "字".repeat(50),
        );
      }
      const initial = (yield* active.compact("side-chat-native"))!;
      const fill = "a".repeat(10_000 - initial.text.length);
      yield* write("current.md", "核对现状" + fill);
      expect((yield* active.compact("side-chat-native"))?.text.length).toBe(10_000);
      yield* write("current.md", "核对现状" + fill + "字");
      expect(yield* active.compact("side-chat-native")).toBeNull();
      expect((yield* turn(3, true)).text).toContain("核对现状");
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

effectIt.effect(
  "a Claude provider wake without a prompt does not consume the post-compaction overview",
  () =>
    Effect.gen(function* () {
      const { write, turn } = yield* projectTurns;
      yield* write("current.md", "首次说明");
      yield* turn(1);
      yield* write("current.md", "压缩后待送的现状");
      const wake = yield* turn(2, true, "provider");
      expect((yield* turn(3, true)).text).toContain("压缩后待送的现状");
      expect(wake.text).not.toContain("<project_memory>");
      expect((yield* turn(4, true)).text).not.toContain("压缩后待送的现状");
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);
