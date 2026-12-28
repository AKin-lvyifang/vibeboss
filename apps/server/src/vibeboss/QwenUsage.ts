import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { parse as parseJsonc, type ParseError } from "jsonc-parser";
import {
  isPercent,
  planEnvironment,
  planHome,
  readPlanFile,
  readPlanQuota,
  record,
  resetTime,
} from "./PlanUsageHttp.ts";

export const read = Effect.fn("QwenUsage.read")(function* (instance: ProviderInstanceConfig) {
  const path = yield* Path.Path;
  const env = yield* planEnvironment(instance);
  const home = yield* planHome(env, "QWEN_HOME", ".qwen");
  const config = yield* readPlanFile(path.join(home, "settings.json"), (text) => {
    const errors: ParseError[] = [];
    const result: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
    if (errors.length) throw new Error("Invalid Qwen settings");
    return result;
  });
  const selected = record(record(config?.security).auth).selectedType;
  const hasKey = instance.environment?.some(({ name }) =>
    ["BAILIAN_TOKEN_PLAN_API_KEY", "DASHSCOPE_API_KEY", "OPENAI_API_KEY"].includes(name),
  );
  if (selected === "qwen-oauth") return yield* Effect.fail("not_authenticated" as const);
  if (selected !== "qwen-subscription" && (selected || hasKey)) {
    return yield* Effect.fail("api_key" as const);
  }
  const login = yield* readPlanFile(path.join(home, "subscription_credentials.json"));
  const tokens = record(login?.tokens);
  if (!tokens.access_token) return yield* Effect.fail("not_authenticated" as const);
  if (
    typeof tokens.access_token !== "string" ||
    (login?.baseUrl !== undefined && login.baseUrl !== "https://auth.qwen.ai") ||
    (login?.clientId !== undefined && login.clientId !== "qwen-code-cli")
  ) {
    return yield* Effect.fail("invalid_data" as const);
  }
  const now = yield* Clock.currentTimeMillis;
  if (typeof tokens.expiresAt === "number" && tokens.expiresAt <= now) {
    return yield* Effect.fail("expired" as const);
  }
  const data = yield* readPlanQuota("qwen", tokens.access_token);
  const remaining = record(data.lowCredits).zeroCredits === true ? 0 : data.remainingPercent;
  if (!isPercent(remaining)) return yield* Effect.fail("invalid_data" as const);
  const window: ServerProviderUsageWindow = {
    id: "qwen_weekly",
    kind: "weekly",
    label: "Weekly",
    usedPercent: 100 - remaining,
    ...resetTime(data.resetAt),
  };
  return { windows: [window], estimatedReset: data.status === "PENDING" };
});
