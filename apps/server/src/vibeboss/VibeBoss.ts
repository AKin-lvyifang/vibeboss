// oxlint-disable-next-line effecttsgo/node-builtin-import -- Unique persisted revisions for configuration changes.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import { isSyncMemberUnconfigured } from "@t3tools/contracts/vibebossSync";
import { IsoDateTime } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  PROVIDER_DISPLAY_NAMES,
} from "@t3tools/contracts/model";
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
  type OverwriteFileInput,
  type VibeBossState,
  type RulesWriteResult,
} from "@t3tools/contracts/vibeboss";
import { resolveSelectableModel } from "@t3tools/shared/model";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as RuleFiles from "./RuleFiles.ts";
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
import * as RuleTargets from "./RuleTargets.ts";

const GENERATED_MARKER = "<!-- 由 VibeBoss 生成，别手改；改规则去 VibeBoss 的「规则」页 -->";

const DEFAULT_LEAD_RULES = [
  "- 小事自己做，不派：几十行的改动、修评审问题、要和页面来回对接口的，都自己做。",
  "- 大方案、大改动需要评审时，按成员清单中的职责选择合适的人，只提供用户原话和必要背景，核实意见后再采纳，最多两轮。",
  "- 按成员清单分工，自己定接口和验收标准。没有合适的成员就自己做。",
  "- 开发类需求在独立 worktree 的功能分支上完成，遵守项目已有的分支和合并规定。未经授权不初始化仓库、不合并分支。",
  "- 派活写清目标、范围、验收标准；要读别的会话用 `t3_thread_read`。",
  "- 交回后你读改动、自己跑测试；不对就在同一个子会话里让它返工。",
  "- 做界面先分档，开工时说一句按哪档走，用户改口就照改。装了 Fdesign 系列技能就用它，没装就按同样的分档自己做：",
  "  - 小档（改字、调样式、修 bug）：直接改。",
  "  - 中档（对着已有的页面或方案改一处）：用 `Fdesign-demo` 出一个小 Demo。",
  "  - 大档（新产品、新页面、新功能、新流程，或用户想看几个方案）：用 `Fdesign-prd` 出完整方案，没有设计规范时先用 `Fdesign-explore` 定风格。成员清单里有负责设计的，就和他各出一稿，互不看稿，放进同一轮 Demo 面板让用户挑；没有就只出一份。",
  "  - 分不清是中档还是大档，先问用户要完整方案还是局部改动。中档和大档都等用户确认了 Demo 再写代码。",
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

const ruleFilePaths = Effect.gen(function* () {
  const path = yield* Path.Path;
  const homes = yield* agentHomes;
  const files: Record<RuleTargets.FileTargetId, string> = {
    claude: path.join(homes.claude, "CLAUDE.md"),
    codex: path.join(homes.codex, "AGENTS.md"),
    agy: path.join(homes.gemini, "GEMINI.md"),
    hermes: path.join(homes.hermes, "SOUL.md"),
  };
  return files;
});

interface Paths {
  readonly dir: string;
  readonly configPath: string;
  readonly backupsDir: string;
  readonly previewOnly: boolean;
  readonly real: Record<RuleTargets.FileTargetId, string>;
  readonly target: (id: RuleTargets.FileTargetId) => string;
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

// These server-owned revisions travel in the same atomic write as the values they protect.
const DiskConfig = Schema.Struct({
  ...VibeBossConfigSchema.fields,
  // Lead history only snapshots lead rules and members. Keep common edits
  // dated independently of later writes to other fields in the same file.
  commonRulesUpdatedAt: Schema.optionalKey(IsoDateTime),
  onboardingPending: Schema.optionalKey(Schema.Literal(true)),
  memoryProposalFiles: Schema.optionalKey(Schema.Unknown),
  draftRevisions: Schema.optionalKey(
    Schema.Struct({ rules: Schema.String, memory: Schema.String }),
  ),
});
const encodeConfig = Schema.encodeEffect(Schema.fromJsonString(DiskConfig));
const writeConfig = (
  file: string,
  config: typeof DiskConfig.Type,
  beforeRename?: Versions.BeforeRename,
) =>
  encodeConfig(config).pipe(
    Effect.mapError(fail("保存配置失败")),
    Effect.flatMap((json) => Versions.atomic(file, `${json}\n`, beforeRename)),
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
const initialConfig: VibeBossConfig = {
  version: 2,
  leadRules: DEFAULT_LEAD_RULES,
  perAgent: {},
  lead: { providerInstanceId: "", note: "" },
  members: [],
};

function providerLabel(providers: ReadonlyArray<ServerProvider>, instanceId: string): string {
  const provider = providers.find((item) => item.instanceId === instanceId);
  if (provider === undefined) return instanceId;
  return provider.displayName ?? PROVIDER_DISPLAY_NAMES[provider.driver] ?? instanceId;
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
 * Resolve a saved model selection, falling back to the text generation model.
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

// Session delivery keeps lead instructions out of global files and non-lead threads.
export const LeadRulesBySession = Context.Reference<boolean>("vibeboss/LeadRulesBySession", {
  defaultValue: () => true,
});

export function renderRuleFile(
  config: VibeBossConfig,
  targetId: string,
  isLead: boolean,
  providers: ReadonlyArray<ServerProvider>,
): string {
  return `${GENERATED_MARKER}\n\n${renderRuleBody(config, targetId, isLead, providers)}\n`;
}

export function renderLeadRules(
  config: VibeBossConfig,
  providers: ReadonlyArray<ServerProvider>,
): string {
  if (!config.leadRules.trim()) return PERSONAL_MEMORY_RULE;
  const team = config.members
    .filter((member) => member.name.trim() !== "" && !isSyncMemberUnconfigured(member))
    .map((member) => {
      const note = member.note.trim();
      const responsibility = note ? `职责：${note}。` : "";
      return `- @${member.name}：${providerLabel(providers, member.providerInstanceId)}。${responsibility}派活用 ${delegateCall(member, providers)}。`;
    })
    .join("\n");
  return [
    "## 主控规则",
    "只在 VibeBoss 里（会话有 delegate_task 工具）、你作为主控直接和用户对话时适用；在普通终端里忽略这一节。",
    DISPATCH_RULE,
    expandMentions(config.leadRules.trim(), config.members, providers),
    team === "" ? "" : `### 成员\n\n${team}`,
    PERSONAL_MEMORY_RULE,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

export function renderRuleBody(
  config: VibeBossConfig,
  targetId: string,
  isLead: boolean,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const sections = [
    (config.sharedRules ?? "").trim(),
    (config.commonRules ?? "").trim(),
    (config.perAgent[targetId] ?? "").trim(),
    isLead ? renderLeadRules(config, providers) : "",
    MEMORY_PROPOSAL_RULE,
    WORKER_RULES,
  ].filter((section) => section !== "");
  return sections.join("\n\n");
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
  const imported = { ...initialConfig, onboardingPending: true as const };
  yield* writeConfig(paths.configPath, imported);
  return imported;
}, serializeLoad);

const initialRevisions = { rules: "initial", memory: "initial" };
function publicConfig(disk: typeof DiskConfig.Type): VibeBossConfig {
  const {
    commonRulesUpdatedAt: _updatedAt,
    draftRevisions: _private,
    memoryProposalFiles: _files,
    onboardingPending: _pending,
    ...config
  } = disk;
  return config;
}
const loadConfig = (paths: Paths) => loadDiskConfig(paths).pipe(Effect.map(publicConfig));

export const readConfigForSync = Effect.gen(function* () {
  const disk: typeof DiskConfig.Type = yield* loadDiskConfig(yield* resolvePaths);
  return { config: publicConfig(disk), commonRulesUpdatedAt: disk.commonRulesUpdatedAt };
});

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

const inspect = Effect.fn("VibeBoss.inspect")(function* (
  paths: Paths,
  config: VibeBossConfig,
  providers: readonly ServerProvider[],
) {
  const settings = yield* RuleTargets.readSettings;
  const targets = RuleTargets.resolve(providers, config.lead.providerInstanceId, settings);
  const includeLead = !(yield* LeadRulesBySession);
  const scanned = yield* RuleFiles.scan(
    paths,
    targets,
    (target) => renderRuleFile(config, target.id, includeLead && target.isLead, providers),
    settings?.providerInstances,
  );
  return { ...scanned, targets, includeLead };
});

export const getState = Effect.fn("VibeBoss.getState")(function* (
  providers: ReadonlyArray<ServerProvider>,
  pendingFiles: readonly string[] = [],
) {
  const paths = yield* resolvePaths;
  const config = yield* loadConfig(paths);
  const { files, targets } = yield* inspect(paths, config, providers);
  const state: VibeBossState = {
    config,
    configVersion: Versions.configVersion(config),
    targets,
    files: files.map((file) =>
      pendingFiles.includes(file.path) ? { ...file, status: "error" } : file,
    ),
    leadTargetId: targets.find((t) => t.isLead)?.id ?? null,
    previewOnly: paths.previewOnly,
    configPath: paths.configPath,
  };
  return state;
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

type Members = VibeBossConfig["members"];
export const prepareMembers = new Map<
  string,
  (before: Members, next: Members) => Effect.Effect<Members, VibeBossError>
>();
export const persistConfig = Effect.fn("VibeBoss.persistConfig")(function* (
  config: VibeBossConfig,
  options: {
    ruleSource?: Versions.RuleSource;
    revision?: string;
    memoryChange?: MemoryHistory.Change;
    sync?: MemoryHistory.PendingSync;
    preserveOnboardingPending?: boolean;
    beforeRename?: Versions.BeforeRename;
  } = {},
) {
  const paths = yield* resolvePaths;
  const disk: typeof DiskConfig.Type = yield* loadDiskConfig(paths);
  const { draftRevisions = initialRevisions, ...before } = disk;
  const prepare = prepareMembers.get(paths.dir);
  if (prepare && !sameMembers(before.members, config.members))
    config = { ...config, members: yield* prepare(before.members, config.members) };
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
    before.commonRules !== config.commonRules ||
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
  const commonRulesUpdatedAt =
    (before.commonRules ?? "") === (config.commonRules ?? "")
      ? disk.commonRulesUpdatedAt
      : DateTime.formatIso(yield* DateTime.now);
  const save = writeConfig(
    paths.configPath,
    {
      ...config,
      ...(commonRulesUpdatedAt ? { commonRulesUpdatedAt } : {}),
      ...(keepPending ? { onboardingPending: true as const } : {}),
      ...(Object.hasOwn(disk, "memoryProposalFiles")
        ? { memoryProposalFiles: disk.memoryProposalFiles }
        : {}),
      draftRevisions: {
        rules: rulesChanged ? (options.revision ?? NodeCrypto.randomUUID()) : draftRevisions.rules,
        memory: revision,
      },
    },
    options.beforeRename,
  );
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

/** All callers hold the rules lock. An imported file is eligible for replacement only after its original text is saved. */
export const syncRuleFiles = Effect.fn("VibeBoss.syncRuleFiles")(function* (
  providers: readonly ServerProvider[],
  allowPartial: boolean,
  overwrite?: OverwriteFileInput,
) {
  const paths = yield* resolvePaths;
  const disk = yield* loadDiskConfig(paths);
  let config = publicConfig(disk);
  if (overwrite && Versions.configVersion(config) !== overwrite.expectedVersion)
    return yield* Versions.error("规则已更新，请刷新后再决定是否覆盖。");
  const scanned = yield* inspect(paths, config, providers);
  const imported = new Map<string, string>();
  if (!overwrite) {
    const managed = new Set(
      scanned.files.filter((f) => scanned.known[f.fileId]).map((f) => f.targetId),
    );
    for (const entry of scanned.files) {
      const id = entry.targetId;
      if (
        Object.hasOwn(config.perAgent, id) ||
        managed.has(id) ||
        imported.has(id) ||
        !entry.exists ||
        entry.status === "error" ||
        entry.current.startsWith(GENERATED_MARKER)
      )
        continue;
      imported.set(id, entry.current);
      scanned.known[entry.fileId] = entry.fileVersion;
    }
  }
  if (imported.size) {
    const perAgent = { ...disk.perAgent, ...Object.fromEntries(imported) };
    yield* writeConfig(paths.configPath, { ...disk, perAgent });
    config = { ...config, perAgent };
    scanned.files = scanned.files.map((entry) => {
      if (!imported.has(entry.targetId)) return entry;
      const generated = renderRuleFile(
        config,
        entry.targetId,
        scanned.includeLead && entry.isLead,
        providers,
      );
      return {
        ...entry,
        generated,
        inSync: entry.current === generated,
        status:
          entry.status === "error"
            ? "error"
            : entry.exists && scanned.known[entry.fileId] !== entry.fileVersion
              ? "external"
              : "outdated",
      };
    });
  }
  const result = yield* RuleFiles.write(paths, scanned, allowPartial, overwrite);
  return { ...result, config, fileCount: scanned.files.length };
});

export const syncRules = Effect.fn("VibeBoss.syncRules")(function* (
  providers: readonly ServerProvider[],
  overwrite?: OverwriteFileInput,
) {
  const { backups, pendingFiles, externalFiles } = yield* syncRuleFiles(providers, true, overwrite);
  const state = yield* getState(providers, pendingFiles);
  return { state, backups, pendingFiles, externalFiles } satisfies RulesWriteResult;
});

/** The caller holds the rules lock from checking expectedVersion through the final file write. */
export const saveConfig = Effect.fn("VibeBoss.saveConfig")(function* (
  config: VibeBossConfig,
  providers: ReadonlyArray<ServerProvider>,
  options: { readonly preserveOnboardingPending?: boolean; readonly settingsOnly?: boolean } = {},
) {
  yield* persistConfig(config, {
    ruleSource: { kind: "manual" },
    memoryChange: { author: "user", source: "" },
    ...(options.preserveOnboardingPending === true ? { preserveOnboardingPending: true } : {}),
  });
  if (!options.settingsOnly) return yield* syncRules(providers);
  const state = yield* getState(providers);
  return { state, backups: [], pendingFiles: [], externalFiles: [] } satisfies RulesWriteResult;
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
