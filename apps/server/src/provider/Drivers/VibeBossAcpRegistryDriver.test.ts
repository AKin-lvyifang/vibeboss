import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import { acpCliPresetConfig } from "@t3tools/shared/vendorCliInstall";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ModelManifest from "../ModelManifest.ts";
import * as Gate from "../ProviderInstallationGate.ts";
import * as Runner from "../providerMaintenanceRunner.ts";
import * as Registry from "../ProviderRegistry.ts";
import { withAcpMaintenance } from "./VibeBossAcpMaintenance.ts";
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
const healthyDeepSeek = Effect.updateService(AcpRegistrySupport.AcpRegistryCatalog, (catalog) => ({
  ...catalog,
  resolve: () =>
    Effect.succeed({
      distribution: "local" as const,
      spawn: {
        command: process.execPath,
        args: [
          "-e",
          `
              if(process.argv.includes("--version")) console.log("0.4.0");
              else require("node:readline").createInterface({input:process.stdin}).on("line", line=>{
                const {id}=JSON.parse(line);
                console.log(JSON.stringify({jsonrpc:"2.0",id,result:{protocolVersion:1,agentCapabilities:{},authMethods:[]}}));
              });
            `,
          "--",
          "--version",
        ],
        env: {},
      },
    }),
}));
const dshArgs = ["--profile", "acp"];

it.layer(driverLayer, { excludeTestServices: true })("VibeBoss ACP driver", (it) => {
  it.effect(
    "does not start a second Doubao ACP process for initial or manual sign-in discovery",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const script = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const launches: string[] = [];
        const create = (name: string, commandPath: string) =>
          VibeBossAcpRegistryDriver.create({
            instanceId: ProviderInstanceId.make(name),
            displayName: undefined,
            enabled: true,
            environment: [],
            config: decode({ source: "local", commandPath, commandArgs: ["acp", "serve"] }),
          });
        const methods = (instance: ProviderInstance) =>
          instance.auth!.subscribe("owner").pipe(
            Stream.filter((state) => state.methods !== undefined),
            Stream.map((state) => state.methods!.map((method) => method.id)),
            Stream.runHead,
            Effect.map((result) => (result._tag === "Some" ? result.value : undefined)),
          );
        yield* Effect.gen(function* () {
          const doubao = yield* create(
            "doubao",
            "%LOCALAPPDATA%/doubao_cli/app/current/doubao.exe",
          );
          const other = yield* create("other", "traecli");
          assert.deepEqual(yield* methods(doubao), []);
          assert.deepEqual(yield* methods(other), ["browser"]);
          yield* doubao.auth!.refreshMethods!;
          assert.deepEqual(yield* methods(doubao), []);
          assert.deepEqual(launches, ["traecli"]);
        }).pipe(
          // Keep the independent health check parked so every launch is a sign-in query.
          Effect.updateService(ProviderHost.ProviderHost, (host) => ({
            ...host,
            awaitServerReady: Effect.never,
          })),
          Effect.updateService(AcpRegistrySupport.AcpRegistryCatalog, (catalog) => ({
            ...catalog,
            inspect: (config) =>
              Effect.succeed({
                status: "ready",
                agentId: config.commandPath,
                version: null,
                distribution: "local",
              }),
            resolve: (config) =>
              Effect.sync(() => {
                launches.push(config.commandPath);
                return {
                  distribution: "local" as const,
                  spawn: {
                    command: process.execPath,
                    args: [script],
                    env: { T3_ACP_AUTH_METHOD_ID: "browser" },
                  },
                };
              }),
          })),
        );
      }),
  );

  it.effect.each([
    { source: "registry", agentId: "gemini", commandPath: "" },
    { source: "local", agentId: "", commandPath: "/tools/gemini" },
  ] as const)("stops a Gemini login prompt before it reaches the ACP parser ($source)", (config) =>
    Effect.gen(function* () {
      const agent = `
        if (!process.env.NO_BROWSER) process.exit(1);
        require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
          const { id, method } = JSON.parse(line);
          if (method === "initialize") {
            const result = { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: "oauth-personal", name: "Google" }] };
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
          } else if (method === "session/new") {
            process.stdout.write("\\x1b[2JPlease visit the following URL to authorize the application:\\n\\n");
          }
        });
      `;
      const instance = yield* VibeBossAcpRegistryDriver.create({
        instanceId,
        displayName: undefined,
        enabled: true,
        environment: [],
        config: decode(config),
      }).pipe(
        Effect.updateService(AcpRegistrySupport.AcpRegistryCatalog, (catalog) => ({
          ...catalog,
          inspect: () =>
            Effect.succeed({
              status: "ready",
              agentId: "gemini",
              version: null,
              distribution: "npx",
            }),
          refreshIndex: () => Effect.succeed(false),
          resolve: () =>
            Effect.succeed({
              distribution: "npx",
              spawn: { command: process.execPath, args: ["-e", agent], env: {} },
            }),
        })),
      );
      const checked = yield* instance.snapshot.streamChanges.pipe(
        Stream.filter((row) => row.status === "warning"),
        Stream.runHead,
      );
      assert.equal(checked._tag === "Some" && checked.value.auth.status, "unauthenticated");
      const methods = yield* instance.auth!.subscribe("owner").pipe(
        Stream.filter((state) => state.methods !== undefined),
        Stream.runHead,
      );
      assert.equal(methods._tag === "Some" && methods.value.methods?.[0]?.id, "oauth-personal");
    }),
  );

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
      }).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(SpawnExecutableResolution, () => undefined),
      ),
  );

  it.effect.each(["darwin", "win32"] as const)(
    "uses the instance PATH for the first dsh check and a manual refresh on %s",
    (platform) =>
      Effect.gen(function* () {
        const paths: Array<string | undefined> = [];
        const provider = yield* VibeBossAcpRegistryDriver.create({
          instanceId,
          displayName: undefined,
          enabled: true,
          environment: [
            { name: platform === "win32" ? "Path" : "PATH", value: "only-here", sensitive: false },
          ],
          config: decode({ source: "local", commandPath: "dsh", commandArgs: dshArgs }),
        }).pipe(
          Effect.updateService(AcpRegistrySupport.AcpRegistryCatalog, (catalog) => ({
            ...catalog,
            resolve: (config, cwd, env) => {
              return catalog.resolve(config, cwd, env).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (config.commandArgs[0] === "--version") paths.push(env?.PATH);
                  }),
                ),
              );
            },
          })),
          healthyDeepSeek,
        );
        yield* provider.snapshot.streamChanges.pipe(
          Stream.filter((row) => row.installed),
          Stream.runHead,
        );
        assert.isTrue((yield* provider.snapshot.refresh).installed);
        assert.deepEqual(paths, ["only-here", "only-here"]);
      }).pipe(Effect.provideService(HostProcess.Platform, platform)),
  );

  it.effect.each(["/custom/bin/dsh", "dsh"])(
    "keeps %s pending without blocking snapshot reads while startup validation is stalled",
    (commandPath) =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        const checking = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const instance = yield* local({ commandPath, commandArgs: dshArgs }).pipe(
          Effect.updateService(ProviderHost.ProviderHost, (host) => ({
            ...host,
            awaitServerReady: Deferred.await(ready),
          })),
          Effect.updateService(AcpRegistrySupport.AcpRegistryCatalog, (catalog) => ({
            ...catalog,
            resolve: (config, cwd, env) =>
              config.commandArgs[0] === "--version"
                ? Deferred.succeed(checking, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.andThen(
                      Effect.succeed({
                        distribution: "local" as const,
                        spawn: {
                          command: process.execPath,
                          args: ["-e", "process.exit(0)"],
                          env: {},
                        },
                      }),
                    ),
                  )
                : catalog.resolve(config, cwd, env),
          })),
        );
        const initial = yield* instance.snapshot.getSnapshot.pipe(
          Effect.forkScoped({ startImmediately: true }),
        );
        assert.isFalse(yield* Deferred.isDone(checking));
        const placeholder = yield* Fiber.join(initial);
        assert.equal(placeholder.status, "warning");
        assert.isFalse(placeholder.installed);
        const result = yield* instance.snapshot.streamChanges.pipe(
          Stream.filter((s) => s.status === "error"),
          Stream.runHead,
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* Deferred.succeed(ready, undefined);
        yield* Deferred.await(checking);
        assert.equal((yield* instance.snapshot.getSnapshot).status, "warning");
        yield* Deferred.succeed(release, undefined);
        const done = yield* Fiber.join(result);
        assert.isTrue(done._tag === "Some" && done.value.setup?.canInstall);
      }).pipe(Effect.provideService(HostProcess.Platform, "darwin")),
  );

  it.effect.each(["/custom/bin/dsh", "C:\\Users\\me\\dsh.cmd"])(
    "preserves a working custom path %s",
    (commandPath) =>
      Effect.gen(function* () {
        const instance = yield* local({ commandPath, commandArgs: dshArgs }).pipe(healthyDeepSeek);
        const snapshot = yield* instance.snapshot.refresh;
        assert.equal(snapshot.installed, true);
        assert.equal(snapshot.setup?.canInstall, false);
      }).pipe(
        Effect.provideService(
          HostProcess.Platform,
          commandPath.startsWith("/") ? "darwin" : "win32",
        ),
      ),
  );

  it.effect.each(["dsh", "/custom/bin/dsh", "C:\\Users\\me\\dsh.cmd"])(
    "offers repair when %s exists but exits before the ACP handshake",
    (commandPath) =>
      Effect.gen(function* () {
        const instance = yield* local({
          ...acpCliPresetConfig("deepseek", "darwin"),
          commandPath,
        }).pipe(
          Effect.updateService(AcpRegistrySupport.AcpRegistryCatalog, (catalog) => ({
            ...catalog,
            resolve: () =>
              Effect.succeed({
                distribution: "local" as const,
                spawn: { command: process.execPath, args: ["-e", "process.exit(0)"], env: {} },
              }),
          })),
        );
        const snapshot = yield* instance.snapshot.refresh;
        assert.equal(snapshot.installed, false);
        assert.equal(snapshot.setup?.canInstall, true);
      }).pipe(
        Effect.provideService(
          HostProcess.Platform,
          commandPath.startsWith("C:") ? "win32" : "darwin",
        ),
      ),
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
        healthyDeepSeek,
        Effect.provideService(SpawnExecutableResolution, () => undefined),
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

it.effect("keeps naming the installation while its files are being replaced", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { config } = yield* makeAdapter("success");
    const agent = (yield* fs.makeTempDirectoryScoped()) + "/agent";
    yield* fs.writeFileString(agent, "", { mode: 0o755 });
    const { snapshot } = yield* local({ ...config, commandPath: agent });
    // Only the version check has run; no session has resolved the installation yet.
    const installationId = (yield* snapshot.refresh).versionAdvisory?.installationId;
    assert.isDefined(installationId);
    yield* fs.remove(agent);
    const replaced = yield* snapshot.resolveMaintenance({ fresh: true });
    assert.isUndefined(replaced.managedUpdate);
    assert.equal(replaced.commandPath, installationId);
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

const testRunner = Effect.fn("test.makeUpdateRunner")(function* (
  instances: ReadonlyArray<ProviderInstance>,
  trackQueued?: ProviderInstanceId,
) {
  const queued = yield* Deferred.make<void>();
  const refresh = Effect.forEach(instances, (item) => item.snapshot.refresh);
  let rows: ReadonlyArray<ServerProvider> = yield* refresh;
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
      }).pipe(
        Effect.tap(() =>
          state?.status === "queued" && trackQueued && instanceIds.includes(trackQueued)
            ? Deferred.succeed(queued, undefined).pipe(Effect.asVoid)
            : Effect.void,
        ),
      ),
  });
  const runner = yield* Runner.make().pipe(
    Effect.provideService(Registry.ProviderRegistry, registry),
  );
  return {
    runner,
    queued,
    get rows() {
      return rows;
    },
  };
});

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
      const harness = yield* testRunner(instances);
      const { runner, rows } = harness;
      const id = rows[0]?.versionAdvisory?.installationId;
      assert.isString(id);
      assert.equal(rows[1]?.versionAdvisory?.installationId, id);
      assert.notEqual(rows[2]?.versionAdvisory?.installationId, id);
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
      assert.equal(harness.rows[1]?.updateState?.status, "running");
      assert.isUndefined(harness.rows[2]?.updateState);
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

const npmPackages = {
  workbuddy: "@tencent-ai/codebuddy-code",
  deepseek: "@deepseek-ai/dsh",
  "qoder-cn": "@qodercn-ai/qoderclicn",
};
const makeNpmAgents = Effect.fn("test.makeNpmAgents")(function* (
  latest: string | null,
  global = true,
  nodeRange?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const prefix = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const bin = path.join(prefix, "bin");
  yield* fs.makeDirectory(bin);
  const env = { HOME: prefix, PATH: bin };
  yield* fs.writeFileString(
    path.join(bin, "npm"),
    `#!${process.execPath}
    const fs=require("node:fs");
    const [action,flag,option,prefix,...args]=process.argv.slice(2);
    const latest=${JSON.stringify(latest)};
    // Real npm omits packages whose releases all reject the running Node.
    const unsupported=${JSON.stringify(nodeRange === ">=999.0.0")};
    if (action==="pack" && unsupported && process.argv.includes(process.env.HOME)) {
      console.log(process.argv.at(-1).replace(/^@/,"").replace("/","-").replace("@latest","-"+latest+".tgz"));
      process.exit(0);
    }
    if (flag!=="-g" || option!=="--prefix" || prefix!==process.env.HOME) process.exit(2);
    if (!latest) process.exit(2);
    if (action==="outdated" && unsupported) console.log("{}");
    else if (action==="ls") console.log(JSON.stringify({dependencies:Object.fromEntries(args.slice(3).map(key=>[key,{version:"1.0.0"}]))}));
    else if (action==="outdated") console.log(JSON.stringify(Object.fromEntries(args.slice(1).map(key=>[key,{latest}]))));
    else if(action==="install"){
      const name=args.at(-1).replace(/@latest$/,"");
      const file=prefix+"/lib/node_modules/"+name+"/package.json";
      fs.writeFileSync(file, JSON.stringify({...JSON.parse(fs.readFileSync(file)),version:latest}));
    }else process.exit(2);
  `,
    { mode: 0o755 },
  );
  yield* fs.symlink(process.execPath, path.join(bin, "node"));
  const create = Effect.fn("test.createNpm")(function* (key: keyof typeof npmPackages) {
    const name = npmPackages[key];
    const config = acpCliPresetConfig(key, "darwin");
    const dir = path.join(prefix, global ? "lib" : "project", "node_modules", name);
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(
      path.join(dir, "package.json"),
      JSON.stringify({
        name,
        version: "1.0.0",
        bin: { [config.commandPath]: "cli.js" },
        ...(nodeRange ? { engines: { node: nodeRange } } : {}),
      }),
    );
    yield* fs.writeFileString(path.join(dir, "cli.js"), "", { mode: 0o755 });
    yield* fs.symlink(path.join(dir, "cli.js"), path.join(bin, config.commandPath));
    return yield* local(config, ProviderInstanceId.make(key)).pipe(
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(HostProcess.HomeDirectory, prefix),
    );
  });
  return {
    workbuddy: yield* create("workbuddy"),
    deepseek: yield* create("deepseek").pipe(healthyDeepSeek),
    "qoder-cn": yield* create("qoder-cn"),
  };
});

const updates = [
  { latest: "1.1.0", status: "behind_latest" },
  { latest: "1.0.0", status: "current" },
  { latest: null, status: "unknown" },
  { latest: "1.1.0", status: "manual" },
] as const;

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "local ACP installations with POSIX symlinks",
  () => {
    it.live.each(updates)(
      "recognizes only global npm WorkBuddy, DeepSeek and Qoder CN installations ($status)",
      ({ latest, status }) =>
        Effect.gen(function* () {
          const agents = yield* makeNpmAgents(latest, status !== "manual");
          for (const key of ["workbuddy", "deepseek", "qoder-cn"] as const) {
            const { snapshot } = agents[key];
            const row = yield* snapshot.refresh;
            const caps = yield* snapshot.resolveMaintenance();
            if (status === "manual") {
              assert.isUndefined(row.versionAdvisory);
              assert.isNull(caps.update);
              continue;
            }
            assert.equal(row.installedVersion, "1.0.0");
            assert.equal(row.version, "1.0.0");
            assert.equal(row.versionAdvisory?.status, status);
            assert.equal(row.versionAdvisory?.latestVersion, latest);
            assert.equal(caps.update?.executable, "npm");
            assert.equal(caps.update?.args.at(-1), npmPackages[key] + "@latest");
          }
        }).pipe(Effect.provide(driverLayer)),
    );

    it.live.each([
      { latest: "1.1.0", nodeRange: ">=999.0.0", status: "behind_latest" },
      { latest: "1.0.0", nodeRange: ">=999.0.0", status: "current" },
      { latest: "1.0.0", nodeRange: ">=1.0.0", status: "current" },
    ] as const)(
      "reports releases npm outdated omits for the running Node ($latest, $nodeRange)",
      ({ latest, nodeRange, status }) =>
        Effect.gen(function* () {
          const { deepseek } = yield* makeNpmAgents(latest, true, nodeRange);
          const row = yield* deepseek.snapshot.refresh;
          assert.equal(row.installedVersion, "1.0.0");
          assert.equal(row.versionAdvisory?.status, status);
          assert.equal(row.versionAdvisory?.latestVersion, latest);
        }).pipe(Effect.provide(driverLayer)),
    );

    it.live.each(updates)(
      "checks native WorkBuddy and public stable TRAE ($status)",
      ({ latest, status }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
          const bin = path.join(home, ".local/bin");
          yield* fs.makeDirectory(bin, { recursive: true });
          const state = path.join(home, ".local/share/traecli");
          const release = path.join(state, "releases/1.0.0-macos-aarch64");
          yield* fs.makeDirectory(release, { recursive: true });
          yield* fs.symlink(release, path.join(state, "current"));
          yield* fs.writeFileString(path.join(state, "current_version"), "1.0.0\n");
          yield* fs.writeFileString(
            path.join(release, "trae-installation.json"),
            JSON.stringify({
              channel: "public",
              release_channel: status === "manual" ? "alpha" : "stable",
            }),
          );
          yield* fs.writeFileString(path.join(release, "traex"), "", { mode: 0o755 });
          yield* fs.symlink(path.join(state, "current/traex"), path.join(bin, "traecli"));
          yield* fs.writeFileString(
            path.join(home, "codebuddy"),
            "#!/bin/sh\necho '1.0.0 (CodeBuddy)'\n",
            { mode: 0o755 },
          );
          if (status !== "manual") {
            const versionDir = path.join(home, ".local/share/codebuddy/versions/1.0.0");
            yield* fs.makeDirectory(versionDir, { recursive: true });
            yield* fs.copyFile(path.join(home, "codebuddy"), path.join(versionDir, "codebuddy"));
            yield* fs.symlink(path.join(versionDir, "codebuddy"), path.join(bin, "codebuddy"));
          }
          for (const key of ["workbuddy", "trae"] as const) {
            const { snapshot } = yield* local(acpCliPresetConfig(key, "darwin")).pipe(
              Effect.provideService(HostProcess.Environment, {
                HOME: home,
                PATH: bin + ":" + home,
              }),
              Effect.provideService(HostProcess.HomeDirectory, home),
              Effect.provideService(
                HttpClient.HttpClient,
                HttpClient.make((request) => {
                  assert.include(
                    request.url,
                    key === "trae"
                      ? "/v2/public/stable/latest.json"
                      : "/codebuddy-code/releases/latest",
                  );
                  const response = !latest
                    ? new Response(null, { status: 503 })
                    : key === "trae"
                      ? Response.json({
                          product: "traecli",
                          channel: "public",
                          release_channel: "stable",
                          version: latest,
                        })
                      : new Response(latest + "\n");
                  return Effect.succeed(HttpClientResponse.fromWeb(request, response));
                }),
              ),
            );
            const row = yield* snapshot.refresh;
            const caps = yield* snapshot.resolveMaintenance();
            if (status === "manual") {
              assert.isUndefined(row.versionAdvisory);
              assert.isNull(caps.update);
              continue;
            }
            assert.equal(row.installedVersion, "1.0.0");
            assert.equal(row.versionAdvisory?.status, status);
            assert.equal(row.versionAdvisory?.latestVersion, latest);
            assert.deepEqual(caps.update?.args, ["update"]);
            assert.equal(
              caps.update?.executable,
              path.join(bin, key === "trae" ? "traecli" : "codebuddy"),
            );
          }
        }).pipe(Effect.provide(driverLayer)),
    );

    it.live(
      "serializes npm writes without sharing progress or waiting for the other package's session",
      () =>
        Effect.gen(function* () {
          const { workbuddy, deepseek } = yield* makeNpmAgents("1.1.0");
          const cb = yield* workbuddy.snapshot.resolveMaintenance();
          const dsh = yield* deepseek.snapshot.resolveMaintenance();
          assert.isString(cb.installationId);
          assert.isString(dsh.installationId);
          assert.notEqual(cb.installationId, dsh.installationId);
          assert.equal(cb.update?.lockKey, dsh.update?.lockKey);
          assert.notDeepEqual(Gate.installingIdentity(cb), Gate.installingIdentity(dsh));
          const gate = yield* Gate.ProviderInstallationGate;
          const requestIdleRelease = yield* Deferred.make<void>();
          const closed = yield* Deferred.make<void>();
          yield* gate.execute(workbuddy.instanceId, Effect.void, {
            scope: yield* Scope.fork(yield* Effect.scope),
            requestIdleRelease,
            closed,
          });
          const installing = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const node = yield* ChildProcessSpawner.ChildProcessSpawner;
          const writes: string[] = [];
          const spawner = ChildProcessSpawner.make((command) =>
            Effect.gen(function* () {
              if (command._tag === "StandardCommand" && command.args[0] === "install") {
                writes.push(String(command.args.at(-1)));
                if (writes.length === 1) {
                  yield* Deferred.succeed(installing, undefined);
                  yield* Deferred.await(release);
                }
              }
              return yield* node.spawn(command);
            }),
          );
          const harness = yield* testRunner([workbuddy, deepseek], workbuddy.instanceId).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          );
          const update = (agent: ProviderInstance) =>
            harness.runner
              .updateProvider({ provider: agent.driverKind, instanceId: agent.instanceId })
              .pipe(Effect.forkScoped);
          const first = yield* update(deepseek);
          yield* Deferred.await(installing);
          assert.isFalse(yield* Deferred.isDone(requestIdleRelease));
          assert.isUndefined(harness.rows.at(0)?.updateState);
          assert.equal(harness.rows[1]?.updateState?.status, "running");
          yield* Deferred.succeed(closed, undefined);
          const second = yield* update(workbuddy);
          yield* Deferred.await(harness.queued);
          assert.equal(harness.rows[0]?.updateState?.status, "queued");
          assert.deepEqual(writes, ["@deepseek-ai/dsh@latest"]);
          yield* Deferred.succeed(release, undefined);
          const firstResult = yield* Fiber.join(first);
          const secondResult = yield* Fiber.join(second);
          assert.equal(firstResult.providers[1]?.updateState?.status, "succeeded");
          assert.equal(secondResult.providers[0]?.updateState?.status, "succeeded");
          assert.deepEqual(writes, [
            "@deepseek-ai/dsh@latest",
            "@tencent-ai/codebuddy-code@latest",
          ]);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(driverLayer, Registry.layerEmpty, Gate.layer, ModelManifest.layerTest),
          ),
        ),
    );

    it.effect("uses the actual Windows TRAE executable for new and missing legacy launchers", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const state = path.join(home, "TraeCLI");
        const release = path.join(state, "releases/1.0.0-windows-x86_64");
        const bin = path.join(home, "Programs/TraeCLI/bin");
        yield* fs.makeDirectory(release, { recursive: true });
        yield* fs.makeDirectory(path.dirname(bin), { recursive: true });
        yield* fs.symlink(release, path.join(state, "current"));
        yield* fs.symlink(path.join(state, "current"), bin);
        yield* fs.writeFileString(path.join(state, "current_version"), "1.0.0");
        yield* fs.writeFileString(
          path.join(release, "trae-installation.json"),
          JSON.stringify({ channel: "public", release_channel: "stable" }),
        );
        yield* fs.writeFileString(path.join(release, "traex.exe"), "");
        const config = acpCliPresetConfig("trae", "win32");
        const legacy = "%LOCALAPPDATA%/Programs/TraeCLI/bin/traecli.exe";
        const create = (commandPath: string) =>
          local({ ...config, commandPath }).pipe(
            Effect.provideService(HostProcess.Platform, "win32"),
            Effect.provideService(HostProcess.Environment, { LOCALAPPDATA: home }),
            Effect.provideService(SpawnExecutableResolution, (command) => command),
          );
        const provider = yield* create(config.commandPath);
        const saved = yield* create(legacy);
        const caps = yield* provider.snapshot.resolveMaintenance();
        assert.equal(caps.update?.executable, path.join(bin, "traex.exe"));
        assert.equal(
          (yield* saved.snapshot.resolveMaintenance()).installationId,
          caps.installationId,
        );
        yield* fs.writeFileString(path.join(bin, "traecli.exe"), "");
        const custom = yield* create(legacy);
        assert.isNull((yield* custom.snapshot.resolveMaintenance()).update);
      }).pipe(Effect.provide(driverLayer)),
    );
  },
);
