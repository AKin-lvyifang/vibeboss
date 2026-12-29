import type { VibeBossMember } from "@t3tools/contracts/vibeboss";
import type { MemoryProposalOperation } from "@t3tools/contracts/vibebossMemoryProposal";
import * as Effect from "effect/Effect";
import * as Providers from "../provider/ProviderRegistry.ts";
import { roster } from "./HistoryChanges.ts";
import * as Memory from "./PersonalMemory.ts";
import * as History from "./PersonalMemoryHistory.ts";
import * as Versions from "./RulesVersions.ts";
import * as Rules from "./VibeBoss.ts";
import { appendMarkdown } from "./VibeBossProposalFile.ts";
import { ProposalWriteIncomplete } from "./VibeBossProposalRecoveryError.ts";
import type { Delta, Origin } from "./VibeBossProposalTargets.ts";

export type ConfigOperation =
  | Extract<MemoryProposalOperation, { kind: "lead_rules" | "personal" }>
  | { kind: "personal_edit"; edit: Memory.UpdateInput; mode: "auto" | "manual" }
  | {
      kind: "rule_draft";
      leadRules: string;
      members: readonly VibeBossMember[];
      revision: string;
      restoreId?: string;
    };
const personal = (op: ConfigOperation) => op.kind === "personal" || op.kind === "personal_edit";
export const plan = Effect.fn("MemoryProposal.configPlan")(function* (
  op: ConfigOperation,
  guard?: string,
) {
  const cfg = yield* Rules.readConfig(),
    epochs = yield* Rules.readDraftRevisions;
  const epoch = personal(op) ? epochs.memory : epochs.rules;
  if (
    (guard !== undefined && epoch !== guard) ||
    (op.kind === "rule_draft" && guard === undefined && op.revision !== epoch) ||
    (op.kind === "personal_edit" && (cfg.personalMemoryWriteMode ?? "auto") !== op.mode)
  )
    return yield* Versions.error("正文或写入模式已更新，请重新提议。");
  const before = personal(op) ? (cfg.sharedRules ?? "") : cfg.leadRules;
  const after = yield* Effect.try({
    try: () => {
      switch (op.kind) {
        case "rule_draft":
          return op.leadRules;
        case "personal_edit":
          return Memory.applyUpdate(before, op.edit);
        case "personal":
          return Memory.applyUpdate(before, { section: op.section, add: [op.text] });
        case "lead_rules":
          if (op.mode === "append") return appendMarkdown(before, op.text, op.section);
          const index = before.indexOf(op.before);
          if (index < 0 || before.indexOf(op.before, index + 1) >= 0)
            throw new Error("规则原句不存在或不唯一。");
          return before.slice(0, index) + op.after + before.slice(index + op.before.length);
      }
    },
    catch: (e) => Versions.error(e instanceof Error ? e.message : "记忆变更无效。"),
  });
  if (after.length > (personal(op) ? Memory.HARD_LIMIT : 60000))
    return yield* Versions.error("内容超过长度限制。");
  const team = op.kind === "rule_draft" ? { before: cfg.members, after: op.members } : undefined;
  if (before === after && (!team || roster(team.before) === roster(team.after)))
    return yield* Versions.error("没有需要保存的变更。");
  return { before, after, epoch, ...(team ? { team } : {}) };
});
export const apply = Effect.fn("MemoryProposal.configApply")(function* (
  origin: Origin,
  op: ConfigOperation,
  d: Delta,
  reverse: boolean,
  resume: boolean,
) {
  if (!d.token || !d.epoch) return yield* Versions.error("找不到配置写入凭据。");
  const cfg = yield* Rules.readConfig(),
    revs = yield* Rules.readDraftRevisions;
  const isPersonal = personal(op),
    current = isPersonal ? (cfg.sharedRules ?? "") : cfg.leadRules,
    epoch = isPersonal ? revs.memory : revs.rules;
  const before = reverse ? d.after : d.before,
    after = reverse ? d.before : d.after;
  const expected = reverse ? d.token : d.epoch,
    next = reverse ? d.reverseToken : d.token;
  if (!next) return yield* Versions.error("缺少操作版本。");
  const members = d.team ? (reverse ? d.team.before : d.team.after) : cfg.members;
  if (!(resume && epoch === next && current === after)) {
    if (current !== before || epoch !== expected)
      return yield* Versions.error("这份记忆、成员或写入模式有后续更改。");
    yield* Rules.persistConfig(
      isPersonal ? { ...cfg, sharedRules: after } : { ...cfg, leadRules: after, members },
      {
        revision: next,
        ...(isPersonal
          ? {
              memoryChange: {
                author: "agent",
                threadId: origin.threadId,
                source: origin.title,
                ...(reverse ? { action: "restore" as const } : {}),
              },
            }
          : {
              ruleSource: {
                kind:
                  reverse || (op.kind === "rule_draft" && op.restoreId)
                    ? "restore"
                    : "confirmedDraft",
                threadId: origin.threadId,
                ...(!reverse && op.kind === "rule_draft" && op.restoreId
                  ? { restoredFromVersionId: op.restoreId }
                  : {}),
              },
            }),
      },
    ).pipe(
      Effect.catch((cause) =>
        Effect.gen(function* () {
          const epochs = yield* Rules.readDraftRevisions;
          if ((isPersonal ? epochs.memory : epochs.rules) === next)
            return yield* new ProposalWriteIncomplete({ cause });
          return yield* cause;
        }),
      ),
    );
  }
  return yield* Effect.gen(function* () {
    if (isPersonal) yield* History.finish((yield* Rules.resolvePaths).dir, next);
    const providers = yield* (yield* Providers.ProviderRegistry).getProviders;
    const synced = yield* Rules.syncRuleFiles(providers, true);
    return {
      ...(synced.externalFiles.length ? { externalFiles: synced.externalFiles } : {}),
      syncState: synced.pendingFiles.length ? ("pending" as const) : ("synced" as const),
      viewTarget: { id: isPersonal ? next : "rules" },
    };
  }).pipe(Effect.mapError((cause) => new ProposalWriteIncomplete({ cause })));
});
