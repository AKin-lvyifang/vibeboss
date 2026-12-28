import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

export const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const planEnvironment = Effect.fn("PlanUsage.environment")(function* (
  instance: ProviderInstanceConfig,
) {
  const host = yield* HostProcess.Environment;
  const windows = (yield* HostProcess.Platform) === "win32";
  return (key: string) => {
    const variable = instance.environment?.findLast(
      (item) => (windows ? item.name.toUpperCase() : item.name) === key,
    );
    if (!variable) return host[key];
    return typeof variable.value === "string" ? variable.value : null;
  };
});

export const planHome = Effect.fn("PlanUsage.home")(function* (
  env: (key: string) => string | null | undefined,
  key: string,
  directory: string,
) {
  const path = yield* Path.Path;
  const home = env("HOME") ?? (yield* HostProcess.HomeDirectory);
  const override = env(key);
  if (override === null) return yield* Effect.fail("invalid_data" as const);
  const root = override?.startsWith("~/")
    ? path.join(home, override.slice(2))
    : override || path.join(home, directory);
  if (!path.isAbsolute(root)) return yield* Effect.fail("invalid_data" as const);
  return root;
});

export const readPlanFile = Effect.fn("PlanUsage.readFile")(function* (
  file: string,
  parse: (text: string) => unknown = JSON.parse,
) {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs
    .readFileString(file)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound" ? Effect.undefined : Effect.fail("failed" as const),
      ),
    );
  if (raw === undefined) return undefined;
  return yield* Effect.try({ try: () => record(parse(raw)), catch: () => "invalid_data" as const });
});

const endpoints = {
  kimi: "https://api.kimi.com/coding/v1/usages",
  kimiGlobal: "https://api.kimi.ai/coding/v1/usages",
  qwen: "https://api.qwen.ai/api/v1/usage",
};

export const readPlanQuota = Effect.fn("PlanUsage.readQuota")(function* (
  site: keyof typeof endpoints,
  token: string,
) {
  const http = yield* HttpClient.HttpClient;
  const request = HttpClientRequest.get(endpoints[site]).pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.bearerToken(token),
  );
  const response = yield* http.execute(request).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    // The HTTP span records transport errors before mapError, including any echoed credentials.
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(() => "failed" as const),
  );
  if (response.status === 401) return yield* Effect.fail("expired" as const);
  if (response.status !== 200) return yield* Effect.fail("failed" as const);
  return yield* response.json.pipe(
    Effect.map(record),
    Effect.mapError(() => "invalid_data" as const),
  );
});

export function resetTime(value: unknown) {
  const millis = typeof value === "string" ? Date.parse(value) : value;
  return typeof millis === "number" && millis > 0 && millis <= 8_640_000_000_000_000
    ? { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(millis)) }
    : {};
}

export const isPercent = Schema.is(
  Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
);
