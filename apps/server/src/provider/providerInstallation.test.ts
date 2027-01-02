import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import * as VibeBossAcpRegistryCatalog from "./Drivers/VibeBossAcpRegistryCatalog.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../config.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderInstallation from "./providerInstallation.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import * as ProviderRegistryMock from "./testUtils/providerRegistryMock.ts";
import * as VendorCliInstallation from "./VendorCliInstallation.ts";

const instanceId = ProviderInstanceId.make("antigravity");
const driver = ProviderDriverKind.make("antigravity");
const state: ProviderInstallState = {
  driver,
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
};

function instance(kind = driver, id = instanceId): ProviderInstance {
  return {
    instanceId: id,
    driverKind: kind,
    enabled: false,
    displayName: undefined,
    continuationIdentity: { driverKind: kind, continuationKey: instanceId },
    get orchestrationAdapter(): never {
      throw new Error("Installation must not start a provider session.");
    },
    get snapshot(): never {
      throw new Error("Installation routing must not probe the provider.");
    },
    get textGeneration(): never {
      throw new Error("Installation must not generate text.");
    },
  };
}

const makeHarness = Effect.fn("providerInstallation.test.makeHarness")(function* (
  input: {
    awaitShellPath?: Effect.Effect<void>;
    instance?: ProviderInstance;
    otherInstance?: ProviderInstance;
    vendorResult?: { id: string; state: ProviderInstallState };
    actualVendor?: VendorCliInstallation.VendorCliInstallation["Service"];
    settings?: Parameters<typeof ServerSettings.layerTest>[0];
    /** The states an install passes through, whoever started it. */
    installStates?: ReadonlyArray<ProviderInstallState>;
    /** A managed Antigravity runtime is on disk. */
    managedRuntime?: boolean;
    /** A compatible `agy` resolves on PATH. */
    agyOnPath?: boolean;
    /** Operation ids the vendor service owns. */
    vendorOperations?: ReadonlyArray<string>;
    /** The vendor service's current phase. */
    vendorPhase?: ProviderInstallState["phase"] | undefined;
  } = {},
) {
  const calls: string[] = [];
  const vendorStarts: VendorCliInstallation.VendorCliInstallInput[] = [];
  const observed = yield* Deferred.make<void>();
  const refreshed = yield* Deferred.make<void>();
  let protectedPaths: ReadonlyArray<string> = [];
  const configured = input.instance ?? instance();
  const installationInfra = Layer.mergeAll(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-provider-install-route-test-" }),
    ModelManifest.layerTest,
    Layer.succeed(HostProcess.Environment, {}),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Installation routing tests must not make HTTP requests.")),
    ),
    NodeCrypto.layer,
  );
  const dependencies = Layer.mergeAll(
    DesktopTelemetryReceiver.layerTest({ awaitShellPath: input.awaitShellPath ?? Effect.void }),
    ServerSettings.layerTest(input.settings),
    VibeBossAcpRegistryCatalog.layer.pipe(
      Layer.provide(TestProviderHost.layer()),
      Layer.provide(installationInfra),
    ),
    Layer.effect(
      ProviderInstanceRegistry.ProviderInstanceRegistry,
      Effect.gen(function* () {
        const changes = yield* PubSub.unbounded<void>();
        return ProviderInstanceRegistry.ProviderInstanceRegistry.of({
          getInstance: (id) =>
            Effect.succeed(id === configured.instanceId ? configured : undefined),
          listInstances: Effect.succeed(
            input.otherInstance ? [configured, input.otherInstance] : [configured],
          ),
          listUnavailable: Effect.succeed([]),
          streamChanges: Stream.fromPubSub(changes),
          subscribeChanges: PubSub.subscribe(changes),
        });
      }),
    ),
    Layer.effect(
      ProviderRegistry.ProviderRegistry,
      Effect.gen(function* () {
        const registry = yield* ProviderRegistry.ProviderRegistry;
        return ProviderRegistry.ProviderRegistry.of({
          ...registry,
          refreshInstance: (id) =>
            Effect.sync(() => {
              calls.push(id === configured.instanceId ? "refresh" : "other-refresh");
              return [];
            }).pipe(Effect.tap(() => Deferred.succeed(refreshed, undefined))),
        });
      }),
    ).pipe(Layer.provide(ProviderRegistryMock.layer())),
    Layer.succeed(
      VendorCliInstallation.VendorCliInstallation,
      input.actualVendor ??
        VendorCliInstallation.VendorCliInstallation.of({
          start: (installInput) =>
            Effect.sync(() => {
              calls.push(`vendor-start:${installInput.driver}`);
              vendorStarts.push(installInput);
              return { ...state, driver: ProviderDriverKind.make(installInput.driver) };
            }),
          cancel: (vendorDriver, operationId) =>
            input.vendorOperations?.includes(operationId)
              ? Effect.sync(() => {
                  calls.push(`vendor-cancel:${vendorDriver}`);
                  return { ...state, driver: ProviderDriverKind.make(vendorDriver) };
                })
              : Effect.fail(
                  new VendorCliInstallation.VendorCliInstallationError({
                    driver: vendorDriver,
                    operation: "cancel",
                    detail: "This installation is no longer current.",
                  }),
                ),
          state: (vendorDriver) =>
            Effect.succeed({
              ...state,
              driver: ProviderDriverKind.make(vendorDriver),
              phase: input.vendorPhase ?? "idle",
            }),
          changes: (vendorDriver) =>
            Stream.succeed(
              input.vendorResult?.id === vendorDriver
                ? input.vendorResult.state
                : { ...state, driver: ProviderDriverKind.make(vendorDriver) },
            ),
        }),
    ),
    Layer.effect(
      CodexInstallation.CodexInstallation,
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const base = yield* CodexInstallation.makeCodexInstallation({ baseDir: config.baseDir });
        return CodexInstallation.CodexInstallation.of({
          ...base,
          start: Effect.sync(() => {
            calls.push("codex-start");
            return { ...state, driver: ProviderDriverKind.make("codex") };
          }),
          state: Effect.succeed({ ...state, driver: ProviderDriverKind.make("codex") }),
          changes: Stream.succeed({ ...state, driver: ProviderDriverKind.make("codex") }),
        });
      }),
    ).pipe(Layer.provide(installationInfra)),
    Layer.effect(
      AntigravityInstallation.AntigravityInstallation,
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const base = yield* AntigravityInstallation.makeAntigravityInstallation({
          baseDir: config.baseDir,
          updateChecksEnabled: Effect.succeed(false),
        });
        return AntigravityInstallation.AntigravityInstallation.of({
          ...base,
          supported: true,
          start: Effect.sync(() => {
            calls.push("start");
            return { ...state, operationId: "install-1", phase: "downloading" as const };
          }),
          cancel: () =>
            Effect.sync(() => {
              calls.push("cancel");
              return state;
            }),
          state: Effect.succeed({ ...state, canRemove: input.managedRuntime ?? false }),
          resolveCompatiblePath: () =>
            Effect.succeed(
              input.agyOnPath
                ? {
                    executablePath: "/usr/local/bin/agy",
                    source: "path" as const,
                    version: "1.0.0",
                    managedVersionDirectory: null,
                  }
                : null,
            ),
          // Ends after its last state is handled, so `observed` marks the end of the service's watch.
          changes: Stream.fromIterable(input.installStates ?? [state]).pipe(
            Stream.ensuring(Deferred.succeed(observed, undefined)),
          ),
          remove: (paths) =>
            Effect.sync(() => {
              protectedPaths = paths ?? [];
              calls.push("remove");
            }),
        });
      }),
    ).pipe(Layer.provide(installationInfra)),
  );
  const context = yield* Layer.build(
    ProviderInstallation.layer.pipe(Layer.provideMerge(dependencies)),
  );
  const router = yield* Effect.service(ProviderInstallation.ProviderInstallation).pipe(
    Effect.provide(context),
  );
  return {
    settings: yield* Effect.service(ServerSettings.ServerSettingsService).pipe(
      Effect.provide(context),
    ),
    router,
    calls,
    vendorStarts,
    observed,
    refreshed,
    protectedPaths: () => protectedPaths,
  };
});

const installed = (operationId: string, phase: ProviderInstallState["phase"]) => ({
  ...state,
  operationId,
  phase,
  installedVersion: phase === "succeeded" ? "1.5.8" : null,
});

describe("provider installation routing", () => {
  const acp = ProviderDriverKind.make("acpRegistry");
  const presetId = ProviderInstanceId.make("my-agent");
  const otherId = ProviderInstanceId.make("other-agent");
  const trae = {
    source: "local",
    commandPath: "~/.local/bin/traecli",
    commandArgs: ["acp", "serve"],
  };
  const deepseek = { source: "local", commandPath: "dsh", commandArgs: ["--profile", "acp"] };

  it.effect.each([
    { ...deepseek, commandPath: "/custom/bin/my-runner" },
    { ...deepseek, commandArgs: ["web"] },
    { ...deepseek, source: "registry" },
  ])("rejects non-preset ACP installs for $commandPath $commandArgs ($source)", (config) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        instance: Object.assign(instance(acp, presetId), { enabled: true }),
        settings: { providerInstances: { [presetId]: { driver: acp, config } } },
      });
      const error = yield* Effect.flip(harness.router.start({ instanceId: presetId }));
      assert.include(error.detail, "not available");
      assert.deepEqual(harness.calls, []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["healthy", "broken", "edited during install"] as const)(
    "only switches a saved dsh path after successful repair (%s)",
    (scenario) =>
      Effect.gen(function* () {
        const saved = {
          driver: acp,
          enabled: true,
          displayName: "My agent",
          config: { ...deepseek, commandPath: "/old/bin/dsh", authMethodId: "custom" },
        };
        const healthy = scenario === "healthy";
        const configured = Object.assign(instance(acp, presetId), { enabled: true });
        Object.defineProperty(configured, "snapshot", {
          value: {
            getSnapshot: Effect.succeed({ installed: healthy, setup: { canInstall: !healthy } }),
          },
        });
        const { router, settings, vendorStarts } = yield* makeHarness({
          instance: configured,
          settings: { providerInstances: { [presetId]: saved } },
        });
        const current = settings.getSettings.pipe(Effect.map((s) => s.providerInstances[presetId]));
        yield* router.subscribe({ instanceId: presetId }).pipe(Stream.runHead);
        assert.deepEqual(yield* current, saved);
        const start = router.start({ instanceId: presetId });
        if (healthy) {
          yield* Effect.flip(start);
          assert.isEmpty(vendorStarts);
          return;
        }
        yield* start;
        assert.deepEqual(yield* current, saved);
        const request = vendorStarts[0]!;
        assert.equal(request.driver, "deepseek");
        const activate = request.deepSeekRepair!.activate;
        if (scenario === "edited during install") {
          const edited = { ...saved, config: { ...saved.config, commandPath: "/new/bin/dsh" } };
          yield* settings.updateProviderInstance({
            operation: "upsert",
            instanceId: presetId,
            instance: edited,
          });
          yield* Effect.flip(activate);
          assert.deepEqual(yield* current, edited);
          return;
        }
        yield* activate;
        assert.deepEqual(yield* current, {
          ...saved,
          config: { ...saved.config, commandPath: "dsh" },
        });
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provide(NodeServices.layer),
      ),
  );

  it.effect("uses the dsh instance PATH for the pre-install probe but not for npm", () =>
    Effect.gen(function* () {
      const directory = "/instance-only";
      const harness = yield* makeHarness({
        instance: Object.assign(instance(acp, presetId), { enabled: true }),
        settings: {
          providerInstances: {
            [presetId]: {
              driver: acp,
              config: deepseek,
              environment: [
                { name: "PATH", value: directory, sensitive: false },
                { name: "EXAMPLE_TOKEN", value: "private", sensitive: false },
              ],
            },
          },
        },
      }).pipe(
        Effect.provideService(SpawnExecutableResolution, (command, _platform, env) =>
          command === "dsh" && env.PATH === directory ? directory + "/dsh" : undefined,
        ),
      );
      yield* harness.router.start({ instanceId: presetId });
      const input = harness.vendorStarts[0]!;
      assert.equal((yield* input.resolveVersionCommand!)?.command, directory + "/dsh");
      assert.notEqual(input.env.PATH, directory);
      assert.isUndefined(input.env.EXAMPLE_TOKEN);
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.effect.each(["traex.exe", "traecli.exe"])(
    "verifies a Windows TRAE installation through traex.exe for the %s preset",
    (name) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const data = path.resolve("Local Data");
        const executable = path.join(data, "Programs/TraeCLI/bin/traex.exe");
        const config = { ...trae, commandPath: "%LOCALAPPDATA%/Programs/TraeCLI/bin/" + name };
        const harness = yield* makeHarness({
          instance: Object.assign(instance(acp, presetId), { enabled: true }),
          settings: { providerInstances: { [presetId]: { driver: acp, config } } },
        }).pipe(
          Effect.provideService(SpawnExecutableResolution, (command) =>
            command === executable ? executable : undefined,
          ),
        );
        yield* harness.router
          .start({ instanceId: presetId })
          .pipe(Effect.provideService(HostProcess.Environment, { LOCALAPPDATA: data }));
        const request = harness.vendorStarts[0]!;
        assert.equal(request.driver, "trae");
        assert.deepInclude(yield* request.resolveVersionCommand!, {
          command: executable,
          args: ["--version"],
        });
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provide(NodeServices.layer),
      ),
  );

  it.effect("does not advertise a broken Windows desktop runtime as installed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const resources = path.join(home, "Programs/DeepSeek Harness/resources");
      const { router, calls } = yield* makeHarness();
      const detect = router.detectAcpPresets().pipe(
        Effect.provideService(HostProcess.Environment, {
          USERPROFILE: home,
          LOCALAPPDATA: home,
          PATH: "",
        }),
        Effect.map((result) => result.acpPresets?.find((row) => row.id === "deepseek")?.installed),
      );
      assert.isFalse(yield* detect);
      for (const file of [
        "runtime/primary-runtime/dependencies/node/bin/node.exe",
        "app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js",
      ]) {
        const target = path.join(resources, file);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, "");
      }
      assert.isFalse(yield* detect);
      assert.deepEqual(calls, []);
    }).pipe(
      Effect.scoped,
      Effect.provideService(SpawnExecutableResolution, () => undefined),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.effect(
    "routes a Windows WorkBuddy install to its expanded executable and keeps the host npm path",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const home = path.resolve("Windows Profile");
        const executable = path.join(home, "AppData/Local/codebuddy/bin/codebuddy.exe");
        const config = {
          source: "local",
          commandPath: "~/AppData/Local/codebuddy/bin/codebuddy.exe",
          commandArgs: ["--acp"],
        };
        const harness = yield* makeHarness({
          instance: Object.assign(instance(acp, presetId), { enabled: true }),
          settings: { providerInstances: { [presetId]: { driver: acp, config } } },
        }).pipe(
          Effect.provideService(SpawnExecutableResolution, (command) =>
            command === executable ? executable : undefined,
          ),
        );
        yield* harness.router.start({ instanceId: presetId }).pipe(
          Effect.provideService(HostProcess.Environment, {
            UserProfile: home,
            Path: "D:\\tools",
            AppData: "D:\\Roaming",
          }),
        );
        const request = harness.vendorStarts[0]!;
        assert.strictEqual(request.driver, "workbuddy");
        assert.include(request.env.PATH, "D:\\tools;D:\\Roaming\\npm");
        assert.isUndefined(request.env.Path);
        assert.deepInclude(yield* request.resolveVersionCommand!, {
          command: executable,
          args: ["--version"],
        });
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provide(NodeServices.layer),
      ),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "discovers installed agents by file without running them or accepting unrelated names",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const bin = home + "/bin";
        yield* fs.makeDirectory(bin);
        const program = (target: string) =>
          fs.writeFileString(target, "#!/bin/sh\n/usr/bin/touch '" + home + "/ran'\n", {
            mode: 0o755,
          });
        for (const command of [
          "pi",
          "goose",
          "cbc",
          "kimi",
          "opencode",
          "gemini",
          "copilot",
          "kiro-cli",
          "sigit",
          "cxb",
          "code-acp",
          "fx",
          "doubao",
        ])
          yield* program(bin + "/" + command);
        yield* fs.writeFileString(bin + "/dsh", "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        const env = { HOME: home, PATH: "", T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1" };
        const updates = yield* DesktopTelemetryReceiver.makeDesktopShellEnvironmentUpdates(
          env,
          "darwin",
        );
        const { router, settings, calls } = yield* makeHarness({
          awaitShellPath: updates.awaitShellPath,
        });
        const scan = router.bindOnboardingAgents.pipe(
          Effect.provideService(HostProcess.Environment, env),
        );
        const binding = yield* scan.pipe(Effect.forkScoped({ startImmediately: true }));
        yield* updates.apply({
          version: 1,
          type: "shellEnvironment",
          platform: "darwin",
          discovered: true,
          environment: { PATH: bin },
        });
        yield* Fiber.join(binding);
        assert.deepEqual(calls, []);
        const first = yield* settings.getSettings;
        assert.notProperty(first.vibebossAgentDiscovery, "deepseek");
        const entries = Object.values(first.providerInstances);
        assert.deepInclude(
          entries.find((item) => item.driver === "opencode"),
          { config: { binaryPath: bin + "/opencode" }, enabled: true },
        );
        assert.isTrue(entries.some((item) => item.driver === "githubCopilot"));
        assert.isTrue(entries.some((item) => item.driver === "kiro"));
        assert.deepInclude(
          entries.find((item) => item.displayName === "siGit"),
          { config: { source: "local", commandPath: bin + "/sigit", commandArgs: ["--acp"] } },
        );
        for (const id of ["pi", "goose", "workbuddy", "kimi-code", "minimax-code", "fx"])
          assert.notProperty(first.vibebossAgentDiscovery, id);
        const local = yield* router
          .detectAcpPresets()
          .pipe(Effect.provideService(HostProcess.Environment, env));
        assert.deepInclude(
          local.installedAgents?.find(({ id }) => id === "cxb"),
          {
            driver: acp,
            added: true,
            name: "程小帮",
            config: { source: "local", commandPath: bin + "/cxb", commandArgs: ["acp"] },
          },
        );
        assert.deepInclude(
          local.installedAgents?.find(({ id }) => id === "gemini"),
          {
            driver: acp,
            added: true,
            config: {
              source: "registry",
              agentId: "gemini",
              distribution: "auto",
              commandPath: bin + "/gemini",
            },
          },
        );
        assert.includeDeepMembers(
          [...(local.acpPresets ?? [])],
          [
            { id: "doubao", installed: true },
            { id: "deepseek", installed: false },
          ],
        );
        const packageRoot = home + "/node_modules/@earendil-works/pi-coding-agent";
        yield* fs.makeDirectory(packageRoot, { recursive: true });
        yield* fs.writeFileString(
          packageRoot + "/package.json",
          JSON.stringify({ name: "@earendil-works/pi-coding-agent" }),
        );
        yield* program(packageRoot + "/cli.js");
        yield* fs.remove(bin + "/pi");
        yield* fs.symlink(packageRoot + "/cli.js", bin + "/pi");
        yield* program(bin + "/mcode");
        yield* fs.makeDirectory(home + "/.muse/bin", { recursive: true });
        yield* program(home + "/.muse/bin/muse");
        yield* fs.symlink(home + "/.muse/bin/muse", bin + "/muse");
        yield* scan;
        const second = yield* settings.getSettings;
        for (const [agent, driver] of [
          ["pi", "pi"],
          ["opencode", "opencode"],
          ["kiro", "kiro"],
          ["github-copilot-cli", "githubCopilot"],
          ["muse-code", "muse"],
        ] as const) {
          assert.strictEqual(second.vibebossAgentDiscovery[agent], ProviderInstanceId.make(driver));
        }
        assert.isTrue(
          Object.values(second.providerInstances).some((item) => item.driver === "muse"),
        );
        assert.isString(second.vibebossAgentDiscovery["minimax-code"]);
        assert.lengthOf(
          Object.values(second.providerInstances).filter((entry) => entry.driver === "opencode"),
          1,
        );
        assert.isFalse(yield* fs.exists(home + "/ran"));
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provide(NodeServices.layer),
      ),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "verifies dsh before discovery and returns the preset without running unrelated CLIs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(home + "/.local/bin", { recursive: true });
        for (const file of ["/.local/bin/traecli", "/codebuddy"]) {
          yield* fs.writeFileString(home + file, '#!/bin/sh\n/usr/bin/touch "$HOME/ran"\n', {
            mode: 0o755,
          });
        }
        // Finder launches may omit the npm directory discovery already searches.
        yield* fs.makeDirectory(home + "/.npm-global/bin", { recursive: true });
        yield* fs.writeFileString(
          home + "/.npm-global/bin/dsh",
          `#!${process.execPath}
if (process.argv.includes("--version")) { require("node:fs").writeFileSync(process.env.HOME+"/checked-dsh", ""); console.log("0.4.0"); }
else require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id} = JSON.parse(line);
  console.log(JSON.stringify({jsonrpc:"2.0",id,result:{protocolVersion:1,agentCapabilities:{},authMethods:[]}}));
});
`,
          { mode: 0o755 },
        );
        const { router, calls } = yield* makeHarness();
        const inspect = (group: "others" | "deepseek") =>
          router
            .detectAcpPresets(group)
            .pipe(Effect.provideService(HostProcess.Environment, { HOME: home, PATH: home }));
        const other = yield* inspect("others");
        assert.deepEqual(
          other.installedAgents?.map((agent) => agent.id),
          ["trae", "workbuddy"],
        );
        assert.isFalse(yield* fs.exists(home + "/checked-dsh"));
        const checked = yield* inspect("deepseek");
        assert.deepEqual(
          checked.installedAgents?.map((agent) => agent.id),
          ["deepseek"],
        );
        assert.isTrue(yield* fs.exists(home + "/checked-dsh"));
        const result = yield* router
          .detectAcpPresets()
          .pipe(Effect.provideService(HostProcess.Environment, { HOME: home, PATH: home }));
        assert.deepEqual(
          result.installedAgents?.map(({ id, config, added }) => [id, config.commandPath, added]),
          [
            ["trae", home + "/.local/bin/traecli", false],
            ["workbuddy", home + "/codebuddy", false],
            ["deepseek", "dsh", false],
          ],
        );
        assert.deepEqual(
          { providers: result.providers, acpPresets: result.acpPresets },
          {
            providers: [],
            acpPresets: [
              { id: "trae", installed: true },
              { id: "workbuddy", installed: true },
              { id: "deepseek", installed: true },
              { id: "qoder-cn", installed: false },
              { id: "doubao", installed: false },
              { id: "claudeAgent", installed: false },
              { id: "codex", installed: false },
              { id: "antigravity", installed: false },
            ],
          },
        );
        assert.isFalse(yield* fs.exists(home + "/ran"));
        assert.deepEqual(calls, []);
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provide(NodeServices.layer),
      ),
  );

  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "checks the installed TRAE executable and refreshes only TRAE without a subscriber",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped();
        const script =
          "mkdir -p $HOME/.local/bin && printf '#!/bin/sh\\necho 1.2.3\\n' > $HOME/.local/bin/traecli && chmod +x $HOME/.local/bin/traecli";
        const vendor = yield* VendorCliInstallation.make({
          scriptCommand: () => ({ command: "/bin/sh", args: ["-c", script] }),
        }).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("Unexpected network request")),
          ),
        );
        const harness = yield* makeHarness({
          actualVendor: vendor,
          instance: Object.assign(instance(acp, presetId), { enabled: true }),
          otherInstance: Object.assign(instance(acp, otherId), { enabled: true }),
          settings: {
            providerInstances: {
              [presetId]: { driver: acp, config: trae },
              [otherId]: { driver: acp, config: deepseek },
            },
          },
        });
        const started = yield* harness.router
          .start({ instanceId: presetId })
          .pipe(
            Effect.provideService(HostProcess.Environment, { HOME: home, PATH: "/bin:/usr/bin" }),
          );
        assert.strictEqual(started.driver, acp);
        yield* Deferred.await(harness.refreshed);
        assert.deepEqual(harness.calls, ["refresh"]);
        assert.deepInclude(yield* vendor.state("trae"), {
          phase: "succeeded",
          installedVersion: "1.2.3",
          operationId: started.operationId,
        });
        assert.strictEqual((yield* vendor.state("deepseek")).phase, "idle");
        assert.strictEqual((yield* vendor.state("workbuddy")).phase, "idle");
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("only sends the install log to provider managers", () =>
    Effect.gen(function* () {
      const { router } = yield* makeHarness({
        instance: Object.assign(instance(acp, presetId), { enabled: true }),
        settings: { providerInstances: { [presetId]: { driver: acp, config: deepseek } } },
        vendorResult: {
          id: "deepseek",
          state: {
            ...state,
            driver: acp,
            phase: "failed",
            failureReason: "other",
            logTail: "installer output",
          },
        },
      });
      const read = (manage: boolean) =>
        router
          .subscribe({ instanceId: presetId }, manage)
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      assert.strictEqual((yield* read(true)).logTail, "installer output");
      const viewer = yield* read(false);
      assert.strictEqual(viewer.failureReason, "other");
      assert.isUndefined(viewer.logTail);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { phase: "succeeded", checkFails: false, expectedChecks: 1 },
    { phase: "succeeded", checkFails: true, expectedChecks: 1 },
    { phase: "cancelled", checkFails: false, expectedChecks: 0 },
  ] as const)(
    "checks account access once after an installation is $phase, checkFails=$checkFails",
    ({ phase, checkFails, expectedChecks }) =>
      Effect.gen(function* () {
        let checks = 0;
        // No client starts this install: the provider update flow runs the installer itself.
        const harness = yield* makeHarness({
          installStates: [
            installed("install-1", "downloading"),
            installed("install-1", phase),
            { ...installed("install-1", phase), version: "1.5.8" },
          ],
          instance: Object.assign(instance(), {
            enabled: true,
            refreshModels: () =>
              Effect.sync(() => {
                checks++;
              }).pipe(
                Effect.andThen(
                  checkFails
                    ? Effect.fail(
                        new ProviderDriverError({
                          driver,
                          instanceId,
                          detail: "Sign in required.",
                        }),
                      )
                    : Effect.void,
                ),
              ),
          }),
        });
        yield* Deferred.await(harness.observed);
        assert.strictEqual(checks, expectedChecks);
        assert.deepEqual(harness.calls, expectedChecks > 0 ? ["refresh"] : []);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("protects another instance's binary found through its own PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-provider-install-route-" });
      const binary = platform === "win32" ? "agy-test.exe" : "agy-test";
      const executable = path.join(directory, binary);
      yield* fs.writeFileString(executable, "test");
      yield* fs.chmod(executable, 0o755);
      const other = ProviderInstanceId.make("antigravity-work");
      const harness = yield* makeHarness({
        settings: {
          providerInstances: {
            [other]: {
              driver,
              config: { binaryPath: binary },
              environment: [{ name: "PATH", value: directory, sensitive: false }],
            },
          },
        },
      });
      yield* harness.router.remove({ instanceId });
      assert.include(harness.protectedPaths(), executable);
      assert.deepEqual(harness.calls, ["remove", "refresh"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { kind: "claudeAgent", config: {}, expected: "vendor-start:claudeAgent" },
    { kind: "claudeAgent", config: { binaryPath: "claude" }, expected: "vendor-start:claudeAgent" },
    { kind: "codex", config: {}, expected: "vendor-start:codex" },
    { kind: "codex", config: { setupMode: "existing" }, expected: "vendor-start:codex" },
    { kind: "codex", config: { setupMode: "managed" }, expected: "codex-start" },
    { kind: "antigravity", config: {}, platform: "win32", expected: "start" },
    { kind: "antigravity", config: {}, platform: "darwin", expected: "start" },
    { kind: "antigravity", config: {}, platform: "linux", expected: "vendor-start:antigravity" },
    // Settings' Update and Reinstall keep maintaining a managed runtime that is already there.
    { kind: "antigravity", config: {}, managedRuntime: true, expected: "start" },
    // A runtime the running vendor install's fallback just made does not take the request over.
    {
      kind: "antigravity",
      config: {},
      managedRuntime: true,
      vendorPhase: "downloading",
      platform: "linux",
      expected: "vendor-start:antigravity",
    },
    // Settings' Install managed runtime next to a compatible `agy` on PATH, which the script would keep.
    { kind: "antigravity", config: {}, agyOnPath: true, expected: "start" },
  ] as const)(
    "installs $kind with $config on $platform through $expected",
    ({ kind, config, managedRuntime, agyOnPath, vendorPhase, expected, platform }) =>
      Effect.gen(function* () {
        const id = ProviderInstanceId.make(kind);
        const harness = yield* makeHarness({
          managedRuntime: managedRuntime === true,
          agyOnPath: agyOnPath === true,
          vendorPhase,
          instance: instance(ProviderDriverKind.make(kind), id),
          settings: {
            providerInstances: { [id]: { driver: ProviderDriverKind.make(kind), config } },
          },
        });
        yield* harness.router.start({ instanceId: id });
        assert.deepEqual(harness.calls, [expected]);
        // Only Antigravity has a fallback, and it is the managed runtime.
        assert.strictEqual(
          harness.vendorStarts[0]?.fallback !== undefined,
          expected === "vendor-start:antigravity",
        );
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.Platform, platform ?? "darwin"),
        Effect.provide(NodeServices.layer),
      ),
  );

  it.effect.each([
    { operationId: "vendor-1", expected: "vendor-cancel:antigravity" },
    { operationId: "install-1", expected: "cancel" },
  ])("cancels Antigravity operation $operationId through $expected", ({ operationId, expected }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ vendorOperations: ["vendor-1"] });
      yield* harness.router.cancel({ instanceId, operationId });
      assert.deepEqual(harness.calls, [expected]);
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(NodeServices.layer),
    ),
  );

  it.effect.each([
    { kind: "claudeAgent", binaryPath: "/opt/claude/bin/claude" },
    { kind: "codex", binaryPath: "~/bin/codex" },
  ])("refuses to install $kind over a custom executable", ({ kind, binaryPath }) =>
    Effect.gen(function* () {
      const id = ProviderInstanceId.make(kind);
      const harness = yield* makeHarness({
        instance: instance(ProviderDriverKind.make(kind), id),
        settings: {
          providerInstances: {
            [id]: { driver: ProviderDriverKind.make(kind), config: { binaryPath } },
          },
        },
      });
      const error = yield* Effect.flip(harness.router.start({ instanceId: id }));
      assert.include(error.detail, "custom executable");
      assert.deepEqual(harness.calls, []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
