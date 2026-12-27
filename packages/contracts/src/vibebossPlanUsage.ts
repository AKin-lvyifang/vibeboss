import * as Schema from "effect/Schema";
import { IsoDateTime } from "./baseSchemas.ts";
import { ProviderInstanceId, type ProviderInstanceConfig } from "./providerInstance.ts";
import { ServerProviderUsageWindow } from "./providerUsageLimits.ts";
import {
  VibeBossBailianUsageErrorCode,
  VibeBossBailianUsageStatus,
} from "./vibebossBailianUsage.ts";

const PlanAgent = Schema.Literals(["kimi-code", "qwen-code"]);
const isPlanAgent = Schema.is(PlanAgent);
export type VibeBossPlanAgent = typeof PlanAgent.Type;

export function planUsageAgent(
  instance: ProviderInstanceConfig | undefined,
): VibeBossPlanAgent | undefined {
  if (instance?.driver !== "acpRegistry" || instance.enabled === false) return undefined;
  const config = instance.config;
  if (
    !config ||
    typeof config !== "object" ||
    !("agentId" in config) ||
    ("enabled" in config && config.enabled === false) ||
    ("source" in config && config.source !== "registry")
  )
    return undefined;
  return isPlanAgent(config.agentId) ? config.agentId : undefined;
}

export const VibeBossPlanUsageInput = Schema.Union([
  Schema.Struct({
    source: Schema.Literals(["bailian", "ark"]),
    fresh: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ source: PlanAgent, instanceId: ProviderInstanceId }),
]);
export type VibeBossPlanUsageInput = typeof VibeBossPlanUsageInput.Type;

export const VibeBossPlanUsageSnapshot = Schema.Struct({
  status: Schema.Union([
    VibeBossBailianUsageStatus,
    Schema.Literals(["denied", "expired", "api_key", "invalid_data"]),
  ]),
  checkedAt: IsoDateTime,
  windows: Schema.Array(ServerProviderUsageWindow),
  errorCode: Schema.optional(VibeBossBailianUsageErrorCode),
  estimatedReset: Schema.optional(Schema.Boolean),
});
export type VibeBossPlanUsageSnapshot = typeof VibeBossPlanUsageSnapshot.Type;
