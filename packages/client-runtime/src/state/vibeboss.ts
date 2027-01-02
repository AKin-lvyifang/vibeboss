import { createPluginAtoms } from "./vibebossPlugins.ts";
import { createCommunityAtoms } from "./vibebossCommunity.ts";
import { createMarketAtoms } from "./vibebossMarket.ts";
import { createSyncAtoms } from "./vibebossSync.ts";
import { createSuperAgentAtoms } from "./vibebossSuperAgent.ts";
import { createTaskCardAtoms } from "./vibebossTaskCards.ts";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { VIBE_BOSS_KNOWLEDGE_CACHE_MS } from "@t3tools/contracts/vibebossKnowledge";
import * as Option from "effect/Option";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { request } from "../rpc/client.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createVibeBossEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    plugins: createPluginAtoms(runtime),
    community: createCommunityAtoms(runtime),
    market: createMarketAtoms(runtime),
    sync: createSyncAtoms(runtime),
    superAgent: createSuperAgentAtoms(runtime),
    taskCards: createTaskCardAtoms(runtime),
    tasteCreate: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taste.create",
      tag: WS_METHODS.vibebossTasteCreate,
    }),
    tasteList: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:taste.list",
      tag: WS_METHODS.vibebossTasteList,
    }),
    tasteDetail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:taste.detail",
      tag: WS_METHODS.vibebossTasteDetail,
    }),
    tasteSetRelation: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taste.setRelation",
      tag: WS_METHODS.vibebossTasteSetRelation,
    }),
    tasteRestore: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taste.restore",
      tag: WS_METHODS.vibebossTasteRestore,
    }),
    tasteUpdate: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taste.update",
      tag: WS_METHODS.vibebossTasteUpdate,
    }),
    tasteRemove: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:taste.remove",
      tag: WS_METHODS.vibebossTasteRemove,
    }),
    tasteTurnInjections: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:taste.turnInjections",
      tag: WS_METHODS.vibebossTasteTurnInjections,
    }),
    judgeTest: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:judge.test",
      tag: WS_METHODS.vibebossJudgeTest,
    }),
    claudeEgressCheck: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:claudeEgress.check",
      tag: WS_METHODS.vibebossClaudeEgressCheck,
    }),
    rulesStartGuide: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:rules.startGuide",
      tag: WS_METHODS.vibebossRulesStartGuide,
    }),
    rulesHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:rules.history",
      tag: WS_METHODS.vibebossRulesHistory,
    }),
    memoryProposalList: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:memoryProposal.listForThread",
      tag: WS_METHODS.vibebossMemoryProposalListForThread,
    }),
    // A command, not a query: only commands carry the session's scopes, and the preview needs
    // orchestration:read and settings:write. It still only reads.
    memoryProposalPreview: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:memoryProposal.preview",
      tag: WS_METHODS.vibebossMemoryProposalPreview,
    }),
    memoryProposalResolve: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:memoryProposal.resolve",
      tag: WS_METHODS.vibebossMemoryProposalResolve,
    }),
    memoryProposalResolveAll: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:memoryProposal.resolveAll",
      tag: WS_METHODS.vibebossMemoryProposalResolveAll,
    }),
    memoryProposalUndo: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:memoryProposal.undo",
      tag: WS_METHODS.vibebossMemoryProposalUndo,
    }),
    memoryProposalRedo: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:memoryProposal.redo",
      tag: WS_METHODS.vibebossMemoryProposalRedo,
    }),
    confirmDraft: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:rules.confirmDraft",
      tag: WS_METHODS.vibebossRulesConfirmDraft,
    }),
    rulesRestore: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:rules.restore",
      tag: WS_METHODS.vibebossRulesRestore,
    }),
    rulesWorkflow: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "vibeboss:rules.workflow",
      tag: WS_METHODS.vibebossRulesWorkflow,
    }),
    rulesWorkflowRedraw: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:rules.workflow-redraw",
      tag: WS_METHODS.vibebossRulesWorkflowRedraw,
    }),
    state: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:state",
      tag: WS_METHODS.vibebossGetState,
    }),
    saveConfig: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:save-config",
      tag: WS_METHODS.vibebossSaveConfig,
    }),
    getOnboardingTeam: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:onboarding-team",
      tag: WS_METHODS.vibebossGetOnboardingTeam,
      staleTimeMs: 0,
    }),
    applyOnboardingTeam: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:apply-onboarding-team",
      tag: WS_METHODS.vibebossApplyOnboardingTeam,
    }),
    syncRules: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:sync-rules",
      tag: WS_METHODS.vibebossSyncRules,
    }),
    capabilities: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:capabilities",
      tag: WS_METHODS.vibebossListCapabilities,
    }),
    setCapability: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:set-capability",
      tag: WS_METHODS.vibebossSetCapability,
    }),
    builtins: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:builtins",
      tag: WS_METHODS.vibebossListBuiltins,
    }),
    installBuiltin: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:install-builtin",
      tag: WS_METHODS.vibebossInstallBuiltin,
    }),
    rulesOrganize: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:rules.organize",
      tag: WS_METHODS.vibebossRulesOrganize,
    }),
    rulesApplyOrganization: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:rules.applyOrganization",
      tag: WS_METHODS.vibebossRulesApplyOrganization,
    }),
    rulesUndoOrganization: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:rules.undoOrganization",
      tag: WS_METHODS.vibebossRulesUndoOrganization,
    }),
    rulesOverwriteFile: createEnvironmentRpcCommand(runtime, {
      label: "vibeboss:rules.overwriteFile",
      tag: WS_METHODS.vibebossRulesOverwriteFile,
    }),
    demoVersions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:demo-versions",
      tag: WS_METHODS.vibebossDemoVersions,
      staleTimeMs: 0,
    }),
    demoArrange: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:demo-arrange",
      tag: WS_METHODS.vibebossDemoArrange,
    }),
    demoAdopt: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:demo-adopt",
      tag: WS_METHODS.vibebossDemoAdopt,
    }),
    demoAnnotate: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:demo-annotate",
      tag: WS_METHODS.vibebossDemoAnnotate,
    }),
    bailianUsageGet: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:bailian-usage-get",
      tag: WS_METHODS.vibebossBailianUsageGet,
    }),
    planUsageGet: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:plan-usage-get",
      tag: WS_METHODS.vibebossPlanUsageGet,
    }),
    demoStatuses: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:vibeboss:demo-statuses",
      tag: WS_METHODS.vibebossDemoSubscribe,
      // Keep the socket through a right-panel handoff in the same frame.
      idleTtlMs: 50,
    }),
    knowledge: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:knowledge",
      tag: WS_METHODS.vibebossKnowledgeGetState,
      idleTtlMs: 50,
      execute: (input, _emit, previous) =>
        request(
          WS_METHODS.vibebossKnowledgeGetState,
          Option.isSome(previous) ? { ...input, fresh: true } : input,
        ),
    }),
    knowledgeDocuments: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:knowledge-documents",
      tag: WS_METHODS.vibebossKnowledgeListDocuments,
      staleTimeMs: VIBE_BOSS_KNOWLEDGE_CACHE_MS,
      idleTtlMs: 3 * VIBE_BOSS_KNOWLEDGE_CACHE_MS,
    }),
    saveKnowledgeConfig: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-save-config",
      tag: WS_METHODS.vibebossKnowledgeSaveConfig,
    }),
    organizeKnowledge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-organize",
      tag: WS_METHODS.vibebossKnowledgeOrganize,
    }),
    knowledgeOverview: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:knowledge-overview",
      tag: WS_METHODS.vibebossKnowledgeGetOverview,
      staleTimeMs: 0,
    }),
    organizeKnowledgeNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-organize-now",
      tag: WS_METHODS.vibebossKnowledgeOrganizeNow,
    }),
    knowledgeUpdates: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:knowledge-updates",
      tag: WS_METHODS.vibebossKnowledgeListUpdates,
      staleTimeMs: 0,
    }),
    // The same list read on demand, to walk every page (for example to collect all conversations).
    readKnowledgeUpdates: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-read-updates",
      tag: WS_METHODS.vibebossKnowledgeListUpdates,
    }),
    knowledgeChange: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:knowledge-change",
      tag: WS_METHODS.vibebossKnowledgeGetChange,
      staleTimeMs: 0,
    }),
    editKnowledgePoint: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-edit-point",
      tag: WS_METHODS.vibebossKnowledgeEditPoint,
    }),
    editKnowledgeTopic: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-edit-topic",
      tag: WS_METHODS.vibebossKnowledgeEditTopic,
    }),
    undoKnowledgeChange: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-undo-change",
      tag: WS_METHODS.vibebossKnowledgeUndoChange,
    }),
    undoKnowledge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-undo",
      tag: WS_METHODS.vibebossKnowledgeUndo,
    }),
    knowledgeSelection: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:knowledge-selection",
      tag: WS_METHODS.vibebossKnowledgeGetSelection,
    }),
    setKnowledgeSelection: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-set-selection",
      tag: WS_METHODS.vibebossKnowledgeSetSelection,
    }),
    prepareKnowledgeFeishuSync: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-prepare-feishu-sync",
      tag: WS_METHODS.vibebossKnowledgePrepareFeishuSync,
    }),
    knowledgeCloud: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:knowledge-cloud",
      tag: WS_METHODS.vibebossKnowledgeCloudGetState,
    }),
    saveKnowledgeCloud: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-cloud-save",
      tag: WS_METHODS.vibebossKnowledgeCloudSave,
    }),
    installKnowledgePlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-plugin-install",
      tag: WS_METHODS.vibebossKnowledgePluginInstall,
    }),
    removeKnowledgePlugin: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-plugin-remove",
      tag: WS_METHODS.vibebossKnowledgePluginRemove,
    }),
    knowledgeCloudCatalog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:knowledge-cloud-catalog",
      tag: WS_METHODS.vibebossKnowledgeCloudSearchCatalog,
    }),
    prepareKnowledgeCloudCatalog: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:knowledge-cloud-prepare-catalog",
      tag: WS_METHODS.vibebossKnowledgeCloudPrepareCatalog,
    }),
    memory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:memory",
      tag: WS_METHODS.vibebossMemoryGetState,
      // Agents write memory from other threads; each mount shows the files as they are now.
      staleTimeMs: 0,
    }),
    memoryLog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:memory-log",
      tag: WS_METHODS.vibebossMemoryGetLog,
      staleTimeMs: 0,
    }),
    readMemory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:memory-read",
      tag: WS_METHODS.vibebossMemoryRead,
      staleTimeMs: 0,
    }),
    createMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:memory-create",
      tag: WS_METHODS.vibebossMemoryCreate,
    }),
    writeMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:memory-write",
      tag: WS_METHODS.vibebossMemoryWrite,
    }),
    archiveMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:memory-archive",
      tag: WS_METHODS.vibebossMemoryArchive,
    }),
    deleteMemorySpec: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:memory-delete-spec",
      tag: WS_METHODS.vibebossMemoryDeleteSpec,
    }),
    undoMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:memory-undo",
      tag: WS_METHODS.vibebossMemoryUndo,
    }),
    tidyMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:memory-tidy",
      tag: WS_METHODS.vibebossMemoryTidy,
    }),
    personalMemory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:personal-memory",
      tag: WS_METHODS.vibebossPersonalMemoryGetState,
      staleTimeMs: 0,
    }),
    restorePersonalMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:personal-memory-restore",
      tag: WS_METHODS.vibebossPersonalMemoryRestore,
    }),
    resolvePersonalMemoryPreview: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:personal-memory-resolve-preview",
      tag: WS_METHODS.vibebossPersonalMemoryResolvePreview,
    }),
    runPersonalMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:personal-memory-run",
      tag: WS_METHODS.vibebossPersonalMemoryRun,
    }),
    todayStateSnapshot: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:today-state-snapshot",
      tag: WS_METHODS.vibebossTodayGetStateSnapshot,
      staleTimeMs: 0,
    }),
    todayAttention: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:today-getAttention",
      tag: WS_METHODS.vibebossTodayGetAttention,
      staleTimeMs: 0,
    }),
    claimTodayNotification: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-claimNotification",
      tag: WS_METHODS.vibebossTodayClaimNotification,
    }),
    undoTodayAutoDone: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-undoAutoDone",
      tag: WS_METHODS.vibebossTodayUndoAutoDone,
    }),
    restoreTodayShelved: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-restoreShelved",
      tag: WS_METHODS.vibebossTodayRestoreShelved,
    }),
    snoozeTodayTodo: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-snooze",
      tag: WS_METHODS.vibebossTodaySnooze,
    }),
    unsnoozeTodayTodo: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-unsnooze",
      tag: WS_METHODS.vibebossTodayUnsnooze,
    }),
    setTodayDone: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-setDone",
      tag: WS_METHODS.vibebossTodaySetDone,
    }),
    today: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:today",
      tag: WS_METHODS.vibebossTodayGetState,
      staleTimeMs: 0,
    }),
    todayModels: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:today-models",
      tag: WS_METHODS.vibebossTodayListModels,
      staleTimeMs: 0,
    }),
    setTodayModel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-set-model",
      tag: WS_METHODS.vibebossTodaySetModel,
    }),
    todayGroupReading: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:today-group-reading",
      tag: WS_METHODS.vibebossTodayGetGroupReading,
      staleTimeMs: 0,
    }),
    updateToday: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-update",
      tag: WS_METHODS.vibebossTodayUpdate,
    }),
    saveTodayGoals: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-save-goals",
      tag: WS_METHODS.vibebossTodaySaveGoals,
    }),
    extractToday: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-extract",
      tag: WS_METHODS.vibebossTodayExtract,
    }),
    setTodayExtractSchedule: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-extract-schedule",
      tag: WS_METHODS.vibebossTodayExtractSchedule,
    }),
    startTodayLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-login-start",
      tag: WS_METHODS.vibebossTodayLoginStart,
    }),
    todayMeetings: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:today-meetings",
      tag: WS_METHODS.vibebossTodayMeetings,
      staleTimeMs: 60_000,
    }),
    todayArchive: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:today-archive",
      tag: WS_METHODS.vibebossTodayArchive,
      staleTimeMs: 60_000,
    }),
    setTodayMeetingTier: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-meeting-tier",
      tag: WS_METHODS.vibebossTodaySetMeetingTier,
    }),
    openTodayPrivacy: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-open-privacy",
      tag: WS_METHODS.vibebossTodayOpenPrivacy,
    }),
    todayInsights: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:today-insights",
      tag: WS_METHODS.vibebossTodayInsights,
      staleTimeMs: 0,
    }),
    generateTodayInsight: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-insight-generate",
      tag: WS_METHODS.vibebossTodayInsightGenerate,
    }),
    setTodayInsightSchedule: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-insight-schedule",
      tag: WS_METHODS.vibebossTodayInsightSchedule,
    }),
    todayLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-login-state",
      tag: WS_METHODS.vibebossTodayLoginState,
    }),
    logoutToday: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:today-logout",
      tag: WS_METHODS.vibebossTodayLogout,
    }),
    todayLoginStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:vibeboss:today-login-status",
      tag: WS_METHODS.vibebossTodayLoginState,
      staleTimeMs: 0,
    }),
    resolveNativeTranscript: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:vibeboss:resolve-native-transcript",
      tag: WS_METHODS.vibebossResolveNativeTranscript,
    }),
  };
}
