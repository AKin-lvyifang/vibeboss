import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  RuleTarget,
  VibeBossApplyOnboardingTeamInput,
  VibeBossApplyOnboardingTeamResult,
  VibeBossConfig,
  VibeBossOnboardingInput,
  VibeBossOnboardingRole,
  VibeBossOnboardingTeam,
} from "@t3tools/contracts/vibeboss";
import * as Effect from "effect/Effect";
import * as Settings from "../serverSettings.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as RuleTargets from "./RuleTargets.ts";
import * as Versions from "./RulesVersions.ts";
import * as Rules from "./VibeBoss.ts";

const priorities = ["claude", "codex", "agy", "hermes"];

function roleFor(provider: ServerProvider, target: string | undefined): VibeBossOnboardingRole {
  switch (target) {
    case "codex":
      return "代码";
    case "agy":
      return "设计";
    case "claude":
      return "前端";
    case "hermes":
      return "调研";
    default:
      return /doubao|豆包/i.test(`${provider.instanceId} ${provider.displayName}`)
        ? "文本"
        : "调研";
  }
}

const installedProviders = Effect.fn("OnboardingTeam.installedProviders")(function* (
  input: VibeBossOnboardingInput,
) {
  const registry = yield* Providers.ProviderRegistry;
  for (const id of new Set(input.installedInstanceIds)) {
    yield* registry.refreshInstance(id);
  }
  const settings = yield* (yield* Settings.ServerSettingsService).getSettings.pipe(
    Effect.mapError(() => Versions.error("无法读取智能体配置")),
  );
  const automatic = new Set(Object.values(settings.vibebossAgentDiscovery));
  return (yield* registry.getProviders).filter(
    (p) => p.enabled && p.installed && p.instanceId !== "devReplay" && !automatic.has(p.instanceId),
  );
});

function recommend(
  providers: ReadonlyArray<ServerProvider>,
  config: VibeBossConfig,
  pending: boolean,
  targets: readonly RuleTarget[],
): VibeBossOnboardingTeam {
  const targetOf = (p: ServerProvider) =>
    targets.find((target) => target.providerInstanceIds.includes(p.instanceId))?.id;
  const lead = priorities
    .map((target) => providers.find((p) => targetOf(p) === target))
    .find(Boolean);
  return {
    configVersion: Versions.configVersion(config),
    status: !pending ? "unchanged" : lead ? "ready" : "needsLead",
    leadInstanceId: pending ? (lead?.instanceId ?? null) : config.lead.providerInstanceId || null,
    providers: providers.map((provider) => ({
      instanceId: provider.instanceId,
      canLead: priorities.includes(targetOf(provider) ?? ""),
      role: roleFor(provider, targetOf(provider)),
      model:
        provider.models.find((m) => m.isDefault)?.slug ??
        provider.models.find((m) => !m.isLegacy)?.slug ??
        "",
    })),
  };
}

export const getOnboardingTeam = Effect.fn("OnboardingTeam.getOnboardingTeam")(function* (
  input: VibeBossOnboardingInput,
) {
  const providers = yield* installedProviders(input);
  const { config, pending } = yield* Rules.readOnboardingConfig();
  return recommend(
    providers,
    config,
    pending,
    yield* RuleTargets.enabledRuleTargets(providers, config.lead.providerInstanceId),
  );
});

function result(
  config: VibeBossConfig,
  status: VibeBossApplyOnboardingTeamResult["status"],
  pendingFiles: readonly string[] = [],
): VibeBossApplyOnboardingTeamResult {
  return {
    status,
    configVersion: Versions.configVersion(config),
    leadInstanceId: config.lead.providerInstanceId || null,
    pendingFiles,
  };
}

const sync = Effect.fn("OnboardingTeam.sync")(
  function* (config: VibeBossConfig, providers: readonly ServerProvider[]) {
    const { pendingFiles, targets } = yield* Rules.syncRuleFiles(providers, true);
    if (pendingFiles.length > 0) {
      return result(
        config,
        pendingFiles.length === targets.filter(RuleTargets.isFileTarget).length
          ? "syncFailed"
          : "partial",
        pendingFiles,
      );
    }
    const { files } = yield* Rules.getState(providers);
    const failed = files.filter((file) => !file.inSync).map((file) => file.path);
    if (!files.some((file) => file.isLead && file.inSync))
      return result(config, "syncFailed", failed);
    return result(config, failed.length ? "partial" : "success", failed);
  },
  (effect, config) => Effect.orElseSucceed(effect, () => result(config, "syncFailed")),
);

const apply = Effect.fn("OnboardingTeam.apply")(function* (
  input: VibeBossApplyOnboardingTeamInput,
  providers: readonly ServerProvider[],
) {
  const { config, pending } = yield* Rules.readOnboardingConfig();
  if (Versions.configVersion(config) !== input.expectedVersion) return result(config, "conflict");
  const team = recommend(
    providers,
    config,
    pending,
    yield* RuleTargets.enabledRuleTargets(providers, config.lead.providerInstanceId),
  );
  if (input.mode === "retry") {
    if (!team.providers.some((p) => p.canLead && p.instanceId === config.lead.providerInstanceId))
      return result(config, "needsLead");
    return yield* sync(config, providers);
  }
  if (!pending) return result(config, "unchanged");
  const lead = input.mode === "skip" ? team.leadInstanceId : input.leadInstanceId;
  if (!lead || !team.providers.some((p) => p.canLead && p.instanceId === lead))
    return result(config, "needsLead");
  const selected =
    input.mode === "skip" ? team.providers.filter((p) => p.instanceId !== lead) : input.members;
  const members = [];
  const assigned = new Set([lead]);
  for (const { instanceId, role } of selected) {
    const provider = team.providers.find((p) => p.instanceId === instanceId);
    if (!provider || assigned.has(instanceId))
      return yield* Versions.error("成员不可用或重复，请刷新团队后重新选择。");
    assigned.add(instanceId);
    members.push({
      id: instanceId,
      name: instanceId,
      providerInstanceId: instanceId,
      model: provider.model,
      effort: "",
      note: role,
    });
  }
  const next = { ...config, lead: { providerInstanceId: lead, note: "引导编排" }, members };
  yield* Rules.persistConfig(next, { ruleSource: { kind: "manual" } });
  return yield* sync(next, providers);
}, Versions.serialized);

export const applyOnboardingTeam = Effect.fn("OnboardingTeam.applyOnboardingTeam")(function* (
  input: VibeBossApplyOnboardingTeamInput,
) {
  const providers = yield* installedProviders(input.mode === "retry" ? {} : input);
  return yield* apply(input, providers);
});
