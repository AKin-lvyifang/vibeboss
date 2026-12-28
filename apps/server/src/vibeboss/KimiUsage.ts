import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { parse as parseToml } from "smol-toml";
import {
  isPercent,
  planEnvironment,
  planHome,
  readPlanFile,
  readPlanQuota,
  record,
  resetTime,
} from "./PlanUsageHttp.ts";

const limits = [
  ["limit_5h", "session", "5h"],
  ["limit_7d", "weekly", "Weekly"],
  ["limit_month_total", "monthly", "Monthly"],
] as const;

export const read = Effect.fn("KimiUsage.read")(function* (instance: ProviderInstanceConfig) {
  const path = yield* Path.Path;
  const env = yield* planEnvironment(instance);
  const home = yield* planHome(env, "KIMI_CODE_HOME", ".kimi-code");
  const config = yield* readPlanFile(path.join(home, "config.toml"), parseToml);
  const model =
    typeof config?.default_model === "string"
      ? record(config.models)[config.default_model]
      : undefined;
  const provider = record(model).provider;
  const active = record(
    record(config?.providers)[typeof provider === "string" ? provider : "managed:kimi-code"],
  );
  if (active.api_key || active.api_key_env || (provider && provider !== "managed:kimi-code")) {
    return yield* Effect.fail("api_key" as const);
  }
  const base = env("KIMI_CODE_BASE_URL") ?? active.base_url ?? "https://api.kimi.com/coding/v1";
  const url = typeof base === "string" ? base.replace(/\/+$/, "") : "";
  const auth =
    env("KIMI_CODE_OAUTH_HOST") ?? env("KIMI_OAUTH_HOST") ?? record(active.oauth).oauth_host;
  if (
    (auth && auth !== "https://auth.kimi.com") ||
    (url !== "https://api.kimi.com/coding/v1" && url !== "https://api.kimi.ai/coding/v1")
  ) {
    return yield* Effect.fail("invalid_data" as const);
  }
  // Kimi scopes non-default credentials by the OAuth host and API base URL (resolveKimiCodeOAuthKey).
  const global = url === "https://api.kimi.ai/coding/v1";
  const credential = global ? "kimi-code-env-d44abaad1d85681f" : "kimi-code";
  const key = record(active.oauth).key;
  if (key && key !== "oauth/" + credential) return yield* Effect.fail("invalid_data" as const);
  const login = yield* readPlanFile(path.join(home, "credentials", credential + ".json"));
  if (!login?.access_token) return yield* Effect.fail("not_authenticated" as const);
  if (typeof login.access_token !== "string") return yield* Effect.fail("invalid_data" as const);
  const now = yield* Clock.currentTimeMillis;
  if (
    typeof login.expires_at === "number" &&
    login.expires_at > 0 &&
    login.expires_at * 1000 <= now
  ) {
    return yield* Effect.fail("expired" as const);
  }
  const site = global ? "kimiGlobal" : "kimi";
  const data = yield* readPlanQuota(site, login.access_token);
  const usages = record(data.usages);
  const windows: ServerProviderUsageWindow[] = [];
  for (const [id, kind, label] of limits) {
    const entry = record(usages[id]);
    const value = entry.used_ratio;
    const ratio = typeof value === "string" && value.trim() ? Number(value) : value;
    if (typeof ratio !== "number" || !isPercent(ratio * 100)) continue;
    windows.push({ id, kind, label, usedPercent: ratio * 100, ...resetTime(entry.reset_time) });
  }
  if (!windows.length) return yield* Effect.fail("invalid_data" as const);
  return { windows };
});
