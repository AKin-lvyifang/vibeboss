import * as Schema from "effect/Schema";
import { IsoDateTime } from "./baseSchemas.ts";
import { ProviderInstanceId, type ProviderInstanceConfig } from "./providerInstance.ts";
import { ServerProviderUsageWindow } from "./providerUsageLimits.ts";
import {
  VibeBossBailianUsageErrorCode,
  VibeBossBailianUsageStatus,
} from "./vibebossBailianUsage.ts";

const PlanAgent = Schema.Literals(["kimi-code", "qwen-code", "qoder", "qoder-cn"]);
export const planAgentName = (source: VibeBossPlanAgent) =>
  ({
    "kimi-code": "Kimi Code",
    "qwen-code": "Qwen Code",
    qoder: "Qoder",
    "qoder-cn": "Qoder CN",
  })[source];
export type VibeBossPlanAgent = typeof PlanAgent.Type;

export function planUsageAgent(
  instance: ProviderInstanceConfig | undefined,
): VibeBossPlanAgent | undefined {
  if (instance?.driver !== "acpRegistry" || instance.enabled === false) return undefined;
  const config = instance.config;
  if (!config || typeof config !== "object" || ("enabled" in config && config.enabled === false))
    return undefined;
  if ("source" in config && config.source === "local") {
    return "commandPath" in config &&
      config.commandPath === "qodercn" &&
      "commandArgs" in config &&
      Array.isArray(config.commandArgs) &&
      config.commandArgs.length === 1 &&
      config.commandArgs[0] === "--acp"
      ? "qoder-cn"
      : undefined;
  }
  if (("source" in config && config.source !== "registry") || !("agentId" in config))
    return undefined;
  const id = config.agentId;
  return id === "kimi-code" || id === "qwen-code" || id === "qoder" ? id : undefined;
}

export const VibeBossPlanUsageInput = Schema.Union([
  Schema.Struct({
    source: Schema.Literals(["bailian", "ark"]),
    fresh: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    source: PlanAgent,
    instanceId: ProviderInstanceId,
    fresh: Schema.optional(Schema.Boolean),
  }),
]);
export type VibeBossPlanUsageInput = typeof VibeBossPlanUsageInput.Type;

export const VibeBossPlanUsageSnapshot = Schema.Struct({
  status: Schema.Union([
    VibeBossBailianUsageStatus,
    Schema.Literals([
      "denied",
      "expired",
      "api_key",
      "invalid_data",
      "update_cli",
      "invalid_token",
    ]),
  ]),
  checkedAt: IsoDateTime,
  windows: Schema.Array(
    Schema.Struct({
      ...ServerProviderUsageWindow.fields,
      credits: Schema.optional(Schema.Struct({ used: Schema.Finite, remaining: Schema.Finite })),
    }),
  ),
  expiresAt: Schema.optional(IsoDateTime),
  errorCode: Schema.optional(VibeBossBailianUsageErrorCode),
  estimatedReset: Schema.optional(Schema.Boolean),
});
export type VibeBossPlanUsageSnapshot = typeof VibeBossPlanUsageSnapshot.Type;
