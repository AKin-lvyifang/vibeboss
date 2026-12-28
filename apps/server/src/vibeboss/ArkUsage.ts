import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { VibeBossPlanUsageSnapshot } from "@t3tools/contracts/vibebossPlanUsage";
import * as Effect from "effect/Effect";
import {
  planHost,
  resolvePlanLaunch,
  runPlanProcess,
  type BailianProcessOutcome,
} from "./BailianUsage.ts";
import { makeCachedPlan } from "./PlanUsageCache.ts";
import { isPercent, record, resetTime } from "./PlanUsageHttp.ts";

const args = ["usage", "plan", "--product", "coding-plan", "--format", "json"] as const;
const launch = Effect.flatMap(planHost, (host) => resolvePlanLaunch(host, "arkcli", args));
export const installed = Effect.map(launch, (result) => result.kind === "ready");

type Status = VibeBossPlanUsageSnapshot["status"];
function failure(text: string): Status {
  if (/\bunknown command\s+\\?["']?(?:usage|plan)\b/iu.test(text)) return "update_cli";
  if (/expired|过期/iu.test(text)) return "expired";
  if (
    /not configured|not logged in|auth login|unauthenticated|unauthorized|login required|未登录/iu.test(
      text,
    )
  )
    return "not_authenticated";
  if (/timeout|timed out|deadline exceeded|超时/iu.test(text)) return "timeout";
  return "failed";
}

function parse(result: BailianProcessOutcome): Status | ServerProviderUsageWindow[] {
  if (result.killed || result.errorCode === "ETIMEDOUT") return "timeout";
  if (result.errorCode === "ENOENT") return "not_installed";
  if (result.exitCode !== 0) return failure(result.stderr + result.stdout);
  let raw: unknown;
  try {
    raw = JSON.parse(result.stdout);
  } catch {
    return "invalid_data";
  }
  const payload = record(raw);
  if (payload.ok === false) return failure(result.stdout);
  if (!Array.isArray(payload.items)) return "invalid_data";
  const item = payload.items.map(record).find((row) => row.product === "coding-plan");
  if (!item) return "invalid_data";
  if (typeof item.error === "string" && item.error) return failure(item.error);
  if (item.subscribed === false) return "no_data";
  if (item.subscribed !== true || !Array.isArray(item.periods)) return "invalid_data";
  const windows: ServerProviderUsageWindow[] = [];
  for (const rawPeriod of item.periods) {
    const { label: kind, percent, reset_at: reset } = record(rawPeriod);
    if (kind !== "session" && kind !== "weekly" && kind !== "monthly") continue;
    if (!isPercent(percent) || windows.some((w) => w.kind === kind)) return "invalid_data";
    const time = resetTime(reset);
    if (reset !== undefined && (typeof reset !== "string" || !time.resetsAt)) return "invalid_data";
    windows.push({
      id: "ark_" + kind,
      kind,
      label: kind === "session" ? "5h" : kind,
      usedPercent: percent,
      ...time,
    });
  }
  return windows.length ? windows : "invalid_data";
}

export const make = makeCachedPlan(
  Effect.gen(function* () {
    const resolution = yield* launch;
    if (resolution.kind !== "ready") return { status: resolution.kind, windows: [] };
    const host = yield* planHost;
    const result = parse(yield* runPlanProcess(host, resolution.launch));
    return typeof result === "string"
      ? { status: result, windows: [] }
      : { status: "ok" as const, windows: result };
  }).pipe(Effect.withTracerEnabled(false)),
);
