import { withAcpMaintenance } from "./VibeBossAcpMaintenance.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Gate from "../ProviderInstallationGate.ts";
import * as ModelManifest from "../ModelManifest.ts";
import * as Registry from "../ProviderRegistry.ts";
import * as Runner from "../providerMaintenanceRunner.ts";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { VibeBossAcpRegistryDriver } from "./VibeBossAcpRegistryDriver.ts";

const driverLayer = Layer.mergeAll(
  IdAllocator.layer,
  ProviderLatestVersions.layer,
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

const local = (config: Partial<AcpRegistrySettings>, id = instanceId) =>
  VibeBossAcpRegistryDriver.create({
    instanceId: id,
    enabled: true,
    environment: [],
    displayName: undefined,
    config: decode({ source: "local", commandPath: process.execPath, ...config }),
  });

it.effect.each([
  { platform: "darwin", latest: "2.1.0", status: "behind_latest" },
  { platform: "darwin", latest: "2.0.0", status: "current" },
  { platform: "darwin", latest: null, status: "unknown" },
  { platform: "win32", latest: "2.1.0", status: "behind_latest" },
] as const)(
  "compares the Doubao manifest with the registry on $platform ($status)",
  ({ platform, latest, status }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const windows = platform === "win32";
      const data = path.join(home, windows ? "AppData/Local" : "Library/Application Support");
      const directory = path.join(data, "doubao_cli/app/current");
      const entrypoint = windows ? "doubao.exe" : "doubao";
      yield* fs.makeDirectory(directory, { recursive: true });
      const binary = path.join(directory, entrypoint);
      yield* fs.writeFileString(binary, "", { mode: 0o755 });
      const write = (value: string) =>
        fs.writeFileString(
          path.join(directory, "manifest.json"),
          JSON.stringify({
            schema_version: 1,
            version: value,
            target: `${platform}-arm64`,
            entrypoint,
          }),
        );
      yield* write("2.0.0");
      const config = { commandPath: binary, commandArgs: ["acp", "serve"] };
      const create = (commandPath: string) =>
        local({ ...config, commandPath }).pipe(
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(SpawnExecutableResolution, (command) => command),
          Effect.provideService(HostProcess.Architecture, "arm64"),
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Environment, { HOME: home, LOCALAPPDATA: data }),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              assert.include(decodeURIComponent(request.url), "@bytedance/doubao-cli/latest");
              return Effect.succeed(
                HttpClientResponse.fromWeb(request, Response.json({ version: latest })),
              );
            }),
          ),
        );
      const provider = yield* create(binary);
      const { snapshot } = provider;
      const result = yield* snapshot.refresh;
      assert.equal(result.versionAdvisory?.status, status);
      assert.equal(result.versionAdvisory?.latestVersion, latest);
      assert.equal(result.version, "2.0.0");
      assert.isTrue(provider.orchestrationAdapter.requiresInstallationWhileRunning);
      assert.isTrue((yield* snapshot.resolveMaintenance()).managedUpdate?.waitForSessions);
      const id = result.versionAdvisory?.installationId;
      assert.match(id ?? "", /^[0-9a-f]{64}$/);
      yield* write("2.1.0");
      assert.equal((yield* snapshot.refresh).installedVersion, "2.1.0");
      assert.equal((yield* snapshot.getSnapshot).versionAdvisory?.installationId, id);
      const foreign = path.join(home, entrypoint);
      yield* fs.writeFileString(foreign, "", { mode: 0o755 });
      const custom = yield* create(foreign);
      assert.isUndefined((yield* custom.snapshot.resolveMaintenance()).managedUpdate);
      assert.isUndefined((yield* custom.snapshot.refresh).versionAdvisory);
    }).pipe(Effect.provide(driverLayer)),
);

const makeAdapter = Effect.fn("test.makeLocalAdapter")(function* (mode: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped();
  const script = path.join(directory, "adapter.cjs");
  const history = path.join(directory, "history");
  yield* fs.writeFileString(history, "");
  yield* fs.writeFileString(
    script,
    `
    const fs = require("node:fs");
    const [mode, history, literal, action] = process.argv.slice(2);
    if (literal !== "space $HOME & *" || process.argv.length !== 6) process.exit(2);
    const calls = fs.readFileSync(history, "utf8");
    fs.appendFileSync(history, action + " ");
    if (action === "update") {
      if (mode === "fail") { console.error("Installation is read-only"); process.exit(1); }
      process.exit(0);
    }
    if (action !== "check" || mode === "error") process.exit(3);
    const currentVersion = mode === "current" || (calls.includes("update") && mode !== "unchanged") ? "1.1.0" : "1.0.0";
    if (mode === "malformed") console.log("extra line");
    console.log(JSON.stringify({currentVersion,latestVersion: mode === "offline" ? null : "1.1.0"}));
    if (mode === "oversized") console.log(" ".repeat(100000));
  `,
  );
  const config = {
    maintenanceCommand: [process.execPath, script, mode, history, "space $HOME & *"],
  } as const;
  return { config, calls: fs.readFileString(history) };
});

it.live.each([
  ["current", "current"],
  ["offline", "unknown"],
  ["error", "unknown"],
  ["malformed", "unknown"],
  ["oversized", "unknown"],
  ["success", "behind_latest"],
] as const)("checks local adapter output: %s", ([mode, status]) =>
  Effect.gen(function* () {
    const { config, calls } = yield* makeAdapter(mode);
    const { snapshot } = yield* local(config);
    const changes = yield* snapshot.streamChanges.pipe(
      Stream.filter((row) => row.versionAdvisory !== undefined),
      Stream.runHead,
      Effect.forkScoped({ startImmediately: true }),
    );
    const row = yield* snapshot.refresh;
    assert.equal(row.versionAdvisory?.status, status);
    assert.equal((yield* snapshot.getSnapshot).versionAdvisory?.status, status);
    const first = yield* Fiber.join(changes);
    assert.equal(first._tag === "Some" && first.value.versionAdvisory?.status, status);
    assert.equal(
      row.installedVersion,
      mode === "current" ? "1.1.0" : mode === "offline" || mode === "success" ? "1.0.0" : null,
    );
    assert.equal(yield* calls, "check ");
  }).pipe(Effect.provide(driverLayer)),
);

it.effect("never checks disabled, unrecognized or capabilities-only installations", () =>
  Effect.gen(function* () {
    const { config, calls } = yield* makeAdapter("success");
    const settings = yield* TestProviderHost.TestProviderHostSettings;
    for (const entry of [
      { capabilitiesCommand: config.maintenanceCommand },
      { ...config, commandPath: "/missing/agent" },
      { maintenanceCommand: ["/missing/adapter"] as const },
    ]) {
      const { snapshot } = yield* local(entry);
      assert.isUndefined((yield* snapshot.resolveMaintenance()).managedUpdate);
      assert.isUndefined((yield* snapshot.refresh).versionAdvisory);
    }
    yield* settings.set({ ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false });
    const { snapshot } = yield* local(config);
    assert.equal((yield* snapshot.refresh).versionAdvisory?.status, "unknown");
    const capabilities = yield* snapshot.resolveMaintenance({ fresh: true });
    assert.isNull(yield* capabilities.lookupLatestVersion!);
    assert.equal(yield* calls, "");
  }).pipe(Effect.provide(driverLayer)),
);

it.effect("bounds stalled adapter checks", () =>
  Effect.gen(function* () {
    let started = false;
    const spawner = ChildProcessSpawner.make(() => {
      started = true;
      return Effect.never;
    });
    const { snapshot } = yield* local({ maintenanceCommand: [process.execPath] }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const capabilities = yield* snapshot.resolveMaintenance();
    const checking = yield* capabilities.lookupLatestVersion!.pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* TestClock.adjust("10 seconds");
    assert.isTrue(started);
    assert.isNull(yield* Fiber.join(checking));
  }).pipe(Effect.provide(driverLayer)),
);

it.live.each(["success", "fail", "unchanged", "offline"] as const)(
  "protects shared ACP sessions and verifies updates: %s",
  (mode) =>
    Effect.gen(function* () {
      const { config, calls } = yield* makeAdapter(mode);
      const second = ProviderInstanceId.make("second");
      const other = ProviderInstanceId.make("other");
      const primary = yield* local(config);
      const sibling = yield* local(config, second);
      assert.isTrue(sibling.orchestrationAdapter.requiresInstallationWhileRunning);
      const separate = yield* local((yield* makeAdapter("success")).config, other);
      const instances = [primary, sibling, separate];
      const refresh = Effect.forEach(instances, (item) => item.snapshot.refresh);
      let rows: ReadonlyArray<ServerProvider> = yield* refresh;
      const id = rows[0]?.versionAdvisory?.installationId;
      assert.isString(id);
      assert.equal(rows[1]?.versionAdvisory?.installationId, id);
      assert.notEqual(rows[2]?.versionAdvisory?.installationId, id);
      const registry = Registry.ProviderRegistry.of({
        ...(yield* Registry.ProviderRegistry),
        getProviders: Effect.sync(() => rows),
        getProviderMaintenanceCapabilitiesForInstance: (id, _driver, options) =>
          instances.find((item) => item.instanceId === id)!.snapshot.resolveMaintenance(options),
        refreshInstance: () => refresh,
        refreshAfterUpdate: () =>
          refresh.pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                rows = result;
              }),
            ),
          ),
        setProviderMaintenanceActionState: ({ instanceIds, state }) =>
          Effect.sync(() => {
            rows = rows.map((row) => {
              if (!instanceIds.includes(row.instanceId)) return row;
              const { updateState: _previous, ...rest } = row;
              return state ? { ...rest, updateState: state } : rest;
            });
            return rows;
          }),
      });
      const runner = yield* Runner.make().pipe(
        Effect.provideService(Registry.ProviderRegistry, registry),
      );
      const gate = yield* Gate.ProviderInstallationGate;
      const requestIdleRelease = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const scope = yield* Scope.fork(yield* Effect.scope);
      yield* gate.execute(second, Effect.void, { scope, requestIdleRelease, closed });
      const update = (id: typeof instanceId) =>
        runner.updateProvider({ provider: primary.driverKind, instanceId: id });
      if (mode === "offline") {
        const { providers } = yield* update(instanceId);
        assert.equal(providers[0]?.updateState?.status, "failed");
        assert.notInclude(yield* calls, "update");
        return;
      }
      const pending = yield* update(instanceId).pipe(Effect.forkScoped);
      yield* Deferred.await(requestIdleRelease);
      assert.notInclude(yield* calls, "update");
      assert.equal(rows[1]?.updateState?.status, "running");
      assert.isUndefined(rows[2]?.updateState);
      const duplicate = yield* update(second).pipe(Effect.flip);
      assert.include(duplicate.reason, "already running");
      yield* Deferred.succeed(closed, undefined);
      const { providers } = yield* Fiber.join(pending);
      assert.equal(providers[0]?.updateState?.status, mode === "success" ? "succeeded" : "failed");
      if (mode === "fail")
        assert.include(providers[0]?.updateState?.message ?? "", "Installation is read-only");
      if (mode === "success") {
        assert.equal(providers[1]?.installedVersion, "1.1.0");
        assert.equal(providers[1]?.versionAdvisory?.installationId, id);
        yield* update(second);
      }
      assert.equal((yield* calls).split("update").length, 2);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(driverLayer, Registry.layerEmpty, Gate.layer, ModelManifest.layerTest),
      ),
    ),
);

const withReportedVersion = Effect.fn("test.withReportedVersion")(function* (mode: string) {
  const instance = yield* local({});
  const { config, calls } = yield* makeAdapter(mode);
  const reported = (row: ServerProvider) => ({ ...row, installed: true, version: "handshake" });
  const raw = instance.snapshot.getSnapshot.pipe(Effect.map(reported));
  const { snapshot } = yield* withAcpMaintenance(
    { ...instance, snapshot: { ...instance.snapshot, getSnapshot: raw, refresh: raw } },
    decode({ source: "local", commandPath: process.execPath, ...config }),
    [],
  );
  return { snapshot, calls };
});

it.live("reads the snapshot immediately while a version check stalls", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const spawner = ChildProcessSpawner.make(() =>
      Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    );
    const { snapshot } = yield* withReportedVersion("success").pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const read = yield* snapshot.getSnapshot.pipe(Effect.forkScoped);
    yield* Deferred.await(started);
    const row = yield* Fiber.join(read).pipe(Effect.timeout("300 millis"));
    assert.equal(row.version, "handshake");
  }).pipe(Effect.provide(driverLayer)),
);

it.live("keeps the displayed version on check failure or when checks are disabled", () =>
  Effect.gen(function* () {
    const { snapshot, calls } = yield* withReportedVersion("error");
    const settings = yield* TestProviderHost.TestProviderHostSettings;
    for (const enabled of [true, false]) {
      yield* settings.set({ ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: enabled });
      const row = yield* snapshot.refresh;
      assert.equal(row.version, "handshake");
      assert.isNull(row.installedVersion);
      assert.equal(row.versionAdvisory?.status, "unknown");
      assert.equal(yield* calls, "check ");
    }
  }).pipe(Effect.provide(driverLayer)),
);

it.effect("publishes the background check and reuses it for an hour unless refreshed", () =>
  Effect.gen(function* () {
    const { snapshot, calls } = yield* withReportedVersion("success");
    const result = yield* snapshot.streamChanges.pipe(
      Stream.runHead,
      Effect.forkScoped({ startImmediately: true }),
    );
    const first = yield* snapshot.getSnapshot;
    assert.equal(first.version, "handshake");
    const change = yield* Fiber.join(result);
    assert.equal(change._tag === "Some" && change.value.installedVersion, "1.0.0");
    yield* TestClock.adjust("59 minutes");
    assert.equal((yield* snapshot.getSnapshot).versionAdvisory?.latestVersion, "1.1.0");
    assert.equal(yield* calls, "check ");
    yield* snapshot.refresh;
    assert.equal(yield* calls, "check check ");
    yield* TestClock.adjust("61 minutes");
    const later = yield* snapshot.streamChanges.pipe(
      Stream.runHead,
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* snapshot.getSnapshot;
    yield* Fiber.join(later);
    assert.equal(yield* calls, "check check check ");
  }).pipe(Effect.provide(driverLayer)),
);
