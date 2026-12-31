// oxlint-disable effecttsgo/node-builtin-import -- stable trace identifiers.
import { isDelegatedAppThread } from "@t3tools/contracts/orchestrationV2";
import type { MemoryProposal, MemoryPropose } from "@t3tools/contracts/vibebossMemoryProposal";
import type { RulesRestore } from "@t3tools/contracts/vibebossTaste";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Runtime as CardRuntime } from "./taskCards/TaskCardRuntime.ts";
import * as NodeCrypto from "node:crypto";
import * as Config from "../config.ts";
import * as Invocation from "../mcp/McpInvocationContext.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";
import * as Memory from "./PersonalMemory.ts";
import * as Drafts from "./RuleDrafts.ts";
import * as Guide from "./RulesGuide.ts";
import * as Versions from "./RulesVersions.ts";
import * as Recall from "./TasteRecall.ts";
import * as Rules from "./VibeBoss.ts";
import * as Proposals from "./VibeBossMemoryProposals.ts";
import type * as Pitfall from "./VibeBossProposalPitfall.ts";
import type { Origin } from "./VibeBossProposalTargets.ts";

const caller = Effect.fn("MemoryProposal.caller")(function* (lead: boolean, personal = false) {
  const scope = yield* Invocation.McpInvocationContext;
  if (!scope.thread || scope.thread.subagent || scope.client)
    return yield* Versions.error("请把建议交回主控，在主会话提议。");
  const threads = yield* Threads.ThreadManagementService;
  const shell = yield* threads.getThreadShell(scope.thread.threadId);
  if (
    !shell ||
    shell.archivedAt !== null ||
    shell.deletedAt !== null ||
    isDelegatedAppThread(shell)
  )
    return yield* Versions.error("请把建议交回主控，在主会话提议。");
  const cards = personal
    ? Option.getOrUndefined(yield* Effect.serviceOption(CardRuntime))
    : undefined;
  const personalAgent =
    cards &&
    (yield* cards.caller(shell.id).pipe(Effect.mapError((e) => Versions.error(e.detail)))).role ===
      "super";
  if (
    lead &&
    !personalAgent &&
    (yield* Rules.readConfig()).lead.providerInstanceId !== scope.thread.providerInstanceId
  )
    return yield* Versions.error("主控规则和旧个人记忆工具只供已配置的主控实例使用。");
  const records = yield* threads.getThreadRecords(shell.id, ["runs"], { messageRoles: [] });
  const run = Threads.latestActiveRun(records);
  if (!run?.rootNodeId || run.providerInstanceId !== scope.thread.providerInstanceId)
    return yield* Versions.error("找不到发起建议的活动回合。");
  return {
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    runId: run.id,
    nodeId: run.rootNodeId,
  } satisfies Origin;
});
const pending = (card: MemoryProposal) => ({
  status: "pending" as const,
  proposalId: card.proposalId,
  items: card.items.map(({ itemId }) => ({ itemId })),
});
export const propose = Effect.fn("MemoryProposal.tool")(function* (
  input: typeof MemoryPropose.Type,
) {
  const origin = yield* caller(input.items.some((i) => i.kind === "lead_rules"));
  return pending(
    yield* Proposals.create(origin, input.items, {
      ...(input.clientRequestId ? { clientRequestId: input.clientRequestId } : {}),
      ...(input.source ? { note: input.source } : {}),
    }),
  );
});
export const rule = Effect.fn("MemoryProposal.ruleTool")(function* (
  input: typeof Guide.DraftFields.Type | typeof RulesRestore.Type,
) {
  const origin = yield* caller(true);
  const cfg = yield* Rules.readConfig(),
    session = yield* Drafts.read(origin.threadId),
    revs = yield* Rules.readDraftRevisions;
  if (session.rulesRevision !== revs.rules || session.baseVersion !== Versions.version(cfg))
    return yield* Versions.error("请在本会话重新读取规则后提议。");
  let fields: typeof Guide.DraftFields.Type;
  if ("versionId" in input) {
    const dir = (yield* Rules.resolvePaths).dir,
      history = yield* Versions.history(dir, cfg);
    if (history.version !== input.expectedVersion || history.versions[0]?.id !== input.versionId)
      return yield* Versions.error("规则已更新，请重新读取历史版本。");
    fields = yield* Versions.readSnapshot(dir, input.versionId);
  } else fields = input;
  const members = fields.members ?? cfg.members;
  if (
    new Set(members.map((m) => m.id)).size !== members.length ||
    new Set(members.map((m) => m.name)).size !== members.length
  )
    return yield* Versions.error("成员的名字和 ID 必须唯一。");
  return pending(
    yield* Proposals.create(origin, [
      {
        kind: "rule_draft",
        leadRules: fields.leadRules,
        members,
        revision: revs.rules,
        ...("versionId" in input ? { restoreId: input.versionId } : {}),
      },
    ]),
  );
});
export const personal = Effect.fn("MemoryProposal.personalTool")(function* (
  edit: Memory.UpdateInput,
) {
  const origin = yield* caller(true, true);
  const cfg = yield* Rules.readConfig(),
    before = cfg.sharedRules ?? "";
  const next = yield* Effect.try({
    try: () => Memory.applyUpdate(before, edit),
    catch: (e) => Versions.error(String(e)),
  });
  if (before.trim() === next.trim()) return { status: "saved" as const, characters: before.length };
  const mode = cfg.personalMemoryWriteMode ?? "auto";
  const op = { kind: "personal_edit" as const, edit, mode };
  if (mode === "manual") return pending(yield* Proposals.create(origin, [op]));
  const card = yield* Proposals.automaticPersonal(origin, op);
  return { status: "saved" as const, characters: next.length, proposalId: card.proposalId };
});
export const pitfall = Effect.fn("MemoryProposal.pitfallTool")(function* (change: Pitfall.Change) {
  const origin = yield* caller(false);
  if (!(yield* (yield* Settings.ServerSettingsService).getSettings).tasteMemoryEnabled)
    return yield* Versions.error("请先启用避坑记忆。");
  const id = yield* Proposals.automaticPitfall(origin, change, NodeCrypto.randomUUID());
  yield* Recall.refresh((yield* Config.ServerConfig).stateDir);
  return { id };
});
