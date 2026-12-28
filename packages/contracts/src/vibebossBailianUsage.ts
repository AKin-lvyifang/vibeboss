import * as Schema from "effect/Schema";

import { IsoDateTime } from "./baseSchemas.ts";

export const VibeBossBailianUsageInput = Schema.Struct({
  fresh: Schema.optional(Schema.Boolean),
});
export type VibeBossBailianUsageInput = typeof VibeBossBailianUsageInput.Type;

export const VibeBossBailianUsageStatus = Schema.Literals([
  "ok",
  "no_data",
  "not_installed",
  "not_authenticated",
  "timeout",
  "failed",
]);
export type VibeBossBailianUsageStatus = typeof VibeBossBailianUsageStatus.Type;

export const VibeBossBailianUsageErrorCode = Schema.Literals([
  "invalid_json",
  "invalid_payload",
  "unsupported_shim",
  "node_unavailable",
  "cli_error",
  "network_error",
  "timeout",
  "unknown",
]);
export type VibeBossBailianUsageErrorCode = typeof VibeBossBailianUsageErrorCode.Type;

export const VibeBossBailianUsageSnapshot = Schema.Struct({
  status: VibeBossBailianUsageStatus,
  checkedAt: IsoDateTime,
  usedPercent: Schema.optional(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  resetsAt: Schema.optional(IsoDateTime),
  errorCode: Schema.optional(VibeBossBailianUsageErrorCode),
});
export type VibeBossBailianUsageSnapshot = typeof VibeBossBailianUsageSnapshot.Type;
