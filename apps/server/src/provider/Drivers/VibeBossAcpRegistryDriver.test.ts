import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { VibeBossAcpRegistryDriver } from "./VibeBossAcpRegistryDriver.ts";

const driverLayer = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  AcpRegistrySupport.layerFromHost.pipe(
    Layer.provide(Layer.succeed(SpawnExecutableResolution, () => "/fixture/no-such-agent")),
  ),
).pipe(
  Layer.provideMerge(TestProviderHost.layer({ runBackgroundWork: false })),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("unexpected network request")),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const decode = Schema.decodeSync(AcpRegistrySettings);
const instanceId = ProviderInstanceId.make("local-provider");
const dshArgs = ["--profile", "acp"];

it.layer(driverLayer, { excludeTestServices: true })("VibeBoss ACP driver", (it) => {
  it.effect.each([
    {
      platform: "darwin",
      commandPath: "~/.local/bin/traecli",
      commandArgs: ["acp", "serve"],
      expected: true,
    },
    { platform: "darwin", commandPath: "codebuddy", commandArgs: ["--acp"], expected: true },
    {
      platform: "win32",
      commandPath: "%LOCALAPPDATA%/Programs/TraeCLI/bin/traecli.exe",
      commandArgs: ["acp", "serve"],
      expected: true,
    },
    {
      platform: "win32",
      commandPath: "~/AppData/Local/codebuddy/bin/codebuddy.exe",
      commandArgs: ["--acp"],
      expected: true,
    },
    { platform: "win32", commandPath: "dsh", commandArgs: dshArgs, expected: true },
    { platform: "darwin", commandPath: "/custom/dsh", commandArgs: dshArgs, expected: false },
    { platform: "darwin", commandPath: "dsh", commandArgs: ["web"], expected: false },
  ] as const)(
    "advertises installation only for preset $commandPath $commandArgs on $platform",
    ({ platform, commandPath, commandArgs, expected }) =>
      Effect.gen(function* () {
        const provider = yield* VibeBossAcpRegistryDriver.create({
          instanceId,
          displayName: undefined,
          enabled: true,
          environment: [],
          config: decode({ source: "local", commandPath, commandArgs }),
        });
        assert.strictEqual((yield* provider.snapshot.getSnapshot).setup?.canInstall, expected);
      }).pipe(Effect.provideService(HostProcess.Platform, platform)),
  );

  it.effect.each([
    { code: 401, expected: "unauthenticated" },
    { code: 503, expected: "unknown" },
    { code: 200, expected: "authenticated" },
  ] as const)(
    "verifies the saved dsh key against the models endpoint (HTTP $code)",
    ({ code, expected }) =>
      Effect.gen(function* () {
        const provider = yield* VibeBossAcpRegistryDriver.create({
          instanceId,
          displayName: undefined,
          enabled: true,
          environment: [{ name: "DEEPSEEK_API_KEY", value: "test-key", sensitive: true }],
          config: decode({ source: "local", commandPath: "dsh", commandArgs: dshArgs }),
        });
        const result = yield* provider.snapshot.refresh;
        assert.strictEqual(result.auth.status, expected);
        assert.strictEqual((yield* provider.snapshot.getSnapshot).auth.status, expected);
        if (code !== 200) assert.strictEqual(result.status, "warning");
        assert.notInclude(JSON.stringify(result), "test-key");
      }).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            assert.strictEqual(request.url, "https://api.deepseek.com/models");
            assert.strictEqual(request.headers.authorization, "Bearer test-key");
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({ object: "list", data: [{ id: "fixture" }] }, { status: code }),
              ),
            );
          }),
        ),
      ),
  );
});
