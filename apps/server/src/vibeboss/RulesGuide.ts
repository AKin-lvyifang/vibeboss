// oxlint-disable effecttsgo/node-builtin-import -- stable SHA-256 identifiers and atomic file names.
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { VibeBossMember, type VibeBossConfig } from "@t3tools/contracts/vibeboss";
import type { GuideStart, RulesRestore } from "@t3tools/contracts/vibebossTaste";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
import { resolveRuntimeMode } from "../mcp/delegatedTaskModes.ts";
import * as Intake from "../orchestration-v2/ThreadMessageIntake.ts";
import * as Managed from "../project/ManagedProjectFolders.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import * as Drafts from "./RuleDrafts.ts";
import { guideFile } from "./RuleDrafts.ts";
import * as Versions from "./RulesVersions.ts";
import * as Rules from "./VibeBoss.ts";

import { GUIDE_FIRST, PREFIX } from "./TastePrompts.ts";
export { guideFile } from "./RuleDrafts.ts";
export const start = Effect.fn("RulesGuide.start")(function* (input: typeof GuideStart.Type) {
  const cfg = yield* Rules.readConfig();
  const providers = yield* (yield* Providers.ProviderRegistry).getProviders;
  const projectId =
    input.projectId ??
    (yield* (yield* Managed.ManagedProjectFolders).ensureScratchProject).projectId;
  const project = yield* (yield* Projects.ProjectService).getById(projectId);
  const settings = resolveProjectSettings(
    yield* (yield* Settings.ServerSettingsService).getSettings,
    projectId,
    project._tag === "Some" ? project.value : undefined,
  ).settings;
  const lead = providers.find(
    (p) =>
      p.instanceId === cfg.lead.providerInstanceId &&
      p.enabled &&
      resolveProjectProviderInstanceEnabled(settings, projectId, p.instanceId),
  );
  if (!lead) return yield* Versions.error("请在规则页选择已启用的主控智能体。");
  const preferred = resolveNewThreadModelSelection({
    providers,
    settings,
    projectId,
    now: (yield* DateTime.now).epochMilliseconds,
    defaultSelection: settings.defaultModelSelection,
    fallbackSelection: settings.fallbackModelSelection,
  }).selection;
  const chosen = preferred?.instanceId === lead.instanceId ? preferred : undefined;
  const model = chosen?.model || (lead.models.find((m) => m.isDefault) ?? lead.models[0])?.slug;
  if (!model) return yield* Versions.error("请为主控选择一个可用模型。");
  const modelSelection = chosen ?? { instanceId: lead.instanceId, model };
  const hash = NodeCrypto.createHash("sha256").update(input.requestId).digest("hex");
  const threadId = ThreadId.make(PREFIX + hash);
  const fs = yield* FileSystem.FileSystem,
    file = yield* guideFile(threadId);
  yield* Versions.serialized(
    Effect.gen(function* () {
      if (!(yield* fs.exists(file))) yield* Versions.atomic(file, "null");
    }),
  );
  const result = yield* Intake.launchThread({
    threadId,
    commandId: CommandId.make(PREFIX + hash),
    projectId,
    title: GUIDE_FIRST,
    modelSelection,
    runtimeMode: yield* resolveRuntimeMode(settings.defaultRuntimeMode, undefined, {
      modelSelection,
      supportedRuntimeModes: lead.supportedRuntimeModes,
    }),
    interactionMode: "default",
    workspaceStrategy: { type: "root" },
    initialMessage: {
      messageId: MessageId.make(PREFIX + hash),
      text: GUIDE_FIRST,
      attachments: [],
    },
    createdBy: "user",
    creationSource: "server",
  });
  return { threadId: result.threadId };
});
const members = Schema.Array(VibeBossMember).check(Schema.isMaxLength(100));
export const DraftFields = Schema.Struct({
  members: Schema.optionalKey(members),
  leadRules: Schema.String.check(Schema.isMaxLength(60000)),
});
export const read = Effect.fn("RulesGuide.read")(function* (id: string) {
  const cfg = yield* Rules.readConfig();
  const baseVersion = Versions.version(cfg);
  const session = yield* Drafts.read(id);
  const revision = (yield* Rules.readDraftRevisions).rules;
  if (session.baseVersion !== baseVersion || session.rulesRevision !== revision) {
    yield* Drafts.save(id, {
      baseVersion,
      rulesRevision: revision,
      ...(session.memory ? { memory: session.memory } : {}),
    });
  }
  return cfg;
}, Versions.serialized);
const stageDraft = Effect.fn("RulesGuide.stageDraft")(function* (
  cfg: VibeBossConfig,
  id: string,
  input: typeof DraftFields.Type,
  restoredFromVersionId?: string,
) {
  const session = yield* Drafts.read(id);
  const baseVersion = Versions.version(cfg);
  const revision = (yield* Rules.readDraftRevisions).rules;
  if (session.baseVersion !== baseVersion || session.rulesRevision !== revision)
    return yield* Versions.error("请在本会话重新读取规则后展示草稿。");
  const team = input.members ?? cfg.members;
  if (
    new Set(team.map((m) => m.id)).size !== team.length ||
    new Set(team.map((m) => m.name)).size !== team.length
  )
    return yield* Versions.error("成员的名字和 ID 必须唯一。");
  const proposed = {
    draftId: NodeCrypto.randomUUID(),
    baseVersion,
    leadRules: input.leadRules,
    members: team,
    changes: [
      Drafts.textChanges(cfg.leadRules, input.leadRules),
      Drafts.textChanges(Drafts.roster(cfg.members), Drafts.roster(team)),
    ]
      .filter(Boolean)
      .join("\n"),
  };
  yield* Drafts.stage(
    id,
    {
      baseVersion,
      rulesRevision: revision,
      draft: { ...proposed, revision, ...(restoredFromVersionId ? { restoredFromVersionId } : {}) },
    },
    { draftId: proposed.draftId, changes: proposed.changes },
  );
  return proposed;
});
export const propose = Effect.fn("RulesGuide.propose")(function* (
  id: string,
  input: typeof DraftFields.Type,
) {
  return yield* stageDraft(yield* Rules.readConfig(), id, input);
}, Versions.serialized);
// A chat restore can change the entire team. The user's direct Rules-page restore is separate.
export const proposeRestore = Effect.fn("RulesGuide.proposeRestore")(function* (
  id: string,
  input: typeof RulesRestore.Type,
) {
  const cfg = yield* Rules.readConfig(),
    root = (yield* Rules.resolvePaths).dir;
  const previous = yield* Versions.history(root, cfg);
  if (previous.versions[0]?.id !== input.versionId || previous.version !== input.expectedVersion)
    return yield* Versions.error("规则已更新，请重新读取历史版本。");
  return yield* stageDraft(
    cfg,
    id,
    yield* Versions.readSnapshot(root, input.versionId),
    input.versionId,
  );
}, Versions.serialized);
const syncReceipt = Effect.fn("RulesGuide.syncReceipt")(function* (
  providers: readonly ServerProvider[],
) {
  const { pendingFiles, externalFiles } = yield* Rules.syncRuleFiles(providers, true);
  return { pendingFiles, externalFiles };
});
const apply = Effect.fn("RulesGuide.apply")(function* (
  cfg: VibeBossConfig,
  input: Pick<VibeBossConfig, "leadRules" | "members">,
  providers: ReadonlyArray<ServerProvider>,
  source: Versions.RuleSource,
  draftId?: string,
) {
  const next = { ...cfg, ...Versions.fields(input) };
  yield* Rules.persistConfig(next, {
    ruleSource: source,
    ...(draftId ? { revision: draftId } : {}),
  });
  return { version: Versions.version(next), ...(yield* syncReceipt(providers)) };
});
export const confirm = Effect.fn("RulesGuide.confirm")(function* (
  id: string,
  draftId: string,
  providers: ReadonlyArray<ServerProvider>,
) {
  const saved = (yield* Drafts.read(id)).draft;
  if (!saved || saved.draftId !== draftId)
    return yield* Versions.error("请使用本会话最新展示的草稿。");
  const cfg = yield* Rules.readConfig();
  const revision = (yield* Rules.readDraftRevisions).rules;
  if (
    saved.revision !== revision &&
    !((saved.applying || saved.appliedVersion) && revision === draftId)
  )
    return yield* Versions.error("规则或写入模式已更新，请重新读取并展示草稿。");
  const current = Versions.version(cfg);
  const target = Versions.version(saved);
  // A retry can arrive after the atomic config save but before the receipt was recorded.
  if (
    current !== (saved.appliedVersion ?? saved.baseVersion) &&
    !(saved.applying && current === target)
  )
    return yield* Versions.error("规则已更新，请重新读取并展示草稿。");
  if (!saved.applying && !saved.appliedVersion)
    yield* Drafts.save(id, {
      baseVersion: saved.baseVersion,
      rulesRevision: revision,
      draft: { ...saved, applying: true },
    });
  const result =
    current === target
      ? {
          version: target,
          ...(yield* syncReceipt(providers)),
        }
      : yield* apply(
          cfg,
          saved,
          providers,
          {
            kind: saved.restoredFromVersionId ? "restore" : "confirmedDraft",
            ...(saved.restoredFromVersionId
              ? { restoredFromVersionId: saved.restoredFromVersionId }
              : {}),
            threadId: id,
          },
          draftId,
        );
  yield* Drafts.save(id, {
    baseVersion: result.version,
    rulesRevision: (yield* Rules.readDraftRevisions).rules,
    draft: { ...saved, applying: result.pendingFiles.length > 0, appliedVersion: result.version },
  });
  return result;
}, Versions.serialized);
export const append = Effect.fn("RulesGuide.append")(function* (
  threadId: string,
  input: { readonly text: string },
  providers: ReadonlyArray<ServerProvider>,
) {
  const cfg = yield* Rules.readConfig();
  const text = input.text?.trim();
  if (cfg.leadRulesWriteMode !== "auto" || !text || Object.keys(input).some((k) => k !== "text"))
    return yield* Versions.error(
      "只能自动追加文字。请先读取规则并用 vibeboss_rules_propose 展示修改草稿。",
    );
  // A repeated append after a lost response should only retry the file sync.
  const alreadyAppended = cfg.leadRules === text || cfg.leadRules.endsWith("\n" + text);
  const leadRules = alreadyAppended
    ? cfg.leadRules
    : cfg.leadRules + (cfg.leadRules && !cfg.leadRules.endsWith("\n") ? "\n" : "") + text;
  if (leadRules.length > 60000) return yield* Versions.error("规则过长，请展示整理后的草稿。");
  const next = { ...cfg, leadRules };
  if (!alreadyAppended)
    yield* Rules.persistConfig(next, {
      ruleSource: { kind: "append", threadId, append: { threadId, text } },
    });
  return { version: Versions.version(next), ...(yield* syncReceipt(providers)) };
}, Versions.serialized);
export const restore = Effect.fn("RulesGuide.restore")(function* (
  input: typeof RulesRestore.Type,
  providers: ReadonlyArray<ServerProvider>,
) {
  const cfg = yield* Rules.readConfig();
  const receipt = Versions.restoreRevision(input.expectedVersion, input.versionId);
  if ((yield* Rules.readDraftRevisions).rules === receipt) {
    // Restoring the oldest retained backup can evict it before a partial sync is retried.
    return { version: Versions.version(cfg), ...(yield* syncReceipt(providers)) };
  }
  const item = yield* Versions.readSnapshot((yield* Rules.resolvePaths).dir, input.versionId);
  if (
    Versions.version(cfg) !== input.expectedVersion &&
    Versions.version(cfg) !== Versions.version(item)
  )
    return yield* Versions.error("规则已更新，请刷新版本记录。");
  return yield* apply(
    cfg,
    item,
    providers,
    {
      kind: "restore",
      restoredFromVersionId: input.versionId,
    },
    receipt,
  );
}, Versions.serialized);
