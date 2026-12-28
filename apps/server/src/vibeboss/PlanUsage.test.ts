import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { planUsageAgent } from "@t3tools/contracts/vibebossPlanUsage";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { makeLocalFileTracer, makeTraceSink } from "@t3tools/shared/observability";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import * as ServerConfig from "../config.ts";
import * as Settings from "../serverSettings.ts";
import * as PlanUsage from "./PlanUsage.ts";
import { qoderReading } from "./QoderUsage.ts";

const kimi = ProviderInstanceId.make("my-kimi");
const qwen = ProviderInstanceId.make("my-qwen");
const agent = (agentId: string): ProviderInstanceConfig => ({
  driver: ProviderDriverKind.make("acpRegistry"),
  config: { source: "registry", agentId },
});
const kimiInput = { source: "kimi-code", instanceId: kimi } as const;
const qwenInput = { source: "qwen-code", instanceId: qwen } as const;
const testLayer = Layer.mergeAll(
  NodeServices.layer,
  ServerConfig.layerTest("/test", { prefix: "plan-usage-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
  Layer.succeed(
    SecretResolver.SecretResolver,
    SecretResolver.SecretResolver.of({
      label: (provider) => Effect.succeed(provider),
      read: (references) => Effect.succeed(references.map(() => undefined)),
      invalidate: () => Effect.void,
    }),
  ),
  FetchHttpClient.layer,
  Settings.layerTest({
    providerInstances: {
      [kimi]: agent("kimi-code"),
      [qwen]: { ...agent("qwen-code"), usageAccess: "denied" },
    },
  }),
);

it.effect(
  "guards every credential read by current instance, source and opt-in, even after revocation",
  () =>
    Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const read = vi.fn(fs.readFileString);
      const fetchQuota = vi.fn<typeof fetch>(async () => Response.json({}));
      const service = yield* PlanUsage.make.pipe(
        Effect.provideService(FileSystem.FileSystem, { ...fs, readFileString: read }),
      );
      const deny = (input: typeof kimiInput | typeof qwenInput) =>
        service.getSnapshot(input).pipe(Effect.provideService(FetchHttpClient.Fetch, fetchQuota));
      expect((yield* deny(kimiInput)).status).toBe("denied");
      expect((yield* deny(qwenInput)).status).toBe("denied");
      const set = (instance: ProviderInstanceConfig) =>
        settings.updateProviderInstance({ operation: "upsert", instanceId: kimi, instance });
      yield* set({ ...agent("qwen-code"), usageAccess: "allowed" });
      expect((yield* deny(kimiInput)).status).toBe("denied");
      yield* set({ ...agent("kimi-code"), usageAccess: "allowed", enabled: false });
      expect((yield* deny(kimiInput)).status).toBe("denied");
      yield* set({ ...agent("kimi-code"), usageAccess: "denied" });
      expect((yield* deny(kimiInput)).status).toBe("denied");
      yield* set({ ...agent("qoder"), usageAccess: "allowed" });
      expect((yield* service.getSnapshot({ source: "qoder-cn", instanceId: kimi })).status).toBe(
        "denied",
      );
      yield* set({ ...agent("qoder"), usageAccess: "denied" });
      expect(
        (yield* service.getSnapshot({ source: "qoder", instanceId: kimi, fresh: true })).status,
      ).toBe("denied");
      expect(read).not.toHaveBeenCalled();
      expect(fetchQuota).not.toHaveBeenCalled();
    }).pipe(
      Effect.provideService(HostProcess.Environment, { HOME: "/unused-plan-fixture" }),
      Effect.provide(testLayer),
    ),
);

it.effect(
  "uses only matching subscription credentials, never follows redirects or exposes tokens",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const settings = yield* Settings.ServerSettingsService;
      const service = yield* PlanUsage.make;
      for (const input of [kimiInput, qwenInput]) {
        yield* settings.updateProviderInstance({
          operation: "upsert",
          instanceId: input.instanceId,
          instance: { ...agent(input.source), usageAccess: "allowed" },
        });
      }
      const root = path.join(home, ".kimi-code", "credentials");
      const qroot = path.join(home, ".qwen");
      yield* fs.makeDirectory(root, { recursive: true });
      yield* fs.makeDirectory(qroot);
      const login = path.join(root, "kimi-code.json");
      const qlogin = path.join(qroot, "subscription_credentials.json");
      const calls: string[] = [];
      const reset = "2035-01-01T00:00:00.000Z";
      const fetchQuota = vi.fn<typeof fetch>(async (url, init) => {
        const seen = new Headers(init?.headers).get("authorization");
        calls.push([String(url), seen, init?.redirect].join(" "));
        return String(url).includes("kimi.com")
          ? Response.json({
              usages: {
                limit_5h: { used_ratio: 0.21, reset_time: reset },
                limit_7d: { used_ratio: "0.45" },
                limit_month_total: { used_ratio: 0.73 },
                limit_month_code: { used_ratio: 0.16 },
              },
            })
          : Response.json({ remainingPercent: 61, resetAt: Date.parse(reset), status: "PENDING" });
      });
      const get = (input: typeof kimiInput | typeof qwenInput) =>
        service
          .getSnapshot(input)
          .pipe(
            Effect.provideService(FetchHttpClient.Fetch, fetchQuota),
            Effect.provideService(HostProcess.Environment, { HOME: home }),
            Effect.provideService(HostProcess.HomeDirectory, home),
          );
      expect((yield* get(kimiInput)).status).toBe("not_authenticated");
      yield* fs.writeFileString(
        login,
        JSON.stringify({ access_token: "synthetic-kimi", refresh_token: "synthetic-refresh" }),
      );
      yield* fs.writeFileString(
        qlogin,
        JSON.stringify({ tokens: { access_token: "synthetic-qwen" } }),
      );
      const first = yield* get(kimiInput);
      const second = yield* get(qwenInput);
      expect(first.windows.map((w) => w.usedPercent)).toEqual([21, 45, 73]);
      expect(first.windows[0]?.resetsAt).toBe(reset);
      expect(second.windows).toMatchObject([{ usedPercent: 39, resetsAt: reset }]);
      expect(second.estimatedReset).toBe(true);
      expect(calls).toEqual([
        "https://api.kimi.com/coding/v1/usages Bearer synthetic-kimi manual",
        "https://api.qwen.ai/api/v1/usage Bearer synthetic-qwen manual",
      ]);
      fetchQuota.mockResolvedValueOnce(Response.redirect("https://example.invalid/forbidden", 302));
      const redirect = yield* get(kimiInput);
      expect(redirect.status).toBe("failed");
      fetchQuota.mockResolvedValueOnce(Response.json({ message: "synthetic-kimi" }));
      const unknown = yield* get(kimiInput);
      expect(unknown.status).toBe("invalid_data");
      expect(JSON.stringify([first, second, redirect, unknown])).not.toContain("synthetic");
      const trace = {
        filePath: path.join(home, "plan.trace.ndjson"),
        maxBytes: 1024 * 1024,
        maxFiles: 1,
        batchWindowMs: 1000,
      };
      const sink = yield* makeTraceSink(trace);
      const tracer = yield* makeLocalFileTracer({ ...trace, sink });
      for (const input of [kimiInput, qwenInput]) {
        fetchQuota.mockImplementationOnce(async (_, init) => {
          throw new Error(new Headers(init?.headers).get("authorization") ?? "");
        });
        const failure = yield* get(input).pipe(
          Effect.withTracer(tracer),
          Effect.withTracerEnabled(true),
        );
        expect(failure.status).toBe("failed");
        expect(JSON.stringify(failure)).not.toContain("synthetic");
      }
      yield* sink.close();
      const written = yield* fs.readFileString(trace.filePath);
      expect(written).toContain("PlanUsage.readQuota");
      expect(written.includes("synthetic-")).toBe(false);
      yield* fs.writeFileString(
        path.join(qroot, "settings.json"),
        '// API key takes precedence over a previous subscription\n{"security":{"auth":{"selectedType":"openai"}}}',
      );
      expect((yield* get(qwenInput)).status).toBe("api_key");
      const kimiConfig = path.join(home, ".kimi-code", "config.toml");
      yield* fs.writeFileString(
        kimiConfig,
        '[providers."managed:kimi-code"]\nbase_url="https://api.kimi.com.example.invalid/coding/v1"',
      );
      expect((yield* get(kimiInput)).status).toBe("invalid_data");
      yield* fs.writeFileString(
        kimiConfig,
        '[providers."managed:kimi-code"]\nbase_url="https://api.kimi.ai/coding/v1"',
      );
      expect((yield* get(kimiInput)).status).toBe("not_authenticated");
      yield* fs.writeFileString(
        kimiConfig,
        '[providers."managed:kimi-code"]\napi_key="synthetic-paygo"',
      );
      expect((yield* get(kimiInput)).status).toBe("api_key");
      yield* fs.remove(kimiConfig);
      const expired = JSON.stringify({ access_token: "synthetic-expired", expires_at: 1 });
      yield* fs.writeFileString(login, expired);
      yield* TestClock.setTime(2000);
      expect((yield* get(kimiInput)).status).toBe("expired");
      expect(yield* fs.readFileString(login)).toBe(expired);
      yield* settings.updateProviderInstance({
        operation: "upsert",
        instanceId: kimi,
        instance: { ...agent("kimi-code"), usageAccess: "denied" },
      });
      expect((yield* get(kimiInput)).status).toBe("denied");
      expect(fetchQuota).toHaveBeenCalledTimes(6);
    }).pipe(Effect.provide(testLayer)),
);

it("only recognizes the official directory entry and exact China preset", () => {
  const china = { source: "local", commandPath: "qodercn", commandArgs: ["--acp"] };
  const local = (config: unknown) => planUsageAgent({ ...agent("qoder"), config });
  expect(planUsageAgent(agent("qoder"))).toBe("qoder");
  expect(planUsageAgent(agent("qoder-cn"))).toBeUndefined();
  expect(local(china)).toBe("qoder-cn");
  expect(local({ ...china, commandArgs: ["--acp", "--other"] })).toBeUndefined();
  expect(local({ ...china, commandPath: "/tmp/qodercn" })).toBeUndefined();
});

it("keeps expiry separate from resets and never returns private SDK data or invented quota", () => {
  const result = qoderReading({
    userId: "private-user",
    expiresAt: Date.parse("2027-03-01T12:00:00.000Z"),
    userQuota: { percentage: 25 },
    addOnQuota: { total: 40, used: 10, remaining: 30, detailUrl: "https://example.test/private" },
    orgResourcePackage: { available: true, used: 150, cap: 200, remaining: 50 },
  });
  expect(result.expiresAt).toBe("2027-03-01T12:00:00.000Z");
  expect(
    result.windows.map(({ id, usedPercent, credits }) => [id, usedPercent, credits?.remaining]),
  ).toEqual([
    ["userQuota", 25, undefined],
    ["addOnQuota", 25, 30],
    ["orgResourcePackage", 75, 50],
  ]);
  expect(JSON.stringify(result)).not.toMatch(/private|resetsAt/);

  expect(qoderReading({ userQuota: { percentage: 101 } }).status).toBe("invalid_data");

  expect(qoderReading({ userQuota: { remaining: 10 } }).status).toBe("invalid_data");
});

it("does not treat missing account data as a cacheable answer about the subscription", () => {
  const session = { total_credits: 10, model_usage: {} };
  for (const info of [
    null,
    {},
    { session },
    { session, userType: "free" },
    { session, orgResourcePackage: { available: false } },
    { userQuota: { total: 0, remaining: 0, used: 0 } },
  ])
    expect(qoderReading(info)).toEqual({ status: "invalid_data", windows: [] });
  expect(
    qoderReading({ userQuota: { total: 100, used: 100, remaining: 0 } }).windows[0]?.usedPercent,
  ).toBe(100);
});
