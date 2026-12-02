// @effect-diagnostics nodeBuiltinImport:off - stable SHA-256 identifiers and atomic file names.
import * as DateTime from "effect/DateTime";
import * as NodeCrypto from "node:crypto";
import {
  type GuideStart,
  type RulesRestore,
  type ServerProvider,
  ThreadId,
  MessageId,
  CommandId,
  VibeBossMember,
  type VibeBossConfig,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import * as Managed from "../project/ManagedProjectFolders.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Intake from "../orchestration-v2/ThreadMessageIntake.ts";
import { resolveRuntimeMode } from "../mcp/delegatedTaskModes.ts";
import * as Rules from "./VibeBoss.ts";
import * as Versions from "./RulesVersions.ts";

import { GUIDE_FIRST, PREFIX, isGuide } from "./TastePrompts.ts";
export const guideFile = Effect.fn("RulesGuide.file")(function* (id: string) {
  const paths = yield* Rules.resolvePaths;
  return (yield* Path.Path).join(
    paths.dir,
    "rules-guide",
    NodeCrypto.createHash("sha256").update(id).digest("hex") + ".json",
  );
});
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
export const DraftFields = Schema.Struct({
  expectedVersion: Schema.NonEmptyString,
  members: Schema.Array(VibeBossMember).check(Schema.isMaxLength(100)),
  leadRules: Schema.NonEmptyString.check(Schema.isMaxLength(60000)),
});
const Draft = Schema.Struct({ ...DraftFields.fields, preview: Schema.String, at: Schema.String });
export const draft = Effect.fn("RulesGuide.draft")(function* (
  id: string,
  input: typeof DraftFields.Type,
) {
  const file = yield* guideFile(id),
    fs = yield* FileSystem.FileSystem;
  if (!isGuide(id) || !(yield* fs.exists(file)))
    return yield* Versions.error("请从规则页打开引导会话。");
  if (Versions.version(yield* Rules.readConfig()) !== input.expectedVersion)
    return yield* Versions.error("规则已更新，请重新读取并展示草稿。");
  if (
    new Set(input.members.map((m) => m.id)).size !== input.members.length ||
    new Set(input.members.map((m) => m.name)).size !== input.members.length
  )
    return yield* Versions.error("成员的名字和 ID 必须唯一。");
  const preview = [
    "成员",
    ...input.members.map(
      (m) =>
        `- ${m.name} · ${m.providerInstanceId} · ${m.model} · ${m.effort}${m.note ? " · " + m.note : ""}`,
    ),
    "",
    "主控规则",
    input.leadRules,
  ].join("\n");
  yield* Versions.atomic(
    file,
    encodeJson({ ...input, preview, at: DateTime.formatIso(yield* DateTime.now) }),
  );
  return { preview };
}, Versions.serialized);
type Messages = ReadonlyArray<{
  role: string;
  createdBy?: string;
  scheduledTaskId?: string | undefined;
  senderThreadId?: string | undefined;
  linkedSender?: unknown;
  guestMessageId?: string | undefined;
  text: string;
  createdAt: { epochMilliseconds: number };
}>;
const apply = Effect.fn("RulesGuide.apply")(function* (
  cfg: VibeBossConfig,
  input: Pick<VibeBossConfig, "leadRules" | "members">,
  providers: ReadonlyArray<ServerProvider>,
) {
  const next = { ...cfg, ...Versions.fields(input) };
  yield* Rules.persistConfig(next);
  const { pendingFiles } = yield* Rules.syncRuleFiles(providers, true);
  return { version: Versions.version(next), pendingFiles };
});
export const write = Effect.fn("RulesGuide.write")(function* (
  id: string,
  messages: Messages,
  providers: ReadonlyArray<ServerProvider>,
) {
  const fs = yield* FileSystem.FileSystem,
    file = yield* guideFile(id);
  const saved = yield* fs
    .readFileString(file)
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Draft))));
  const i = messages.findLastIndex((m) => m.role === "user");
  const user = messages[i],
    shown = messages.slice(0, i).findLast((m) => m.role === "assistant");
  if (
    !user ||
    user.createdBy !== "user" ||
    user.scheduledTaskId ||
    user.senderThreadId ||
    user.linkedSender ||
    user.guestMessageId ||
    !/^就这样[。！!\s]*$/.test(user.text.trim()) ||
    !shown?.text.includes(saved.preview) ||
    user.createdAt.epochMilliseconds < Date.parse(saved.at)
  )
    return yield* Versions.error("请先展示当前草稿，等用户确认。");
  const cfg = yield* Rules.readConfig();
  if (
    Versions.version(cfg) !== saved.expectedVersion &&
    Versions.version(cfg) !== Versions.version(saved)
  )
    return yield* Versions.error("规则已更新，请重新读取并展示草稿。");
  return yield* apply(cfg, saved, providers);
}, Versions.serialized);
export const restore = Effect.fn("RulesGuide.restore")(function* (
  input: typeof RulesRestore.Type,
  providers: ReadonlyArray<ServerProvider>,
) {
  const cfg = yield* Rules.readConfig(),
    item = yield* Versions.readSnapshot((yield* Rules.resolvePaths).dir, input.versionId);
  if (
    Versions.version(cfg) !== input.expectedVersion &&
    Versions.version(cfg) !== Versions.version(item)
  )
    return yield* Versions.error("规则已更新，请刷新版本记录。");
  return yield* apply(cfg, item, providers);
}, Versions.serialized);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
