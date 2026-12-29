// oxlint-disable-next-line effecttsgo/node-builtin-import -- Unique persisted revisions for configuration changes.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import { isSyncMemberUnconfigured } from "@t3tools/contracts/vibebossSync";
import { DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  memberSpeedChoice,
  memberSpeedSelection,
  type VibeBossConfig,
  VibeBossConfig as VibeBossConfigSchema,
  VibeBossError,
  type VibeBossMember,
  type VibeBossNativeTranscriptInput,
  type VibeBossReviewModel,
  type VibeBossRuleFile,
  type VibeBossState,
  type VibeBossSyncResult,
} from "@t3tools/contracts/vibeboss";
import { resolveSelectableModel } from "@t3tools/shared/model";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as MemoryHistory from "./PersonalMemoryHistory.ts";
import * as Versions from "./RulesVersions.ts";
import { RegisteredMemoryFile } from "./VibeBossProposalFile.ts";

import * as ServerConfig from "../config.ts";
import { reviewRules, ruleSections } from "./RuleReview.ts";

const GENERATED_MARKER = "<!-- 由 VibeBoss 生成，别手改；改规则去 VibeBoss 的「规则」页 -->";

const DEFAULT_LEAD_RULES = [
  "- 小事自己做，不派：几十行的改动、修评审问题、要和页面来回对接口的，都自己做。",
  "- 大方案、大改动需要评审时，按成员清单中的职责选择合适的人，只提供用户原话和必要背景，核实意见后再采纳，最多两轮。",
  "- 按成员清单分工，自己定接口和验收标准。没有合适的成员就自己做。",
  "- 开发类需求在独立 worktree 的功能分支上完成，遵守项目已有的分支和合并规定。未经授权不初始化仓库、不合并分支。",
  "- 派活写清目标、范围、验收标准；要读别的会话用 `t3_thread_read`。",
  "- 交回后你读改动、自己跑测试；不对就在同一个子会话里让它返工。",
].join("\n");

// Other rule files may name a CLI for another agent; only delegate_task shows the work as a child thread.
const DISPATCH_RULE = [
  "新开子会话派活一律调用 delegate_task 工具，用户能在 VibeBoss 里看到谁在做什么。不要在命令行里直接运行 claude、codex、agy 等智能体，哪怕别的规则写了命令行用法。",
  "- 标题写「职责 · 哪一块」，如「开发 · 网络出口统一」，尽量在 12 个字以内。哪一块写用户看得懂的内容名，不写批次、块号、轮次和括号说明。",
  "- 职责写最终要做成的事。评审后还要接着写的用「开发」或「修复」，只评审不动手的才用「方案评审」。发版写「发版 版本号」。",
  "- 每次派活和追发都传 `brief`，用 17 个汉字以内的一句话写这一轮做什么。",
  "- 同一件事的下一步、返工、修好后的复查，用 `t3_thread_send` 发回原子会话。换了事、要同时做、需要没看过的人独立评审（大改动或发版前最后一次）、原会话已跑偏，才新开。由你判断。",
].join("\n");

// Only the lead may write personal memory; the tool refuses delegated members.
export const PERSONAL_MEMORY_RULE = [
  "## Personal memory",
  "In VibeBoss, when you are the lead speaking directly with the user, use personal_memory_update to record lasting facts about the person: name, language, reading and expression preferences, background, habits and hobbies. Write short descriptions in their language. Would this still hold across projects, agents and team roles? Does it describe the person? Only write if both are true. Skip facts already in global declarations and never store secrets.",
  "The personal memory tool saves in auto mode and displays a draft in manual mode. For a pending result, continue without asking again. Only report saved after a save receipt. Only the user can confirm using the draft card. Chat replies cannot save it.",
  "Most new collaboration rules belong to the current project: use project_memory_write. Global lead rules rarely need changes. For a genuinely cross-project rule read vibeboss_rules_read. In auto mode use vibeboss_rules_append only for additional text. In manual mode, or for replacements, deletions or any team change, use vibeboss_rules_propose and report success after its receipt. Deliverable corrections belong in pitfall memory; when it is off, leave them out of personal memory too.",
].join("\n\n");

export const MEMORY_PROPOSAL_RULE =
  "在主会话里，评审中发现值得长期复用的做法，或用户纠正后有一条可沉淀的经验，需要用户点头时用 memory_propose，按项目或技能选落点。出卡后继续工作，收到回执再说已写入。";

const WORKER_RULES = "## 被派活时\n\n收到主控派来的任务时，只做这件事，不再往下派。";

const fail = (detail: string) => (cause: unknown) => new VibeBossError({ detail, cause });

const homeDir = () => NodeOS.homedir();

const optionalEnv = (name: string) =>
  Config.String(name).pipe(Config.option, Config.map(Option.getOrUndefined));

/** Agent home folders, following the same env overrides the CLIs use. */
export const agentHomes = Effect.gen(function* () {
  const path = yield* Path.Path;
  const home = homeDir();
  const env = yield* Config.all({
    claude: optionalEnv("CLAUDE_CONFIG_DIR"),
    codex: optionalEnv("CODEX_HOME"),
  }).pipe(Effect.mapError(fail("读取智能体目录设置失败")));
  return {
    home,
    claude: env.claude ?? path.join(home, ".claude"),
    codex: env.codex ?? path.join(home, ".codex"),
    gemini: path.join(home, ".gemini"),
    hermes: path.join(home, ".hermes"),
  };
});

type RuleTargetId = "claude" | "codex" | "agy" | "hermes";

const RULE_TARGET_LABEL: Record<RuleTargetId, string> = {
  claude: "Claude",
  codex: "Codex",
  agy: "Agy",
  hermes: "Hermes",
};

/** Which global rule file an enabled provider reads; null when VibeBoss does not know one. */
export function ruleTargetFor(provider: ServerProvider): RuleTargetId | null {
  switch (provider.driver) {
    case "claudeAgent":
      return "claude";
    case "codex":
      return "codex";
    case "antigravity":
      return "agy";
    case "acpRegistry": {
      const identity = [provider.instanceId, provider.displayName, provider.iconUrl].join(" ");
      return /hermes/i.test(identity) ? "hermes" : null;
    }
    default:
      return null;
  }
}

const ruleFilePaths = Effect.gen(function* () {
  const path = yield* Path.Path;
  const homes = yield* agentHomes;
  const files: Record<RuleTargetId, string> = {
    claude: path.join(homes.claude, "CLAUDE.md"),
    codex: path.join(homes.codex, "AGENTS.md"),
    agy: path.join(homes.gemini, "GEMINI.md"),
    hermes: path.join(homes.hermes, "SOUL.md"),
  };
  return files;
});

interface RuleTarget {
  readonly id: RuleTargetId;
  readonly driver: string;
  readonly providerInstanceIds: ReadonlyArray<string>;
}

/** Enabled providers grouped by the rule file they read, in provider order. */
export function enabledRuleTargets(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<RuleTarget> {
  const targets = new Map<RuleTargetId, { driver: string; providerInstanceIds: Array<string> }>();
  for (const provider of providers) {
    const id = provider.enabled ? ruleTargetFor(provider) : null;
    if (id === null) continue;
    const target = targets.get(id) ?? { driver: provider.driver, providerInstanceIds: [] };
    target.providerInstanceIds.push(provider.instanceId);
    targets.set(id, target);
  }
  return [...targets.entries()].map(([id, target]) => ({ id, ...target }));
}

interface Paths {
  readonly dir: string;
  readonly configPath: string;
  readonly backupsDir: string;
  readonly previewOnly: boolean;
  readonly real: Record<RuleTargetId, string>;
  readonly target: (id: RuleTargetId) => string;
}

export const resolvePaths = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const real = yield* ruleFilePaths;
  const dir = path.join(config.stateDir, "vibeboss");
  // Dev servers must never overwrite the developer's real agent rule files.
  const previewOnly = config.devUrl !== undefined;
  const paths: Paths = {
    dir,
    configPath: path.join(dir, "config.json"),
    backupsDir: path.join(dir, "backups"),
    previewOnly,
    real,
    target: (id) =>
      previewOnly ? path.join(dir, "preview", id, path.basename(real[id])) : real[id],
  };
  return paths;
});

const readTextIfExists = Effect.fn("VibeBoss.readTextIfExists")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file).pipe(Effect.mapError(fail(`读取 ${file} 失败`))))) return null;
  return yield* fs.readFileString(file).pipe(Effect.mapError(fail(`读取 ${file} 失败`)));
});

const writeText = Effect.fn("VibeBoss.writeText")(function* (file: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs
    .makeDirectory(path.dirname(file), { recursive: true })
    .pipe(
      Effect.andThen(fs.writeFileString(file, text)),
      Effect.mapError(fail(`写入 ${file} 失败`)),
    );
});

// These server-owned revisions travel in the same atomic write as the values they protect.
const DiskConfig = Schema.Struct({
  ...VibeBossConfigSchema.fields,
  onboardingPending: Schema.optionalKey(Schema.Literal(true)),
  memoryProposalFiles: Schema.optionalKey(Schema.Unknown),
  draftRevisions: Schema.optionalKey(
    Schema.Struct({ rules: Schema.String, memory: Schema.String }),
  ),
});
const encodeConfig = Schema.encodeEffect(Schema.fromJsonString(DiskConfig));
const writeConfig = (file: string, config: typeof DiskConfig.Type) =>
  encodeConfig(config).pipe(
    Effect.mapError(fail("保存配置失败")),
    Effect.flatMap((json) => Versions.atomic(file, `${json}\n`)),
  );

const decodeConfig = Schema.decodeUnknownOption(Schema.fromJsonString(DiskConfig));

// First-version config, before members had names and the shared part became lead rules.
const LegacyEntry = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  model: Schema.String,
  effort: Schema.String,
  use: Schema.String,
});
const LegacyConfig = Schema.Struct({
  shared: Schema.String,
  coop: Schema.String,
  perAgent: Schema.Record(Schema.String, Schema.String),
  lead: LegacyEntry,
  helpers: Schema.Array(LegacyEntry),
});
const decodeLegacyConfig = Schema.decodeUnknownOption(Schema.fromJsonString(LegacyConfig));
const LEGACY_INSTANCE: Record<string, string> = {
  claude: "claudeAgent",
  codex: "codex",
  agy: "antigravity",
};
const LEGACY_NAME: Record<string, string> = {
  "agy-review": "reviewer",
  "codex-frontend": "frontend",
  "codex-backend": "backend",
};

export function migrateLegacyConfig(legacy: typeof LegacyConfig.Type): VibeBossConfig {
  const instance = (kind: string) => LEGACY_INSTANCE[kind] ?? kind;
  const keepsDefaultGuide = legacy.coop.includes("收到别人派来的任务时");
  return {
    version: 2,
    leadRules: [legacy.shared.trim(), keepsDefaultGuide ? DEFAULT_LEAD_RULES : legacy.coop.trim()]
      .filter((part) => part !== "")
      .join("\n\n"),
    perAgent: legacy.perAgent,
    lead: { providerInstanceId: instance(legacy.lead.kind), note: legacy.lead.use },
    members: legacy.helpers.map((entry) => ({
      id: entry.id,
      name: LEGACY_NAME[entry.id] ?? entry.id,
      providerInstanceId: instance(entry.kind),
      model: entry.model,
      effort: entry.effort,
      note: entry.use,
    })),
  };
}

/** First run: keep each agent's existing global rules as its own part, so syncing loses nothing. */
const importInitialConfig = Effect.fn("VibeBoss.importInitialConfig")(function* (paths: Paths) {
  const perAgent: Record<string, string> = {};
  for (const id of Object.keys(paths.real) as Array<RuleTargetId>) {
    const current = yield* readTextIfExists(paths.real[id]);
    if (current !== null) perAgent[id] = stripGenerated(current);
  }
  const config: VibeBossConfig = {
    version: 2,
    leadRules: DEFAULT_LEAD_RULES,
    perAgent,
    lead: { providerInstanceId: "", note: "" },
    members: [],
  };
  return config;
});

function stripGenerated(text: string): string {
  return text.startsWith(GENERATED_MARKER) ? "" : text.trim();
}

function providerLabel(providers: ReadonlyArray<ServerProvider>, instanceId: string): string {
  const provider = providers.find((item) => item.instanceId === instanceId);
  if (provider === undefined) return instanceId;
  const target = ruleTargetFor(provider);
  return provider.displayName ?? (target === null ? instanceId : RULE_TARGET_LABEL[target]);
}

const EFFORT_OPTION_IDS: ReadonlySet<string> = new Set([
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
]);

/** The member's model as the slug `delegate_task` takes, and its effort as that model's own option. */
function delegateTarget(
  member: Pick<VibeBossMember, "providerInstanceId" | "model" | "effort" | "speed">,
  providers: ReadonlyArray<ServerProvider>,
  // Only delegated children inherit the lead's speed, so only they need standard spelled out.
  pinStandardSpeed = false,
) {
  const provider = providers.find((item) => item.instanceId === member.providerInstanceId);
  const models = provider?.models ?? [];
  const typed = member.model.trim();
  const slug =
    provider === undefined ? null : resolveSelectableModel(provider.driver, typed, models);
  const descriptors = models.find((model) => model.slug === slug)?.capabilities?.optionDescriptors;
  const effortDescriptor = descriptors?.find(
    (descriptor) =>
      descriptor.type === "select" &&
      (descriptor.role === "reasoning" || EFFORT_OPTION_IDS.has(descriptor.id)),
  );
  const effort = member.effort.trim().toLowerCase();
  const effortChoice =
    effortDescriptor?.type === "select" && effort !== ""
      ? effortDescriptor.options.find(
          (option) => option.id.toLowerCase() === effort || option.label.toLowerCase() === effort,
        )
      : undefined;
  const speedSelection = pinStandardSpeed
    ? memberSpeedSelection(descriptors, member.speed)
    : memberSpeedChoice(descriptors, member.speed)?.selection;
  const options = [
    ...(effortDescriptor !== undefined && effortChoice !== undefined
      ? [{ id: effortDescriptor.id, value: effortChoice.id }]
      : []),
    ...(speedSelection === undefined ? [] : [speedSelection]),
  ];
  return {
    providerInstanceId: member.providerInstanceId,
    ...(slug !== null ? { model: slug } : typed !== "" ? { model: typed } : {}),
    ...(options.length > 0 ? { options } : {}),
  };
}

const REVIEW_DEFAULT_EFFORT = "low";

/**
 * The rules check's model: the one picked on the Rules page, else the text generation model.
 * Without a chosen level it runs at low effort; higher levels mostly add thinking time here.
 */
export function reviewModelSelection(
  reviewModel: VibeBossReviewModel | undefined,
  providers: ReadonlyArray<ServerProvider>,
  fallback: ModelSelection,
): ModelSelection {
  const fallbackEffort = fallback.options?.find((option) => EFFORT_OPTION_IDS.has(option.id));
  const pick = reviewModel ?? {
    providerInstanceId: fallback.instanceId,
    model: fallback.model,
    effort: typeof fallbackEffort?.value === "string" ? fallbackEffort.value : "",
  };
  // "Default" model means the agent's small model, so its effort option can still be found.
  const driver = providers.find((item) => item.instanceId === pick.providerInstanceId)?.driver;
  const model =
    pick.model.trim() !== ""
      ? pick.model
      : pick.providerInstanceId === fallback.instanceId
        ? fallback.model
        : driver === undefined
          ? undefined
          : DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[driver];
  // An agent without a known small model keeps the text generation model.
  if (model === undefined) return fallback;
  const target = delegateTarget(
    {
      providerInstanceId: pick.providerInstanceId,
      model,
      effort: pick.effort.trim() === "" ? REVIEW_DEFAULT_EFFORT : pick.effort,
    },
    providers,
  );
  return {
    instanceId: ProviderInstanceId.make(target.providerInstanceId),
    model: target.model ?? model,
    ...(target.options === undefined ? {} : { options: target.options }),
  };
}

function delegateCall(member: VibeBossMember, providers: ReadonlyArray<ServerProvider>): string {
  const target = delegateTarget(member, providers, true);
  // When the model has no matching effort option, leave the level for the lead to look up.
  const effortPassed = target.options?.some(
    (option) => option.id !== "serviceTier" && option.id !== "fastMode",
  );
  const effort =
    !effortPassed && member.effort.trim() !== ""
      ? `；档位 ${member.effort.trim()}，按 orchestrator_capabilities 里这个智能体的档位参数传`
      : "";
  // The panel groups child threads by this title prefix.
  return `delegate_task，target = ${JSON.stringify(target)}，title 写成“@${member.name}：职责 · 哪一块”${effort}`;
}

const MENTION = /@([\p{L}\p{N}_-]+)/gu;

/** `@name` stays readable and gains the member's current agent, so swapping agents needs no edit. */
function expandMentions(
  text: string,
  members: ReadonlyArray<VibeBossMember>,
  providers: ReadonlyArray<ServerProvider>,
): string {
  return text.replace(MENTION, (token, name: string) => {
    const member = members.find((item) => item.name === name);
    return member === undefined || isSyncMemberUnconfigured(member)
      ? token
      : `@${name}（派给 ${providerLabel(providers, member.providerInstanceId)}）`;
  });
}

export function renderRuleFile(
  config: VibeBossConfig,
  targetId: string,
  isLead: boolean,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const team = config.members
    .filter((member) => member.name.trim() !== "" && !isSyncMemberUnconfigured(member))
    .map((member) => {
      const note = member.note.trim();
      const responsibility = note ? `职责：${note}。` : "";
      return `- @${member.name}：${providerLabel(providers, member.providerInstanceId)}。${responsibility}派活用 ${delegateCall(member, providers)}。`;
    })
    .join("\n");
  const leadSection =
    isLead && config.leadRules.trim() !== ""
      ? [
          "## 主控规则",
          "只在 VibeBoss 里（会话有 delegate_task 工具）、你作为主控直接和用户对话时适用；在普通终端里忽略这一节。",
          DISPATCH_RULE,
          expandMentions(config.leadRules.trim(), config.members, providers),
          team === "" ? "" : `### 成员\n\n${team}`,
        ]
          .filter((part) => part !== "")
          .join("\n\n")
      : "";
  const sections = [
    (config.sharedRules ?? "").trim(),
    (config.perAgent[targetId] ?? "").trim(),
    leadSection,
    isLead ? PERSONAL_MEMORY_RULE : "",
    MEMORY_PROPOSAL_RULE,
    WORKER_RULES,
  ].filter((section) => section !== "");
  return `${GENERATED_MARKER}\n\n${sections.join("\n\n")}\n`;
}

// Reads outside the rules transaction can also create or migrate the file on first access.
const serializeLoad = Semaphore.makeUnsafe(1).withPermits(1);
const loadDiskConfig = Effect.fn("VibeBoss.loadDiskConfig")(function* (paths: Paths) {
  const raw = yield* readTextIfExists(paths.configPath);
  if (raw !== null) {
    const decoded = decodeConfig(raw);
    if (Option.isSome(decoded)) return decoded.value;
    const legacy = decodeLegacyConfig(raw);
    if (Option.isSome(legacy)) {
      const migrated = migrateLegacyConfig(legacy.value);
      yield* writeConfig(paths.configPath, migrated);
      return migrated;
    }
    return yield* Versions.error("规则配置损坏，请检查 config.json。原文件已保留。");
  }
  const imported = { ...(yield* importInitialConfig(paths)), onboardingPending: true as const };
  yield* writeConfig(paths.configPath, imported);
  return imported;
}, serializeLoad);

const initialRevisions = { rules: "initial", memory: "initial" };
function publicConfig(disk: typeof DiskConfig.Type): VibeBossConfig {
  const {
    draftRevisions: _private,
    memoryProposalFiles: _files,
    onboardingPending: _pending,
    ...config
  } = disk;
  return config;
}
const loadConfig = (paths: Paths) => loadDiskConfig(paths).pipe(Effect.map(publicConfig));

export const readOnboardingConfig = Effect.fn("VibeBoss.readOnboardingConfig")(function* () {
  const disk: typeof DiskConfig.Type = yield* loadDiskConfig(yield* resolvePaths);
  return {
    config: publicConfig(disk),
    pending:
      disk.onboardingPending === true && !disk.lead.providerInstanceId && disk.members.length === 0,
  };
});

const decodeMemoryFiles = Schema.decodeUnknownEffect(Schema.Array(RegisteredMemoryFile));
export const readMemoryProposalFiles = Effect.gen(function* () {
  const disk: typeof DiskConfig.Type = yield* loadDiskConfig(yield* resolvePaths);
  return yield* decodeMemoryFiles(disk.memoryProposalFiles ?? []).pipe(
    Effect.mapError(() => Versions.error("文件登记格式无效。")),
  );
});
export const readDraftRevisions = Effect.gen(function* () {
  const disk: typeof DiskConfig.Type = yield* loadDiskConfig(yield* resolvePaths);
  return disk.draftRevisions ?? initialRevisions;
});

function leadTargetId(
  config: VibeBossConfig,
  providers: ReadonlyArray<ServerProvider>,
): RuleTargetId | null {
  const lead = providers.find((item) => item.instanceId === config.lead.providerInstanceId);
  return lead === undefined || !lead.enabled ? null : ruleTargetFor(lead);
}

const buildState = Effect.fn("VibeBoss.buildState")(function* (
  paths: Paths,
  config: VibeBossConfig,
  providers: ReadonlyArray<ServerProvider>,
) {
  const leadId = leadTargetId(config, providers);
  const files: Array<VibeBossRuleFile> = [];
  for (const target of enabledRuleTargets(providers)) {
    const path = paths.target(target.id);
    const current = yield* readTextIfExists(path);
    const generated = renderRuleFile(config, target.id, target.id === leadId, providers);
    files.push({
      targetId: target.id,
      label: RULE_TARGET_LABEL[target.id],
      driver: target.driver,
      providerInstanceIds: target.providerInstanceIds,
      agentPath: paths.real[target.id],
      path,
      isLead: target.id === leadId,
      exists: current !== null,
      current: current ?? "",
      generated,
      inSync: current === generated,
    });
  }
  const state: VibeBossState = {
    config,
    configVersion: Versions.configVersion(config),
    files,
    leadTargetId: leadId,
    previewOnly: paths.previewOnly,
    configPath: paths.configPath,
  };
  return state;
});

export const getState = Effect.fn("VibeBoss.getState")(function* (
  providers: ReadonlyArray<ServerProvider>,
) {
  const paths = yield* resolvePaths;
  const config = yield* loadConfig(paths);
  return yield* buildState(paths, config, providers);
});

/** The saved config, imported from the agents' rule files on first run. */
export const readConfig = Effect.fn("VibeBoss.readConfig")(function* () {
  return yield* loadConfig(yield* resolvePaths);
});

function sameRecord(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  return keysA.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

function sameMembers(a: VibeBossConfig["members"], b: VibeBossConfig["members"]): boolean {
  if (a.length !== b.length) return false;
  return a.every((member, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      member.id === other.id &&
      member.name === other.name &&
      member.providerInstanceId === other.providerInstanceId &&
      member.model === other.model &&
      member.effort === other.effort &&
      member.note === other.note
    );
  });
}

export const persistConfig = Effect.fn("VibeBoss.persistConfig")(function* (
  config: VibeBossConfig,
  options: {
    ruleSource?: Versions.RuleSource;
    revision?: string;
    memoryChange?: MemoryHistory.Change;
    sync?: MemoryHistory.PendingSync;
    preserveOnboardingPending?: boolean;
  } = {},
) {
  const paths = yield* resolvePaths;
  const disk: typeof DiskConfig.Type = yield* loadDiskConfig(paths);
  const { draftRevisions = initialRevisions, ...before } = disk;
  const changed = Versions.version(before) !== Versions.version(config);
  yield* MemoryHistory.finish(paths.dir, draftRevisions.memory);
  const rulesChanged =
    changed || (before.leadRulesWriteMode ?? "manual") !== (config.leadRulesWriteMode ?? "manual");
  const bodyChanged =
    (before.sharedRules ?? "") !== (config.sharedRules ?? "") ||
    options.memoryChange?.action === "restore";
  const memoryChanged =
    bodyChanged ||
    (before.personalMemoryWriteMode ?? "auto") !== (config.personalMemoryWriteMode ?? "auto");
  const revision = memoryChanged
    ? (options.revision ?? NodeCrypto.randomUUID())
    : draftRevisions.memory;
  if (bodyChanged && options.memoryChange) {
    yield* MemoryHistory.prepare(
      paths.dir,
      before.sharedRules ?? "",
      config.sharedRules ?? "",
      revision,
      options.memoryChange,
      options.sync,
    );
  }
  const teamOrRulesChanged =
    before.lead.providerInstanceId !== config.lead.providerInstanceId ||
    before.lead.note !== config.lead.note ||
    !sameMembers(before.members, config.members) ||
    before.leadRules !== config.leadRules ||
    !sameRecord(before.perAgent, config.perAgent) ||
    (before.leadRulesWriteMode ?? "manual") !== (config.leadRulesWriteMode ?? "manual");
  const keepPending =
    disk.onboardingPending &&
    before.lead.providerInstanceId === config.lead.providerInstanceId &&
    !config.lead.providerInstanceId &&
    config.members.length === 0 &&
    (options.preserveOnboardingPending === true
      ? !teamOrRulesChanged
      : !rulesChanged && options.ruleSource?.kind !== "manual");
  const save = writeConfig(paths.configPath, {
    ...config,
    ...(keepPending ? { onboardingPending: true as const } : {}),
    ...(Object.hasOwn(disk, "memoryProposalFiles")
      ? { memoryProposalFiles: disk.memoryProposalFiles }
      : {}),
    draftRevisions: {
      rules: rulesChanged ? (options.revision ?? NodeCrypto.randomUUID()) : draftRevisions.rules,
      memory: revision,
    },
  });
  if (changed)
    yield* Versions.saveWithSnapshot(
      paths.dir,
      before,
      options.ruleSource ?? { kind: "unknown" },
      save,
    );
  else yield* save;
  if (bodyChanged && options.memoryChange) yield* MemoryHistory.finish(paths.dir, revision);
  if (changed) Versions.onChange.get(paths.dir)?.(config);
});

export const saveConfig = Effect.fn("VibeBoss.saveConfig")(function* (
  config: VibeBossConfig,
  providers: ReadonlyArray<ServerProvider>,
  options: { readonly preserveOnboardingPending?: boolean } = {},
) {
  yield* persistConfig(config, {
    ruleSource: { kind: "manual" },
    memoryChange: { author: "user", source: "" },
    ...(options.preserveOnboardingPending === true ? { preserveOnboardingPending: true } : {}),
  });
  return yield* buildState(yield* resolvePaths, config, providers);
});

/** The Rules page's check over the saved rules of the enabled agents. */
export const reviewRuleConfig = Effect.fn("VibeBoss.reviewRuleConfig")(function* (
  providers: ReadonlyArray<ServerProvider>,
  generate:
    | ((
        prompt: string,
        reviewModel: VibeBossReviewModel | undefined,
      ) => Effect.Effect<string, object>)
    | null
    | "skip",
) {
  const paths = yield* resolvePaths;
  const config = yield* loadConfig(paths);
  const agents = enabledRuleTargets(providers).map((target) => ({
    id: target.id,
    label: RULE_TARGET_LABEL[target.id],
  }));
  return yield* reviewRules(
    ruleSections(config, agents),
    typeof generate === "function" ? (prompt) => generate(prompt, config.reviewModel) : generate,
  );
});

/** Writes the enabled agents' rule files, backing up any file whose content would change. */
export const syncRuleFiles = Effect.fn("VibeBoss.syncRuleFiles")(function* (
  providers: ReadonlyArray<ServerProvider>,
  allowPartial: boolean,
) {
  const paths = yield* resolvePaths;
  const path = yield* Path.Path;
  const config = yield* loadConfig(paths);
  const leadId = leadTargetId(config, providers);
  const stamp = DateTime.formatIso(yield* DateTime.now).replaceAll(":", "-");
  const backups: string[] = [];
  const pendingFiles: string[] = [];
  for (const target of enabledRuleTargets(providers)) {
    const file = paths.target(target.id);
    const sync = Effect.gen(function* () {
      const current = yield* readTextIfExists(file);
      const generated = renderRuleFile(config, target.id, target.id === leadId, providers);
      if (current === generated) return;
      if (current !== null) {
        const backup = path.join(paths.backupsDir, stamp, `${target.id}-${path.basename(file)}`);
        yield* writeText(backup, current);
        backups.push(backup);
      }
      yield* writeText(file, generated);
    });
    if (allowPartial) {
      if ((yield* Effect.result(sync))._tag === "Failure") pendingFiles.push(file);
    } else yield* sync;
  }
  return { paths, config, backups, pendingFiles };
});

export const syncRules = Effect.fn("VibeBoss.syncRules")(function* (
  providers: ReadonlyArray<ServerProvider>,
) {
  const { paths, config, backups } = yield* syncRuleFiles(providers, false);
  const state = yield* buildState(paths, config, providers);
  const result: VibeBossSyncResult = { state, backups };
  return result;
});

const findFile: (
  dir: string,
  matches: (name: string) => boolean,
  depth: number,
) => Effect.Effect<string | null, never, FileSystem.FileSystem | Path.Path> = Effect.fn(
  "VibeBoss.findFile",
)(function* (dir: string, matches: (name: string) => boolean, depth: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  const subdirs: Array<string> = [];
  for (const name of names) {
    const info = yield* fs.stat(path.join(dir, name)).pipe(Effect.option);
    if (Option.isNone(info)) continue;
    if (info.value.type === "File" && matches(name)) return path.join(dir, name);
    if (info.value.type === "Directory") subdirs.push(name);
  }
  if (depth <= 0) return null;
  for (const name of subdirs.toSorted((left, right) => right.localeCompare(left))) {
    const found = yield* findFile(path.join(dir, name), matches, depth - 1);
    if (found !== null) return found;
  }
  return null;
});

/** Finds the agent's own transcript file for a provider thread, so nothing is lost in display. */
export const resolveNativeTranscript = Effect.fn("VibeBoss.resolveNativeTranscript")(function* (
  input: VibeBossNativeTranscriptInput,
) {
  const path = yield* Path.Path;
  const homes = yield* agentHomes;
  const id = input.nativeId.trim();
  if (id === "" || id.includes("/") || id.includes("..")) return { path: null };
  switch (input.driver) {
    case "claudeAgent":
      return {
        path: yield* findFile(
          path.join(homes.claude, "projects"),
          (name) => name === `${id}.jsonl`,
          1,
        ),
      };
    case "codex":
      return {
        path: yield* findFile(
          path.join(homes.codex, "sessions"),
          (name) => name.startsWith("rollout-") && name.endsWith(`${id}.jsonl`),
          3,
        ),
      };
    case "antigravity":
      return {
        path: yield* findFile(
          path.join(homes.gemini, "antigravity", "conversations"),
          (name) => name.startsWith(id),
          0,
        ),
      };
    default:
      return { path: null };
  }
});
