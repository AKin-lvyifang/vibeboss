import { HistoryChanges, HistoryId } from "./vibebossHistory.ts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import type { ProviderOptionDescriptor, ProviderOptionSelection } from "./model.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const VibeBossDailyActivity = Schema.Struct({
  day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  used: Schema.Boolean,
  phone: Schema.Boolean,
});

export const beijingActivityDay = (millis: number) =>
  DateTime.formatIsoDateUtc(DateTime.makeUnsafe(millis + 8 * 3_600_000));

/** Agents whose skills, MCP servers and plugins the capabilities page compares. */
export const VibeBossAgentKind = Schema.Literals(["claude", "codex", "agy"]);
export type VibeBossAgentKind = typeof VibeBossAgentKind.Type;

// Only community installs use the extra directories. Sync and native capability switches use the original three.
export const MarketTargetKind = Schema.Literals([
  ...VibeBossAgentKind.literals,
  "hermes",
  "trae",
  "bob",
  "cortex-code",
  "harn",
  "kimchi",
  "minion-code",
  "sigit",
  "stakpak",
]);
export type MarketTargetKind = typeof MarketTargetKind.Type;

/** A named team member the lead can send work to; `@name` in the lead rules points at it. */
export const VibeBossMember = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  providerInstanceId: Schema.String,
  model: Schema.String,
  effort: Schema.String,
  /** A non-standard speed from `memberSpeedChoices`; unset means standard. */
  speed: Schema.optional(Schema.String),
  /** Responsibility shown in the lead's roster. */
  note: Schema.String,
});
export type VibeBossMember = typeof VibeBossMember.Type;

export interface VibeBossSpeedChoice {
  readonly id: string;
  readonly label: string;
  readonly selection: ProviderOptionSelection;
}

/** A model's faster speeds, the ones the chat's speed toggle offers besides standard. */
export function memberSpeedChoices(
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<VibeBossSpeedChoice> {
  const tier = descriptors?.find((item) => item.id === "serviceTier" && item.type === "select");
  if (tier?.type === "select") {
    return tier.options
      .filter((option) => option.id !== "default")
      .map((option) => ({
        id: option.id,
        label: option.label,
        selection: { id: tier.id, value: option.id },
      }));
  }
  const toggle = descriptors?.find((item) => item.id === "fastMode" && item.type === "boolean");
  return toggle === undefined
    ? []
    : [{ id: "fast", label: "Fast", selection: { id: toggle.id, value: true } }];
}

/**
 * What a member's speed sends on this model. Standard is sent too, since a child on the lead's
 * model otherwise inherits the lead's fast setting.
 */
export function memberSpeedSelection(
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
  speed: string | undefined,
): ProviderOptionSelection | undefined {
  const choice = memberSpeedChoice(descriptors, speed);
  if (choice !== undefined) return choice.selection;
  const tier = descriptors?.find((item) => item.id === "serviceTier" && item.type === "select");
  if (tier?.type === "select" && tier.options.some((option) => option.id === "default")) {
    return { id: tier.id, value: "default" };
  }
  return descriptors?.some((item) => item.id === "fastMode" && item.type === "boolean")
    ? { id: "fastMode", value: false }
    : undefined;
}

/** The member's saved speed on this model, matched by id or name so `fast` finds Codex's tier. */
export function memberSpeedChoice(
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
  speed: string | undefined,
): VibeBossSpeedChoice | undefined {
  const typed = speed?.trim().toLowerCase() ?? "";
  if (typed === "") return undefined;
  const choices = memberSpeedChoices(descriptors);
  return (
    choices.find((choice) => choice.id.toLowerCase() === typed) ??
    choices.find((choice) => choice.label.toLowerCase() === typed)
  );
}

/** The one agent the user talks to; its model and effort are picked in the chat. */
export const VibeBossLead = Schema.Struct({
  providerInstanceId: Schema.String,
  note: Schema.String,
});
export type VibeBossLead = typeof VibeBossLead.Type;

export const VibeBossReviewModel = Schema.Struct({
  providerInstanceId: Schema.String,
  model: Schema.String,
  effort: Schema.String,
});
export type VibeBossReviewModel = typeof VibeBossReviewModel.Type;

/** An API model from Settings > Text generators. */
export const VibeBossMemoryApi = Schema.Struct({
  generatorId: ProviderInstanceId,
  model: Schema.String,
});
export type VibeBossMemoryApi = typeof VibeBossMemoryApi.Type;

export const VibeBossWriteMode = Schema.Literals(["auto", "manual"]);
export const VibeBossConfig = Schema.Struct({
  version: Schema.Literal(2),
  /**
   * Personal memory: lasting facts about the person. Written first into every agent's
   * rule file, before common rules. Agents keep it current and the user can edit it.
   */
  sharedRules: Schema.optional(Schema.String),
  /** User-maintained instructions shared by all agents, independent of personal memory. */
  commonRules: Schema.optional(Schema.String),
  /** Written only into the lead's rule file. `@name` expands to that member's delegate call. */
  leadRules: Schema.String,
  /** Each agent's own global rules, keyed by the stable rule target id. */
  perAgent: Schema.Record(Schema.String, Schema.String),
  lead: VibeBossLead,
  members: Schema.Array(VibeBossMember),
  /** The model selected for organizing global declarations into common rules. */
  reviewModel: Schema.optional(VibeBossReviewModel),
  /**
   * The API model that builds and tidies personal memory. Only an API: an agent CLI also loads its
   * own rule files, which then read as the user's habits. Unset turns both off.
   */
  memoryApi: Schema.optional(VibeBossMemoryApi),
  personalMemoryWriteMode: Schema.optional(VibeBossWriteMode),
  leadRulesWriteMode: Schema.optional(VibeBossWriteMode),
  /** Tidy personal memory once a day when there are new conversations; unset means off. */
  memoryAutoTidy: Schema.optional(Schema.Boolean),
});
export type VibeBossConfig = typeof VibeBossConfig.Type;

/** Enabled agents grouped by declaration. A target need not have a known global file. */
export const RuleTarget = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  driver: Schema.String,
  providerInstanceIds: Schema.Array(Schema.String),
  delivery: Schema.Literals(["file", "firstMessage"]),
  isLead: Schema.Boolean,
});
export type RuleTarget = typeof RuleTarget.Type;

/** One global rule file, shown for every enabled agent whose rule file VibeBoss knows. */
export const VibeBossRuleFile = Schema.Struct({
  fileId: Schema.NonEmptyString,
  fileVersion: Schema.NonEmptyString,
  status: Schema.Literals(["synced", "outdated", "external", "error"]),
  targetId: Schema.String,
  label: Schema.String,
  driver: Schema.String,
  providerInstanceIds: Schema.Array(Schema.String),
  /** Where the agent itself reads its global rules. */
  agentPath: Schema.String,
  /** Where VibeBoss writes; differs from `agentPath` only in a development build. */
  path: Schema.String,
  isLead: Schema.Boolean,
  exists: Schema.Boolean,
  current: Schema.String,
  generated: Schema.String,
  inSync: Schema.Boolean,
});
export type VibeBossRuleFile = typeof VibeBossRuleFile.Type;

export const VibeBossState = Schema.Struct({
  config: VibeBossConfig,
  configVersion: Schema.String,
  targets: Schema.Array(RuleTarget),
  files: Schema.Array(VibeBossRuleFile),
  /** Target of the lead, including agents that receive rules in their first message. */
  leadTargetId: Schema.NullOr(Schema.String),
  /** Dev servers write rule files to a preview folder instead of the real agent homes. */
  previewOnly: Schema.Boolean,
  configPath: Schema.String,
});
export type VibeBossState = typeof VibeBossState.Type;

export const VibeBossOnboardingRole = Schema.Literals(["代码", "设计", "调研", "文本", "前端"]);
export type VibeBossOnboardingRole = typeof VibeBossOnboardingRole.Type;

export const VibeBossOnboardingInput = Schema.Struct({
  installedInstanceIds: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
});
export type VibeBossOnboardingInput = typeof VibeBossOnboardingInput.Type;

const OnboardingMember = Schema.Struct({
  instanceId: ProviderInstanceId,
  role: VibeBossOnboardingRole,
});
export const VibeBossOnboardingTeam = Schema.Struct({
  status: Schema.Literals(["ready", "needsLead", "unchanged"]),
  configVersion: Schema.String,
  leadInstanceId: Schema.NullOr(Schema.String),
  providers: Schema.Array(
    Schema.Struct({
      ...OnboardingMember.fields,
      canLead: Schema.Boolean,
      model: Schema.String,
    }),
  ),
});
export type VibeBossOnboardingTeam = typeof VibeBossOnboardingTeam.Type;

const onboardingVersion = { expectedVersion: Schema.NonEmptyString };
export const VibeBossApplyOnboardingTeamInput = Schema.Union([
  Schema.Struct({
    ...onboardingVersion,
    ...VibeBossOnboardingInput.fields,
    mode: Schema.Literal("skip"),
  }),
  Schema.Struct({
    ...onboardingVersion,
    ...VibeBossOnboardingInput.fields,
    mode: Schema.Literal("confirm"),
    leadInstanceId: ProviderInstanceId,
    members: Schema.Array(OnboardingMember),
  }),
  Schema.Struct({ ...onboardingVersion, mode: Schema.Literal("retry") }),
]);
export type VibeBossApplyOnboardingTeamInput = typeof VibeBossApplyOnboardingTeamInput.Type;
export const VibeBossApplyOnboardingTeamResult = Schema.Struct({
  status: Schema.Literals([
    "success",
    "conflict",
    "syncFailed",
    "partial",
    "needsLead",
    "unchanged",
  ]),
  configVersion: Schema.String,
  leadInstanceId: Schema.NullOr(Schema.String),
  pendingFiles: Schema.Array(Schema.String),
  externalFiles: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type VibeBossApplyOnboardingTeamResult = typeof VibeBossApplyOnboardingTeamResult.Type;

export const VibeBossSaveConfigInput = Schema.Struct({
  expectedVersion: Schema.NonEmptyString,
  patch: Schema.Struct({
    leadRules: Schema.optionalKey(Schema.String),
    /** Only supplied target IDs change. A null value removes the declaration. */
    perAgent: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
    lead: Schema.optionalKey(VibeBossLead),
    members: Schema.optionalKey(VibeBossConfig.fields.members),
    sharedRules: Schema.optionalKey(Schema.NullOr(Schema.String)),
    commonRules: Schema.optionalKey(Schema.NullOr(Schema.String)),
    reviewModel: Schema.optionalKey(Schema.NullOr(VibeBossReviewModel)),
    memoryApi: Schema.optionalKey(Schema.NullOr(VibeBossMemoryApi)),
    personalMemoryWriteMode: Schema.optionalKey(Schema.NullOr(VibeBossWriteMode)),
    leadRulesWriteMode: Schema.optionalKey(Schema.NullOr(VibeBossWriteMode)),
    memoryAutoTidy: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  }),
});
export type VibeBossSaveConfigInput = typeof VibeBossSaveConfigInput.Type;

export const RulesWriteResult = Schema.Struct({
  state: VibeBossState,
  backups: Schema.Array(Schema.String),
  /** Only I/O failures should be retried. */
  pendingFiles: Schema.Array(Schema.String),
  externalFiles: Schema.Array(Schema.String),
});
export type RulesWriteResult = typeof RulesWriteResult.Type;

const lineNumber = Schema.Int.check(Schema.isGreaterThan(0));
export const RuleRef = Schema.Struct({
  id: Schema.NonEmptyString,
  line: lineNumber,
  text: Schema.String,
});
export type RuleRef = typeof RuleRef.Type;

export const OrganizeInput = Schema.Struct({ expectedVersion: Schema.NonEmptyString });
export type OrganizeInput = typeof OrganizeInput.Type;

export const OrganizeResult = Schema.Struct({
  previewId: Schema.NonEmptyString,
  baseVersion: Schema.NonEmptyString,
  common: Schema.String,
  changes: Schema.Array(
    Schema.Struct({
      targetId: Schema.NonEmptyString,
      remove: Schema.Array(lineNumber),
      remaining: Schema.String,
    }),
  ),
  merged: Schema.Array(Schema.Struct({ text: Schema.String, from: Schema.Array(RuleRef) })),
  conflicts: Schema.Array(Schema.Struct({ from: Schema.Array(RuleRef), reason: Schema.String })),
});
export type OrganizeResult = typeof OrganizeResult.Type;

/** The server keeps the proposed deletions. Only the common text is editable. */
export const ApplyOrganizationInput = Schema.Struct({
  previewId: Schema.NonEmptyString,
  expectedVersion: Schema.NonEmptyString,
  common: Schema.String,
});
export type ApplyOrganizationInput = typeof ApplyOrganizationInput.Type;
export const ApplyOrganizationResult = Schema.Struct({
  ...RulesWriteResult.fields,
  undoId: Schema.NonEmptyString,
});
export type ApplyOrganizationResult = typeof ApplyOrganizationResult.Type;

export const UndoOrganizationInput = Schema.Struct({
  undoId: Schema.NonEmptyString,
  expectedVersion: Schema.NonEmptyString,
});
export type UndoOrganizationInput = typeof UndoOrganizationInput.Type;

export const OverwriteFileInput = Schema.Struct({
  fileId: Schema.NonEmptyString,
  expectedVersion: Schema.NonEmptyString,
  expectedFileVersion: Schema.NonEmptyString,
});
export type OverwriteFileInput = typeof OverwriteFileInput.Type;

/** One agent's copy of a skill, MCP server or plugin. */
const capabilityInstallFields = {
  enabled: Schema.Boolean,
  /** Estimated context tokens while active; null when unknown. */
  tokens: Schema.NullOr(Schema.Number),
  editable: Schema.Boolean,
};
const capabilityId = Schema.NonEmptyString.check(Schema.isMaxLength(512));
const nativeCapabilityTarget = {
  kind: VibeBossAgentKind,
  instanceId: Schema.optionalKey(Schema.Never),
  id: Schema.optionalKey(Schema.Never),
};
const instanceCapabilityTarget = {
  kind: Schema.optionalKey(Schema.Never),
  instanceId: ProviderInstanceId,
  id: capabilityId,
};
export const VibeBossNativeCapabilityInstall = Schema.Struct({
  ...nativeCapabilityTarget,
  ...capabilityInstallFields,
});
export type VibeBossNativeCapabilityInstall = typeof VibeBossNativeCapabilityInstall.Type;
export const VibeBossCapabilityInstall = Schema.Union([
  VibeBossNativeCapabilityInstall,
  Schema.Struct({
    ...instanceCapabilityTarget,
    ...capabilityInstallFields,
    /** Can differ from the item's own switch when its parent is off. */
    effectiveEnabled: Schema.Boolean,
  }),
]);
export type VibeBossCapabilityInstall = typeof VibeBossCapabilityInstall.Type;

/** A skill, MCP server or plugin and the agents that have it installed. */
export const VibeBossCapability = Schema.Struct({
  builtin: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  kinds: Schema.Array(VibeBossAgentKind),
  /** Installed under the same name for several agents with different contents. */
  differs: Schema.Boolean,
  installs: Schema.Array(VibeBossCapabilityInstall),
});
export type VibeBossCapability = typeof VibeBossCapability.Type;

export const VibeBossDelistedSkill = Schema.Struct({
  id: Schema.String,
  kind: VibeBossAgentKind,
  folders: Schema.Array(Schema.String),
});
export type VibeBossDelistedSkill = typeof VibeBossDelistedSkill.Type;
export const MarketDelistedSkill = Schema.Struct({
  ...VibeBossDelistedSkill.fields,
  kind: MarketTargetKind,
});
export type MarketDelistedSkill = typeof MarketDelistedSkill.Type;

export const VibeBossCapabilities = Schema.Struct({
  delistedSkills: Schema.optionalKey(Schema.Array(VibeBossDelistedSkill)),
  marketDelistedSkills: Schema.optionalKey(Schema.Array(MarketDelistedSkill)),
  skills: Schema.Array(VibeBossCapability),
  mcpServers: Schema.Array(VibeBossCapability),
  plugins: Schema.Array(VibeBossCapability),
});
export type VibeBossCapabilities = typeof VibeBossCapabilities.Type;

/** Rough token count: CJK characters run about one token each, other text about four characters a token. */
export function estimateTextTokens(text: string): number {
  const cjk = text.match(/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/g)?.length ?? 0;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

export const VibeBossCapabilitySection = Schema.Literals(["skills", "mcpServers", "plugins"]);
export type VibeBossCapabilitySection = typeof VibeBossCapabilitySection.Type;

export const VibeBossListCapabilitiesInput = Schema.Struct({
  instanceId: Schema.optionalKey(ProviderInstanceId),
  targetVersion: Schema.optionalKey(Schema.Literal(2)),
});
export type VibeBossListCapabilitiesInput = typeof VibeBossListCapabilitiesInput.Type;

const capabilityWriteFields = { section: VibeBossCapabilitySection, enabled: Schema.Boolean };
export const VibeBossSetCapabilityInput = Schema.Union([
  Schema.Struct({ ...nativeCapabilityTarget, ...capabilityWriteFields, name: Schema.String }),
  Schema.Struct({ ...instanceCapabilityTarget, ...capabilityWriteFields }),
]);
export type VibeBossSetCapabilityInput = typeof VibeBossSetCapabilityInput.Type;

/**
 * A built-in item's copy in one agent: `own` is a same-named item the user installed themselves,
 * which VibeBoss never overwrites.
 */
export const VibeBossBuiltinInstall = Schema.Struct({
  kind: VibeBossAgentKind,
  state: Schema.Literals(["missing", "installed", "outdated", "own"]),
});
export type VibeBossBuiltinInstall = typeof VibeBossBuiltinInstall.Type;

/** A skill or MCP server VibeBoss ships for users to install into their agents. */
export const VibeBossBuiltin = Schema.Struct({
  id: Schema.String,
  section: Schema.Literals(["skills", "mcpServers"]),
  description: Schema.String,
  recommended: Schema.Boolean,
  /** What installing needs first: the Lark CLI, or the user's own MCP address. */
  needs: Schema.Literals(["none", "lark-cli", "mcp-url"]),
  installs: Schema.Array(VibeBossBuiltinInstall),
});
export type VibeBossBuiltin = typeof VibeBossBuiltin.Type;

export const VibeBossBuiltins = Schema.Struct({
  items: Schema.Array(VibeBossBuiltin),
  larkCli: Schema.Boolean,
});
export type VibeBossBuiltins = typeof VibeBossBuiltins.Type;

/** Copies built-in items into one agent's own folders or config; only on the user's request. */
export const VibeBossInstallBuiltinInput = Schema.Struct({
  ids: Schema.Array(Schema.String),
  kind: VibeBossAgentKind,
  mcpUrl: Schema.optional(Schema.String),
});
export type VibeBossInstallBuiltinInput = typeof VibeBossInstallBuiltinInput.Type;

/** A provider thread's native id, as the client already has it from the thread detail. */
export const VibeBossNativeTranscriptInput = Schema.Struct({
  driver: Schema.String,
  nativeId: Schema.String,
});
export type VibeBossNativeTranscriptInput = typeof VibeBossNativeTranscriptInput.Type;

export const VibeBossNativeTranscriptResult = Schema.Struct({
  path: Schema.NullOr(Schema.String),
});
export type VibeBossNativeTranscriptResult = typeof VibeBossNativeTranscriptResult.Type;

/** One change to personal memory: who made it, from where, and which lines came and went. */
export const VibeBossPersonalMemoryRecord = Schema.Struct({
  action: Schema.optionalKey(Schema.Literals(["baseline", "restore"])),
  restoredFromId: Schema.optionalKey(Schema.String),
  id: Schema.String,
  at: Schema.String,
  author: Schema.Literals(["agent", "user", "tidy", "generate"]),
  /** The conversation title for an agent, the model and what was read for tidy and generate. */
  source: Schema.String,
  threadId: Schema.optional(Schema.String),
  /** For tidy and generate: how many conversations were read. */
  conversations: Schema.optional(Schema.Number),
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
});
export const VibeBossPersonalMemoryLogEntry = Schema.Struct({
  ...VibeBossPersonalMemoryRecord.fields,
  canRestore: Schema.Boolean,
});
export type VibeBossPersonalMemoryLogEntry = typeof VibeBossPersonalMemoryLogEntry.Type;

export const VibeBossPersonalMemoryRunMode = Schema.Literals(["generate", "tidy"]);
export type VibeBossPersonalMemoryRunMode = typeof VibeBossPersonalMemoryRunMode.Type;

/** A generate or tidy in progress: conversations read so far, then the final merge. */
export const VibeBossPersonalMemoryRun = Schema.Struct({
  mode: VibeBossPersonalMemoryRunMode,
  phase: Schema.Literals(["reading", "merging"]),
  done: Schema.Number,
  total: Schema.Number,
  conversations: Schema.Number,
  startedAt: Schema.String,
});
export type VibeBossPersonalMemoryRun = typeof VibeBossPersonalMemoryRun.Type;

export const VibeBossPersonalMemoryResolvePreviewInput = Schema.Struct({
  previewId: HistoryId,
  expectedRevision: HistoryId,
  action: Schema.Literals(["apply", "discard"]),
});

export const VibeBossPersonalMemoryState = Schema.Struct({
  preview: Schema.optionalKey(
    Schema.Struct({
      id: HistoryId,
      text: Schema.String,
      count: Schema.Int,
      baseRevision: HistoryId,
    }),
  ),
  revision: Schema.String,
  restorePreview: Schema.optionalKey(HistoryChanges),
  log: Schema.Array(VibeBossPersonalMemoryLogEntry),
  lastTidyAt: Schema.NullOr(Schema.String),
  running: Schema.NullOr(VibeBossPersonalMemoryRun),
  /** Why the last generate or tidy wrote nothing, until the next one starts. */
  lastError: Schema.NullOr(Schema.String),
  lastNotice: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type VibeBossPersonalMemoryState = typeof VibeBossPersonalMemoryState.Type;

export const VibeBossPersonalMemoryRunInput = Schema.Struct({
  mode: VibeBossPersonalMemoryRunMode,
});
export type VibeBossPersonalMemoryRunInput = typeof VibeBossPersonalMemoryRunInput.Type;

export class VibeBossError extends Schema.TaggedError<VibeBossError>()("VibeBossError", {
  code: Schema.optionalKey(Schema.Literal("config_conflict")),
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
