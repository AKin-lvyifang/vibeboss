import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { VibeBossError, type RuleTarget } from "@t3tools/contracts/vibeboss";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Settings from "../serverSettings.ts";

// Only verified global files belong here. The other targets still have a declaration of their own.
const fileLabels = {
  claude: "Claude",
  codex: "Codex",
  agy: "Antigravity",
  hermes: "Hermes",
};
export type FileTargetId = keyof typeof fileLabels;
export function isFileTarget(target: RuleTarget): target is RuleTarget & { id: FileTargetId } {
  return Object.hasOwn(fileLabels, target.id);
}

const acpTargets = new Map<string, readonly [string, string]>([
  ["hermes", ["hermes", "Hermes"]],
  ["hermes-agent", ["hermes", "Hermes"]],
  ["cxb", ["cxb", "程小帮"]],
  ["dsh", ["deepseek", "DeepSeek Harness"]],
  ["doubao", ["doubao", "Doubao Work"]],
  ["traecli", ["trae", "TRAE CLI"]],
  ["traex", ["trae", "TRAE CLI"]],
  ["codebuddy", ["workbuddy", "WorkBuddy"]],
  ["qoder", ["qoder", "Qoder"]],
  ["qodercn", ["qoder-cn", "Qoder CN"]],
  ["qwen", ["qwen-code", "Qwen Code"]],
  ["qwen-code", ["qwen-code", "Qwen Code"]],
  ["kimi", ["kimi-code", "Kimi Code"]],
  ["kimi-code", ["kimi-code", "Kimi Code"]],
  ["opencode", ["opencode", "OpenCode"]],
  ["pi", ["pi", "Pi"]],
  ["fx", ["fx", "fx"]],
  ["kiro", ["kiro", "Kiro"]],
]);

function acpIdentity(config: unknown) {
  if (!config || typeof config !== "object") return undefined;
  if ("source" in config && config.source === "local") {
    if (!("commandPath" in config) || typeof config.commandPath !== "string") return undefined;
    const executable = config.commandPath.trim().split(/[\\/]/).pop() ?? "";
    return acpTargets.get(executable.replace(/\.(exe|cmd)$/i, "").toLowerCase());
  }
  return "agentId" in config && typeof config.agentId === "string"
    ? acpTargets.get(config.agentId.trim())
    : undefined;
}

function identity(provider: ServerProvider, config: unknown): readonly [string, string] {
  switch (provider.driver) {
    case "claudeAgent":
      return ["claude", fileLabels.claude];
    case "codex":
      return ["codex", fileLabels.codex];
    case "antigravity":
      return ["agy", fileLabels.agy];
    case "acpRegistry":
      return (
        acpIdentity(config) ?? [
          `acp:${provider.instanceId}`,
          provider.displayName ?? provider.instanceId,
        ]
      );
    default:
      return [
        provider.driver,
        PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.displayName ?? provider.driver,
      ];
  }
}

/** Global settings exclude project-only enablement. Snapshots alone do not carry ACP commands. */
export type RuleInstances = ServerSettings["providerInstances"];
export type RuleInstance = RuleInstances[keyof RuleInstances];
export const readSettings = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(Settings.ServerSettingsService);
  const settings = Option.isSome(service)
    ? yield* service.value.getSettings.pipe(
        Effect.mapError((cause) => new VibeBossError({ detail: "读取智能体设置失败。", cause })),
      )
    : undefined;
  return settings;
});
export const enabledRuleTargets = Effect.fn("RuleTargets.enabled")(function* (
  providers: readonly ServerProvider[],
  leadInstanceId: string,
) {
  return resolve(providers, leadInstanceId, yield* readSettings);
});
export function resolve(
  providers: readonly ServerProvider[],
  leadInstanceId: string,
  settings: ServerSettings | undefined,
) {
  const targets = new Map<string, RuleTarget>();
  for (const provider of providers) {
    const { instanceId, driver } = provider;
    if (!provider.enabled || instanceId === "devReplay" || driver === "githubCopilot") continue;
    const instance = settings?.providerInstances[instanceId];
    if (
      settings &&
      (!resolveProjectProviderInstanceEnabled(settings, null, instanceId) ||
        (instance && instance.driver !== driver))
    )
      continue;
    const [id, label] = identity(provider, instance?.config);
    const previous = targets.get(id);
    targets.set(id, {
      id,
      label: previous?.label ?? label,
      driver: previous?.driver ?? driver,
      providerInstanceIds: [...(previous?.providerInstanceIds ?? []), instanceId],
      delivery: Object.hasOwn(fileLabels, id) ? "file" : "firstMessage",
      isLead: previous?.isLead === true || instanceId === leadInstanceId,
    });
  }
  return [...targets.values()];
}
