import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { AcpRegistrySettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { probeAcpRegistryConfiguration } from "./probe.ts";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";

const registryUrl = "https://registry.test/registry.json";
const archiveUrl = "https://registry.test/example-agent.bin";
const decodeAcpRegistrySettings = Schema.decodeSync(AcpRegistrySettings);
const encodeUnknownJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeUnknownJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

function makeAgent(
  distribution: AcpRegistrySupport.AcpRegistryAgent["distribution"],
): AcpRegistrySupport.AcpRegistryAgent {
  return {
    id: "example-agent",
    name: "Example Agent",
    version: "1.2.3",
    description: "ACP Registry test agent",
    distribution,
  };
}

function makeRegistry(agent: AcpRegistrySupport.AcpRegistryAgent): string {
  return JSON.stringify({ version: "1.0.0", agents: [agent] });
}

function settings(input: Partial<AcpRegistrySettings> = {}): AcpRegistrySettings {
  return decodeAcpRegistrySettings({
    agentId: "example-agent",
    ...input,
  });
}

function layerResolver(
  execute: Parameters<typeof HttpClient.make>[0],
  environment: NodeJS.ProcessEnv = process.env,
) {
  return Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    TestProviderHost.layer().pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
    Layer.succeed(HostProcess.Platform, "linux"),
    Layer.succeed(HostProcess.Architecture, "x64"),
    Layer.succeed(HostProcess.LinuxLibc, "gnu"),
    Layer.succeed(HostProcess.Environment, environment),
    Layer.succeed(HttpClient.HttpClient, HttpClient.make(execute)),
  );
}

const makeFakeNpmToolchain = Effect.fn("AcpRegistrySupport.test.makeFakeNpmToolchain")(function* (
  rootDirectory: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const toolchainBin = path.join(rootDirectory, "fake-node", "bin");
  const globalPrefix = path.join(rootDirectory, "tools", "example-agent", "1.2.3", "npm");
  const globalBin = path.join(globalPrefix, "bin");
  const executablePath = path.join(globalBin, "example-agent");
  const npmPath = path.join(toolchainBin, "npm");
  const logPath = path.join(rootDirectory, "npm.log");
  yield* fileSystem.makeDirectory(toolchainBin, { recursive: true });
  yield* fileSystem.makeDirectory(globalPrefix, { recursive: true });
  yield* fileSystem.writeFileString(logPath, "");
  yield* fileSystem.copyFile(
    yield* path.fromFileUrl(
      new URL("./testing/AcpRegistrySupport.npm.fixture.sh", import.meta.url),
    ),
    npmPath,
  );
  yield* fileSystem.chmod(npmPath, 0o755);
  // The fake toolchain runs on the real host, not the simulated provider environment.
  const hostEnv = HostProcess.Environment.defaultValue();
  return {
    environment: {
      ...hostEnv,
      PATH: `${toolchainBin}:${hostEnv.PATH ?? ""}`,
      FAKE_NPM_LOG: logPath,
      FAKE_NPM_PREFIX: path.join(rootDirectory, "external-npm-global"),
      FAKE_NPM_MANIFEST: encodeUnknownJson({
        name: "@example/acp",
        version: "1.2.3",
        bin: { "example-agent": "dist/cli.js" },
      }),
    } satisfies NodeJS.ProcessEnv,
    executablePath,
    globalBin,
    logPath,
    npmPath,
  };
});

const makeFakeUvToolchain = Effect.fn("AcpRegistrySupport.test.makeFakeUvToolchain")(function* (
  rootDirectory: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const toolchainBin = path.join(rootDirectory, "fake-uv", "bin");
  const globalBin = path.join(rootDirectory, "tools", "example-agent", "1.2.3", "python", "bin");
  const executablePath = path.join(globalBin, "fast-agent");
  const uvPath = path.join(toolchainBin, "uv");
  const logPath = path.join(rootDirectory, "uv.log");
  yield* fileSystem.makeDirectory(toolchainBin, { recursive: true });
  yield* fileSystem.writeFileString(logPath, "");
  yield* fileSystem.copyFile(
    yield* path.fromFileUrl(new URL("./testing/AcpRegistrySupport.uv.fixture.sh", import.meta.url)),
    uvPath,
  );
  yield* fileSystem.chmod(uvPath, 0o755);
  // The fake toolchain runs on the real host, not the simulated provider environment.
  const hostEnv = HostProcess.Environment.defaultValue();
  return {
    environment: {
      ...hostEnv,
      PATH: `${toolchainBin}:${hostEnv.PATH ?? ""}`,
      FAKE_UV_LOG: logPath,
      FAKE_UV_BIN: path.join(rootDirectory, "external-uv-bin"),
      FAKE_UV_EXECUTABLE: executablePath,
    } satisfies NodeJS.ProcessEnv,
    executablePath,
    globalBin,
    logPath,
    uvPath,
  };
});

describe("AcpRegistrySupport", () => {
  it("selects the preferred compatible distribution", () => {
    const agent = makeAgent({
      binary: {
        "linux-x86_64": {
          archive: archiveUrl,
          cmd: "./bin/example-agent",
          args: ["acp"],
        },
      },
      npx: {
        package: "@example/acp@1.2.3",
        args: ["--stdio"],
      },
    });

    expect(
      AcpRegistrySupport.resolveAcpRegistryDistribution({
        agent,
        preference: "auto",
        platformTarget: "linux-x86_64",
      }),
    ).toMatchObject({ kind: "binary", args: ["acp"] });
    expect(
      AcpRegistrySupport.resolveAcpRegistryDistribution({
        agent,
        preference: "npx",
        platformTarget: "linux-x86_64",
      }),
    ).toEqual({
      kind: "npx",
      packageName: "@example/acp@1.2.3",
      args: ["--stdio"],
      env: {},
    });
    expect(
      AcpRegistrySupport.resolveAcpRegistryDistribution({
        agent,
        preference: "binary",
        platformTarget: "darwin-aarch64",
      }),
    ).toBeUndefined();
    expect(
      AcpRegistrySupport.resolveAcpRegistryDistribution({
        agent: makeAgent({
          binary: {
            "windows-x86_64": {
              archive: archiveUrl,
              cmd: "./bin/example-agent-x64.exe",
              args: ["acp"],
            },
          },
        }),
        preference: "auto",
        platformTarget: "windows-aarch64",
      }),
    ).toMatchObject({
      kind: "binary",
      binaryTarget: { cmd: "./bin/example-agent-x64.exe" },
    });
    expect(
      AcpRegistrySupport.resolveAcpRegistryDistribution({
        agent: makeAgent({
          binary: {
            "windows-aarch64": {
              archive: archiveUrl,
              cmd: "./bin/example-agent-arm64.exe",
              args: ["acp"],
            },
            "windows-x86_64": {
              archive: archiveUrl,
              cmd: "./bin/example-agent-x64.exe",
              args: ["acp"],
            },
          },
        }),
        preference: "auto",
        platformTarget: "windows-aarch64",
      }),
    ).toMatchObject({
      kind: "binary",
      binaryTarget: { cmd: "./bin/example-agent-arm64.exe" },
    });
  });

  it.effect("resolves a local command on the selected environment without the registry", () => {
    const requests: Array<string> = [];
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-acp-local-" });
      const commandPath = `${cacheDir}/dsh`;
      yield* fileSystem.writeFileString(commandPath, "#!/bin/sh\n");
      yield* fileSystem.chmod(commandPath, 0o755);
      const hostEnvironment = { PATH: "/missing-host-bin", INHERITED: "host", OVERRIDE: "host" };
      const environment = { ...hostEnvironment, PATH: cacheDir, OVERRIDE: "provider" };
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      }).pipe(
        Effect.provideService(HostProcess.Environment, hostEnvironment),
        Effect.provideService(HostProcess.HomeDirectory, cacheDir),
      );
      const localSettings = decodeAcpRegistrySettings({
        source: "local",
        commandPath: "dsh",
        commandArgs: ["--profile", "acp", "", " spaced ", "$(touch injected); $VALUE"],
      });

      expect(yield* resolver.inspect(localSettings)).toMatchObject({ status: "missing_runner" });
      expect(yield* resolver.inspect(localSettings, environment)).toEqual({
        status: "ready",
        agentId: "dsh",
        version: null,
        distribution: "local",
      });
      const resolved = yield* resolver.resolve(localSettings, "/workspace", environment);
      expect(resolved).toEqual({
        distribution: "local",
        spawn: {
          command: commandPath,
          args: ["--profile", "acp", "", " spaced ", "$(touch injected); $VALUE"],
          cwd: "/workspace",
          env: environment,
          shell: false,
        },
      });
      const homeSettings = decodeAcpRegistrySettings({ source: "local", commandPath: "~/dsh" });
      expect((yield* resolver.resolve(homeSettings, "/workspace")).spawn.command).toBe(commandPath);
      expect(requests).toEqual([]);
      expect(yield* fileSystem.exists(`${cacheDir}/tools`)).toBe(false);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) => {
          requests.push(request.url);
          return Effect.die("unexpected registry request for a local provider");
        }),
      ),
    );
  });

  it.effect("reports missing or non-executable local commands without registry fallback", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-local-missing-",
      });
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      const environment = { PATH: cacheDir };
      const unconfigured = decodeAcpRegistrySettings({ source: "local" });
      expect(yield* resolver.inspect(unconfigured, environment)).toEqual({
        status: "unconfigured",
      });
      expect(
        yield* resolver.resolve(unconfigured, "/workspace", environment).pipe(Effect.flip),
      ).toMatchObject({ reason: "agent_not_configured" });

      const nonExecutable = `${cacheDir}/non-executable`;
      yield* fileSystem.writeFileString(nonExecutable, "#!/bin/sh\n");
      yield* fileSystem.chmod(nonExecutable, 0o644);
      for (const commandPath of ["dsh", `${cacheDir}/missing`, cacheDir, nonExecutable]) {
        const localSettings = decodeAcpRegistrySettings({ source: "local", commandPath });
        expect(yield* resolver.inspect(localSettings, environment)).toEqual({
          status: "missing_runner",
          version: null,
          distribution: "local",
        });
        expect(
          yield* resolver.resolve(localSettings, "/workspace", environment).pipe(Effect.flip),
        ).toMatchObject({
          reason: "runner_unavailable",
          detail: "Local ACP executable is not available on this environment's PATH.",
        });
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(layerResolver(() => Effect.die("unexpected registry request"))),
    ),
  );

  it.effect("resolves command overrides while preserving registry args and environment", () => {
    const agent = makeAgent({
      binary: {
        "linux-x86_64": {
          archive: archiveUrl,
          cmd: "./bin/example-agent",
          args: ["acp", "--stdio"],
          env: { REGISTRY_VALUE: "registry", OVERRIDE_ME: "registry" },
        },
      },
    });
    const requests: Array<string> = [];
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-override-",
      });
      const commandPath = `${cacheDir}/example-agent`;
      yield* fileSystem.writeFileString(commandPath, "#!/bin/sh\n");
      yield* fileSystem.chmod(commandPath, 0o755);
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      const resolved = yield* resolver.resolve(settings({ commandPath }), "/workspace", {
        HOST_VALUE: "host",
        OVERRIDE_ME: "host",
      });

      expect(resolved.distribution).toBe("binary");
      expect(resolved.spawn).toEqual({
        command: commandPath,
        args: ["acp", "--stdio"],
        cwd: "/workspace",
        env: {
          HOST_VALUE: "host",
          OVERRIDE_ME: "registry",
          REGISTRY_VALUE: "registry",
        },
      });
      expect(requests).toEqual([registryUrl]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) => {
          requests.push(request.url);
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(makeRegistry(agent))),
          );
        }),
      ),
    );
  });

  describe("on a musl Linux host", () => {
    const release = "https://github.com/vinhnx/VTCode/releases/download/0.96.14/vtcode-0.96.14";
    const gnu = { archive: `${release}-x86_64-unknown-linux-gnu.tar.gz`, cmd: "./vtcode" };
    const musl = { ...gnu, archive: `${release}-x86_64-unknown-linux-musl.tar.gz` };
    const muslLayer = (agent: AcpRegistrySupport.AcpRegistryAgent, requests: Array<string>) =>
      Layer.mergeAll(
        layerResolver((request) => {
          requests.push(request.url);
          const response =
            request.url === registryUrl
              ? new Response(makeRegistry(agent))
              : new Response("stopped by fixture", { status: 404 });
          return Effect.succeed(HttpClientResponse.fromWeb(request, response));
        }),
        Layer.succeed(HostProcess.LinuxLibc, "musl"),
      );
    const makeCatalog = Effect.gen(function* () {
      const cacheDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const toolsDir = `${cacheDir}/tools`;
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir,
        registryUrl,
      });
      return { cacheDir, toolsDir, catalog };
    });

    it.effect("downloads the musl build instead of the glibc build", () => {
      const requests: Array<string> = [];
      return Effect.gen(function* () {
        const { catalog } = yield* makeCatalog;
        yield* Effect.flip(catalog.resolve(settings(), "/workspace"));
        expect(requests.filter((url) => url !== registryUrl)).toEqual([
          musl.archive,
          "https://api.github.com/repos/vinhnx/VTCode/releases/tags/0.96.14",
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          muslLayer(
            makeAgent({ binary: { "linux-x86_64": gnu, "linux-x86_64-musl": musl } }),
            requests,
          ),
        ),
      );
    });
  });

  it.effect("installs into VibeBoss home a package and launches its exposed command", () => {
    const agent = makeAgent({
      npx: { package: "@example/acp@V1.2.3", args: ["--stdio"] },
    });
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-global-package-",
      });
      const toolchain = yield* makeFakeNpmToolchain(cacheDir);
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      }).pipe(Effect.provideService(HostProcess.Environment, toolchain.environment));

      const first = yield* resolver.resolve(settings(), "/workspace", toolchain.environment);
      const second = yield* resolver.resolve(settings(), "/workspace", toolchain.environment);

      expect(first.spawn).toMatchObject({
        command: toolchain.executablePath,
        args: ["--stdio"],
        env: { PATH: expect.stringMatching(new RegExp(`^${toolchain.globalBin}:`, "u")) },
      });
      expect(second.spawn.command).toBe(toolchain.executablePath);
      const npmCommands = yield* fileSystem.readFileString(toolchain.logPath);
      expect(npmCommands.match(/^install --global /gmu)).toHaveLength(1);
      expect(npmCommands).toContain("install --global @example/acp@V1.2.3");

      // A missing npm bin link must not select an unrelated command from the user's PATH.
      const userBin = `${cacheDir}/user-bin`;
      yield* fileSystem.makeDirectory(userBin);
      yield* fileSystem.writeFileString(`${userBin}/example-agent`, "#!/bin/sh\n");
      yield* fileSystem.chmod(`${userBin}/example-agent`, 0o755);
      yield* fileSystem.remove(toolchain.executablePath);
      const userEnvironment = {
        ...toolchain.environment,
        PATH: `${userBin}:${toolchain.environment.PATH}`,
      };
      const repaired = yield* resolver.resolve(settings(), "/workspace", userEnvironment);
      expect(repaired.spawn.command).toBe(toolchain.executablePath);
      const repairCommands = yield* fileSystem.readFileString(toolchain.logPath);
      expect(repairCommands.match(/^install --global /gmu)).toHaveLength(2);

      yield* fileSystem.remove(toolchain.executablePath);
      const failedRepair = yield* resolver
        .resolve(settings(), "/workspace", { ...userEnvironment, npm_config_bin_links: "false" })
        .pipe(Effect.flip);
      expect(failedRepair.reason).toBe("install_failed");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistry(agent)))),
        ),
      ),
    );
  });

  it.effect(
    "checks the managed Kimi package's Node requirement again when the host upgrades",
    () => {
      const agent = { ...makeAgent({ npx: { package: "@example/acp@1.2.3" } }), id: "kimi-code" };
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cacheDir = yield* fs.makeTempDirectoryScoped();
        const toolchain = yield* makeFakeNpmToolchain(cacheDir);
        const node = `${cacheDir}/fake-node/bin/node`;
        yield* fs.writeFileString(node, "#!/bin/sh\necho v22.19.0\n", { mode: 0o755 });
        const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
          cacheDir,
          toolsDir: `${cacheDir}/tools`,
          registryUrl,
        }).pipe(
          Effect.provideService(HostProcess.Environment, {
            ...toolchain.environment,
            FAKE_NPM_MANIFEST: encodeUnknownJson({
              name: "@example/acp",
              version: "1.2.3",
              bin: { "example-agent": "dist/cli.js" },
              engines: { node: ">=24.15.0" },
            }),
          }),
        );
        const prepare = resolver.prepare({ agentId: agent.id });
        expect((yield* Effect.flip(prepare)).detail).toContain("Node.js >=24.15.0");
        yield* fs.writeFileString(node, "#!/bin/sh\necho v24.15.0\n");
        expect((yield* prepare).prepared).toBe(true);
        expect((yield* fs.readFileString(toolchain.logPath)).match(/^install /gmu)).toHaveLength(1);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          layerResolver((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistry(agent)))),
          ),
        ),
      );
    },
  );

  it.effect("prunes superseded npm installs that no session, terminal or other server uses", () => {
    let current = makeAgent({ npx: { package: "@example/acp@1.0.0" } });
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-prune-npm-",
      });
      const toolchain = yield* makeFakeNpmToolchain(cacheDir);
      yield* fileSystem.remove(`${cacheDir}/tools/example-agent`, { recursive: true });
      const makeCatalog = (isToolsDirShared: Effect.Effect<boolean>) =>
        AcpRegistrySupport.makeAcpRegistryCatalog({
          cacheDir,
          toolsDir: `${cacheDir}/tools`,
          registryUrl,
          isToolsDirShared,
        }).pipe(Effect.provideService(HostProcess.Environment, toolchain.environment));
      const installedVersions = fileSystem
        .readDirectory(`${cacheDir}/tools/example-agent`)
        .pipe(Effect.map((entries) => entries.toSorted()));
      const resolveVersion = (
        catalog: AcpRegistrySupport.AcpRegistryCatalog["Service"],
        version: string,
        installableVersion = version,
      ) =>
        Effect.suspend(() => {
          current = { ...makeAgent({ npx: { package: `@example/acp@${version}` } }), version };
          return catalog.refreshIndex({ maxAgeMs: 0 });
        }).pipe(
          Effect.andThen(
            catalog.resolve(settings(), "/workspace", {
              ...toolchain.environment,
              FAKE_NPM_MANIFEST: encodeUnknownJson({
                name: "@example/acp",
                version: installableVersion,
                bin: { "example-agent": "dist/cli.js" },
              }),
            }),
          ),
        );

      const running = yield* makeCatalog(Effect.succeed(false));
      const session = yield* Scope.make();
      yield* resolveVersion(running, "1.0.0").pipe(Scope.provide(session));
      yield* resolveVersion(running, "2.0.0").pipe(Effect.scoped);
      expect(yield* installedVersions).toEqual(["1.0.0", "2.0.0"]);

      yield* Scope.close(session, Exit.void);
      yield* resolveVersion(running, "3.0.0").pipe(Effect.scoped);
      expect(yield* installedVersions).toEqual(["3.0.0"]);

      yield* AcpRegistrySupport.acpRegistryManagedBinaryDirectories({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        platform: "linux",
        architecture: "x64",
      });
      yield* resolveVersion(running, "4.0.0").pipe(Effect.scoped);
      expect(yield* installedVersions).toEqual(["3.0.0", "4.0.0"]);

      const other = yield* makeCatalog(Effect.succeed(true));
      yield* resolveVersion(other, "5.0.0").pipe(Effect.scoped);
      expect(yield* installedVersions).toEqual(["3.0.0", "4.0.0", "5.0.0"]);

      // The other server installs 6.0.0 and exits after this start read the 5.0.0 receipt.
      let otherServerRunning = true;
      const starting = yield* makeCatalog(
        Effect.suspend(() => {
          if (!otherServerRunning) return Effect.succeed(false);
          otherServerRunning = false;
          return resolveVersion(other, "6.0.0").pipe(Effect.scoped, Effect.orDie, Effect.as(false));
        }),
      );
      // A reinstall would fail, so this resolves only if the 6.0.0 install survived the prune.
      yield* resolveVersion(starting, "6.0.0", "0.0.0").pipe(Effect.scoped);
      expect(yield* installedVersions).toEqual(["3.0.0", "6.0.0"]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistry(current)))),
        ),
      ),
    );
  });

  it.effect("launches the managed uv command over a PATH command named after the agent", () => {
    const agent = makeAgent({
      uvx: { package: "fast-agent-acp==0.10.1", args: ["--acp"] },
    });
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-uv-path-collision-",
      });
      const toolchain = yield* makeFakeUvToolchain(cacheDir);
      const userBin = path.join(cacheDir, "user-bin");
      const userCommand = path.join(userBin, "example-agent");
      yield* fileSystem.makeDirectory(userBin, { recursive: true });
      yield* fileSystem.writeFileString(userCommand, "#!/bin/sh\n");
      yield* fileSystem.chmod(userCommand, 0o755);
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });

      const resolved = yield* resolver.resolve(settings(), "/workspace", {
        ...toolchain.environment,
        PATH: `${userBin}:${toolchain.environment.PATH}`,
      });

      expect(resolved.spawn.command).toBe(toolchain.executablePath);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistry(agent)))),
        ),
      ),
    );
  });

  it.effect("installs and reuses a registry binary in the managed cache", () => {
    const binaryBytes = new TextEncoder().encode("#!/bin/sh\necho example\n");
    const agent = makeAgent({
      binary: {
        "linux-x86_64": {
          archive: archiveUrl,
          cmd: "./bin/example-agent",
          args: ["acp"],
          sha256: "97b29a636d7ddf7bf3567ae4d48c0f2a9b03943fd808b6efbf74f1dd3db131b7",
        },
      },
    });
    const requests: Array<string> = [];
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-install-",
      });
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      const first = yield* resolver.resolve(settings(), "/workspace");
      const second = yield* resolver.resolve(settings(), "/workspace");

      expect(first.spawn.command).toBe(second.spawn.command);
      expect(first.spawn.command).toContain(
        "/tools/example-agent/1.2.3/linux-x86_64/bin/example-agent",
      );
      expect(yield* fileSystem.readFileString(first.spawn.command)).toBe(
        "#!/bin/sh\necho example\n",
      );
      expect(requests).toEqual([registryUrl, archiveUrl]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) => {
          requests.push(request.url);
          const response =
            request.url === registryUrl
              ? new Response(makeRegistry(agent))
              : new Response(
                  new ReadableStream<Uint8Array>({
                    start(controller) {
                      controller.enqueue(binaryBytes.slice(0, 8));
                      controller.enqueue(binaryBytes.slice(8));
                      controller.close();
                    },
                  }),
                );
          return Effect.succeed(HttpClientResponse.fromWeb(request, response));
        }),
      ),
    );
  });

  it.effect("recovers a failed public release download and only publishes verified bytes", () => {
    const url = "https://github.com/example/agent/releases/download/v1.2.3/agent.bin";
    const agent = makeAgent({
      binary: {
        "linux-x86_64": {
          archive: url,
          cmd: "./agent",
          sha256: "97b29a636d7ddf7bf3567ae4d48c0f2a9b03943fd808b6efbf74f1dd3db131b7",
        },
      },
    });
    const requests: string[] = [];
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cacheDir = yield* fs.makeTempDirectoryScoped();
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: cacheDir + "/tools",
        registryUrl,
      });
      const resolved = yield* resolver.resolve(settings(), "/workspace");
      expect(yield* fs.readFileString(resolved.spawn.command)).toBe("#!/bin/sh\necho example\n");
      expect(requests[0]).toBe(url);
      expect(requests).toHaveLength(3);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) => {
          if (request.url === registryUrl) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(makeRegistry(agent))),
            );
          }
          requests.push(request.url);
          if (request.url === url)
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(null, { status: 502 })),
            );
          const body = requests.length === 2 ? "unverified" : "#!/bin/sh\necho example\n";
          return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body)));
        }),
      ),
    );
  });

  it.effect("uses the release digest after a stalled stream and cancels the old transfer", () => {
    const url = "https://github.com/example/agent/releases/download/v1.2.3/agent.bin";
    const agent = makeAgent({ binary: { "linux-x86_64": { archive: url, cmd: "./agent" } } });
    return Effect.gen(function* () {
      const stalled = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const source = Stream.concat(
        Stream.succeed(new TextEncoder().encode("partial")),
        Stream.fromEffect(
          Deferred.succeed(stalled, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(Deferred.succeed(closed, undefined)),
          ),
        ),
      );
      const fs = yield* FileSystem.FileSystem;
      const cacheDir = yield* fs.makeTempDirectoryScoped();
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: cacheDir + "/tools",
        registryUrl,
      }).pipe(
        Effect.provide(
          layerResolver((request) => {
            if (request.url === url)
              return Effect.succeed(
                Object.defineProperty(
                  HttpClientResponse.fromWeb(request, new Response(null)),
                  "stream",
                  { value: source },
                ),
              );
            const body =
              request.url === registryUrl
                ? makeRegistry(agent)
                : request.url.startsWith("https://api.github.com/")
                  ? makeRelease()
                  : "#!/bin/sh\necho example\n";
            return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body)));
          }),
        ),
      );
      const result = yield* resolver.resolve(settings(), "/workspace").pipe(Effect.forkScoped);
      yield* Deferred.await(stalled);
      yield* TestClock.adjust("21 seconds");
      const resolved = yield* Fiber.join(result);
      expect(yield* Deferred.isDone(closed)).toBe(true);
      expect(yield* fs.readFileString(resolved.spawn.command)).toBe("#!/bin/sh\necho example\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
  });

  function makeRelease() {
    return encodeUnknownJson({
      tag_name: "v1.2.3",
      assets: [
        {
          name: "agent.bin",
          digest: "sha256:97b29a636d7ddf7bf3567ae4d48c0f2a9b03943fd808b6efbf74f1dd3db131b7",
        },
      ],
    });
  }

  const githubUrl = "https://github.com/example/agent/releases/download/v1.2.3/agent.bin";
  const digestUrl = "https://api.github.com/repos/example/agent/releases/tags/v1.2.3";
  it.effect.each([
    { name: "skips the lookup on a fast download", url: githubUrl, digest: false, fast: true },
    { name: "keeps downloading when GitHub is unavailable", url: githubUrl, digest: false },
    { name: "switches only to a verified mirror", url: githubUrl, digest: true },
    {
      name: "keeps downloading without npm integrity",
      url: "https://registry.npmmirror.com/agent.bin",
      digest: false,
    },
  ])("archive without a declared checksum: $name", ({ url, digest, fast }) => {
    const agent = makeAgent({ binary: { "linux-x86_64": { archive: url, cmd: "./agent" } } });
    const requests: string[] = [];
    const source = Stream.fromIterable(["slow", " but", " still", " downloading"], {
      chunkSize: 1,
    }).pipe(
      Stream.mapEffect((part) =>
        TestClock.adjust(fast ? "1 second" : "10 seconds").pipe(
          Effect.as(new TextEncoder().encode(part)),
        ),
      ),
    );
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cacheDir = yield* fs.makeTempDirectoryScoped();
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: cacheDir + "/tools",
        registryUrl,
      });
      const resolved = yield* resolver.resolve(settings(), "/workspace");
      expect(yield* fs.readFileString(resolved.spawn.command)).toBe(
        digest ? "#!/bin/sh\necho example\n" : "slow but still downloading",
      );
      expect(requests).toEqual([
        url,
        ...(url === githubUrl && !fast ? [digestUrl] : []),
        ...(digest ? ["https://gh-proxy.org/" + url, "https://gh-proxy.com/" + url] : []),
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) => {
          const respond = (response: Response) => HttpClientResponse.fromWeb(request, response);
          if (request.url === registryUrl)
            return Effect.succeed(respond(new Response(makeRegistry(agent))));
          requests.push(request.url);
          if (request.url === url) {
            return Effect.succeed(
              Object.defineProperty(respond(new Response(null)), "stream", { value: source }),
            );
          }
          if (request.url === digestUrl) {
            if (!digest) return Effect.succeed(respond(new Response(null, { status: 503 })));
            return Effect.succeed(respond(new Response(makeRelease()))).pipe(
              Effect.delay("5 seconds"),
            );
          }
          const body = request.url.startsWith("https://gh-proxy.org/")
            ? "unverified"
            : "#!/bin/sh\necho example\n";
          return Effect.succeed(respond(new Response(body)));
        }),
      ),
    );
  });

  const privateArchiveUrls = [
    githubUrl,
    "https://registry.npmmirror.com/@example/agent/-/agent.bin",
    "https://storage.googleapis.com/antigravity-public/agent.bin",
  ].flatMap((url) => [url + "?signature=private", url + "#private"]);
  it.effect.each(privateArchiveUrls)("never sends a private archive URL to a mirror: %s", (url) => {
    const requests: string[] = [];
    const agent = makeAgent({
      binary: { "linux-x86_64": { archive: url, cmd: "./agent", sha256: "a".repeat(64) } },
    });
    return Effect.gen(function* () {
      const cacheDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: cacheDir + "/tools",
        registryUrl,
      });
      const error = yield* Effect.flip(resolver.prepare({ agentId: agent.id }));
      expect(error.reason).toBe("download_failed");
      expect(requests).toEqual([registryUrl, url]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) => {
          requests.push(request.url);
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              request.url === registryUrl
                ? new Response(makeRegistry(agent))
                : new Response("<html>", { headers: { "content-type": "text/html" } }),
            ),
          );
        }),
      ),
    );
  });

  it.effect("keeps a prepared binary ready after the registry advances its version", () => {
    const makeBinaryAgent = (version: string) => ({
      ...makeAgent({
        binary: {
          "linux-x86_64": {
            archive: `https://registry.test/example-agent-${version}.bin`,
            cmd: "./bin/example-agent",
          },
        },
      }),
      version,
    });
    let agent = makeBinaryAgent("1.2.3");
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-advance-",
      });
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      yield* resolver.prepare({ agentId: agent.id });

      agent = makeBinaryAgent("1.2.4");
      yield* TestClock.adjust("6 minutes");
      yield* resolver.search({ query: "example" });

      expect(yield* resolver.inspect(settings())).toMatchObject({
        status: "ready",
        distribution: "binary",
      });
      const resolved = yield* resolver.resolve(settings(), "/workspace", {});
      expect(resolved.spawn.command).toContain(
        "/tools/example-agent/1.2.4/linux-x86_64/bin/example-agent",
      );
      expect(yield* fileSystem.readFileString(resolved.spawn.command)).toBe(
        "#!/bin/sh\necho 1.2.4\n",
      );

      expect(yield* resolver.uninstallManagedBinary({ agentId: agent.id })).toMatchObject({
        removed: true,
      });
      expect(yield* resolver.inspect(settings())).toMatchObject({ status: "unprepared" });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                request.url === registryUrl
                  ? makeRegistry(agent)
                  : `#!/bin/sh\necho ${agent.version}\n`,
              ),
            ),
          ),
        ),
      ),
    );
  });

  it.effect(
    "prepares the registry version despite an older PATH binary and permits explicit overrides",
    () => {
      const binaryBytes = new TextEncoder().encode("#!/bin/sh\necho managed\n");
      const agent = makeAgent({
        binary: {
          "linux-x86_64": {
            archive: archiveUrl,
            cmd: "./bin/example-agent",
            args: ["acp"],
            sha256: "e1eb7c905b91c400af2ec858628aec22866bfda1383b93ceb73ae01d9769fb31",
          },
        },
      });
      const requests: Array<string> = [];
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-acp-registry-system-",
        });
        const systemBinDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-acp-registry-system-bin-",
        });
        const systemBinary = path.join(systemBinDir, "example-agent");
        yield* fileSystem.writeFileString(systemBinary, "#!/bin/sh\necho system\n");
        yield* fileSystem.chmod(systemBinary, 0o755);
        const environment = { PATH: systemBinDir };

        const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
          cacheDir,
          toolsDir: `${cacheDir}/tools`,
          registryUrl,
        }).pipe(Effect.provideService(HostProcess.Environment, environment));
        yield* resolver.search({ query: "example" });
        expect(yield* resolver.inspect(settings(), environment)).toMatchObject({
          status: "unprepared",
        });

        const overridden = settings({ commandPath: systemBinary });
        expect(yield* resolver.inspect(overridden, environment)).toMatchObject({
          status: "ready",
          version: null,
        });
        const custom = yield* resolver.resolve(overridden, "/workspace", environment);
        expect(custom.spawn.command).toBe(systemBinary);
        expect(custom.spawn.args).toEqual(["acp"]);
        expect(requests).toEqual([registryUrl]);

        yield* resolver.prepare({ agentId: "example-agent" });
        const resolved = yield* resolver.resolve(settings(), "/workspace", environment);
        expect(resolved.spawn.command).not.toBe(systemBinary);
        expect(yield* fileSystem.readFileString(resolved.spawn.command)).toBe(
          "#!/bin/sh\necho managed\n",
        );
        expect(yield* fileSystem.readFileString(systemBinary)).toBe("#!/bin/sh\necho system\n");

        const inspection = yield* resolver.inspect(settings(), environment);
        expect(inspection).toMatchObject({
          status: "ready",
          distribution: "binary",
          version: "1.2.3",
        });

        expect(requests).toEqual([registryUrl, registryUrl, archiveUrl]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          layerResolver((request) => {
            requests.push(request.url);
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                request.url === registryUrl
                  ? new Response(makeRegistry(agent))
                  : new Response(binaryBytes.buffer as ArrayBuffer),
              ),
            );
          }),
        ),
      );
    },
  );

  it.effect("installs a tar archive with a root entry and a listing larger than 1 MiB", () => {
    const downloadUrl = "https://registry.test/agent.tar.gz";
    const agent = makeAgent({
      binary: { "linux-x86_64": { archive: downloadUrl, cmd: "./agent" } },
    });
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-acp-root-entry-" });
      const source = `${cacheDir}/source`;
      yield* fileSystem.makeDirectory(source);
      yield* fileSystem.writeFileString(`${source}/agent`, "#!/bin/sh\necho managed\n");
      // 5,000 long names list past the generic 1 MiB command output cap.
      const entries = `${source}/entries`;
      yield* fileSystem.makeDirectory(entries);
      yield* Effect.forEach(
        Array.from({ length: 5_000 }, (_, index) => index),
        (index) => fileSystem.writeFileString(`${entries}/${index}-${"e".repeat(240)}`, ""),
        { concurrency: 16 },
      );
      const archivePath = `${cacheDir}/agent.tar.gz`;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const tar = yield* spawner.spawn(
        ChildProcess.make("tar", ["-czf", archivePath, "-C", source, "."]),
      );
      expect(yield* tar.exitCode).toBe(0);
      const archive = yield* fileSystem.readFile(archivePath);
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      }).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                request.url === registryUrl
                  ? new Response(makeRegistry(agent))
                  : new Response(archive),
              ),
            ),
          ),
        ),
      );
      yield* resolver.prepare({ agentId: agent.id });
      const resolved = yield* resolver.resolve(settings(), "/workspace", {});
      expect(resolved.spawn.command).toBe(
        yield* fileSystem.realPath(`${cacheDir}/tools/example-agent/1.2.3/linux-x86_64/agent`),
      );
      expect(yield* fileSystem.readFileString(resolved.spawn.command)).toBe(
        "#!/bin/sh\necho managed\n",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          TestProviderHost.layer().pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Architecture, "x64"),
      Effect.provideService(HostProcess.LinuxLibc, "gnu"),
    );
  });

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "leaves the mode of a file outside the install root when the command links to it",
    () => {
      const downloadUrl = "https://registry.test/agent.tar.gz";
      const agent = makeAgent({
        binary: { "linux-x86_64": { archive: downloadUrl, cmd: "./agent" } },
      });
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-acp-outside-link-",
        });
        const outsideFile = `${cacheDir}/outside`;
        yield* fileSystem.writeFileString(outsideFile, "private\n");
        yield* fileSystem.chmod(outsideFile, 0o600);
        const source = `${cacheDir}/source`;
        yield* fileSystem.makeDirectory(source);
        yield* fileSystem.symlink(outsideFile, `${source}/agent`);
        const archivePath = `${cacheDir}/agent.tar.gz`;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const tar = yield* spawner.spawn(
          ChildProcess.make("tar", ["-czf", archivePath, "-C", source, "agent"]),
        );
        expect(yield* tar.exitCode).toBe(0);
        const archive = yield* fileSystem.readFile(archivePath);
        const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
          cacheDir,
          toolsDir: `${cacheDir}/tools`,
          registryUrl,
        }).pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  request.url === registryUrl
                    ? new Response(makeRegistry(agent))
                    : new Response(archive),
                ),
              ),
            ),
          ),
        );

        const error = yield* resolver.prepare({ agentId: agent.id }).pipe(Effect.flip);

        expect(error.reason).toBe("archive_invalid");
        expect((yield* fileSystem.stat(outsideFile)).mode & 0o777).toBe(0o600);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            TestProviderHost.layer().pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
        ),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Architecture, "x64"),
        Effect.provideService(HostProcess.LinuxLibc, "gnu"),
      );
    },
  );

  it.effect("searches compatible agents with deterministic ranking and bounded metadata", () => {
    const exact = {
      ...makeAgent({ npx: { package: "@example/acp@1.2.3" } }),
      id: "codex-acp",
      name: "Codex",
      authors: ["OpenAI", "Zed Industries"],
      license: "Apache-2.0",
      website: "https://example.test/codex",
      repository: "https://example.test/codex/source",
      icon: "https://example.test/codex.svg",
    } satisfies AcpRegistrySupport.AcpRegistryAgent;
    const descriptionMatch = {
      ...makeAgent({ npx: { package: "other-agent@1.2.3" } }),
      id: "other-agent",
      name: "Other Agent",
      description: "An adapter for Codex workflows",
    } satisfies AcpRegistrySupport.AcpRegistryAgent;
    const incompatible = {
      ...makeAgent({
        binary: {
          "darwin-aarch64": { archive: archiveUrl, cmd: "agent" },
        },
      }),
      id: "darwin-only",
      name: "Codex Darwin",
    } satisfies AcpRegistrySupport.AcpRegistryAgent;

    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-search-",
      });
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      }).pipe(
        // npm is not on PATH; its agents must still be listed.
        Effect.provideService(SpawnExecutableResolution, async () => undefined),
      );
      const result = yield* resolver.search({ query: "codex" });

      expect(result.agents.map((agent) => agent.id)).toEqual(["codex-acp", "other-agent"]);
      expect(result.agents[0]).toMatchObject({
        authors: ["OpenAI", "Zed Industries"],
        distribution: "npx",
        integrity: "registry",
        license: "Apache-2.0",
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  version: "1.0.0",
                  agents: [descriptionMatch, incompatible, exact],
                }),
              ),
            ),
          ),
        ),
      ),
    );
  });

  it.effect("discards registry agents with blank names or unsafe versions", () => {
    const distribution = {
      binary: {
        "linux-x86_64": { archive: archiveUrl, cmd: "example-agent" },
      },
    } satisfies AcpRegistrySupport.AcpRegistryAgent["distribution"];
    const valid = makeAgent(distribution);
    const blankName = { ...valid, id: "blank-name", name: "   " };
    const blankVersion = { ...valid, id: "blank-version", version: "\t" };
    const parentVersion = { ...valid, id: "parent-version", version: ".." };
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-blank-fields-",
      });
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      const result = yield* resolver.search({ query: "" });

      expect(result.agents.map((agent) => agent.id)).toEqual([valid.id]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  version: "1.0.0",
                  agents: [blankName, blankVersion, parentVersion, valid],
                }),
              ),
            ),
          ),
        ),
      ),
    );
  });

  it.effect("ignores unpinned runner recipes from the registry", () => {
    const agent = makeAgent({ npx: { package: "@example/acp@latest" } });
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-unpinned-",
      });
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      const result = yield* resolver.search({ query: "" });

      expect(result.agents).toEqual([]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistry(agent)))),
        ),
      ),
    );
  });

  it.effect("verifies declared SHA-256 before installing a binary", () => {
    const agent = makeAgent({
      binary: {
        "linux-x86_64": {
          archive: archiveUrl,
          cmd: "example-agent",
          sha256: "0".repeat(64),
        },
      },
    });
    const binaryBytes = new TextEncoder().encode("not the declared binary");

    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-checksum-",
      });
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      const error = yield* resolver.prepare({ agentId: agent.id }).pipe(Effect.flip);

      expect(error.reason).toBe("checksum_mismatch");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              request.url === registryUrl
                ? new Response(makeRegistry(agent))
                : new Response(binaryBytes.buffer as ArrayBuffer),
            ),
          ),
        ),
      ),
    );
  });

  it.effect("falls back to a valid cached registry index when refresh fails", () => {
    const agent = makeAgent({
      npx: {
        package: "@example/acp@1.2.3",
        args: ["--stdio"],
      },
    });
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-cache-",
      });
      const registryDirectory = `${cacheDir}/acp-registry`;
      yield* fileSystem.makeDirectory(registryDirectory, { recursive: true });
      yield* fileSystem.writeFileString(`${registryDirectory}/registry.json`, makeRegistry(agent));
      const toolchain = yield* makeFakeNpmToolchain(cacheDir);
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      const resolved = yield* resolver.resolve(settings(), "/workspace", toolchain.environment);

      expect(resolved.spawn).toMatchObject({
        command: toolchain.executablePath,
        args: ["--stdio"],
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("unavailable", { status: 503 })),
          ),
        ),
      ),
    );
  });

  it.effect("rejects unsafe command paths before downloading an archive", () => {
    const agent = makeAgent({
      binary: {
        "linux-x86_64": {
          archive: archiveUrl,
          cmd: "../outside",
        },
      },
    });
    const requests: Array<string> = [];
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-invalid-",
      });
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      const error = yield* resolver.resolve(settings(), "/workspace").pipe(Effect.flip);

      expect(error.reason).toBe("archive_invalid");
      expect(requests).toEqual([registryUrl]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) => {
          requests.push(request.url);
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(makeRegistry(agent))),
          );
        }),
      ),
    );
  });

  it.effect("uses the effective provider environment for inspection and resolution", () => {
    const agent = makeAgent({ npx: { package: "@example/acp@1.2.3" } });
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-effective-env-",
      });
      const registryDirectory = `${cacheDir}/acp-registry`;
      yield* fileSystem.makeDirectory(registryDirectory, { recursive: true });
      yield* fileSystem.writeFileString(`${registryDirectory}/registry.json`, makeRegistry(agent));
      const toolchain = yield* makeFakeNpmToolchain(cacheDir);

      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      const hostInspection = yield* resolver.inspect(settings());
      const providerEnvironment = toolchain.environment;
      const instanceInspection = yield* resolver.inspect(settings(), providerEnvironment);
      const resolved = yield* resolver.resolve(settings(), "/workspace", providerEnvironment);

      expect(hostInspection).toMatchObject({ status: "missing_runner", runner: "npm" });
      expect(instanceInspection).toMatchObject({ status: "ready", distribution: "npx" });
      expect(resolved.spawn).toMatchObject({
        command: toolchain.executablePath,
        env: { PATH: expect.stringMatching(new RegExp(`^${toolchain.globalBin}:`, "u")) },
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver(
          (request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, new Response(makeRegistry(agent)))),
          { PATH: "" },
        ),
      ),
    );
  });

  it.effect.each([
    { name: "registry", source: "registry", agentId: "example-agent", referenced: true },
    { name: "local command", source: "local", agentId: "example-agent", referenced: false },
  ] as const)(
    "checks $name references before uninstalling only managed binaries",
    ({ source, agentId, referenced }) => {
      return Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-acp-registry-uninstall-",
        });
        const agentRoot = `${cacheDir}/tools/example-agent`;
        const runnerCache = `${cacheDir}/external-npx-cache/example-agent/package.json`;
        yield* fileSystem.makeDirectory(`${agentRoot}/1.2.3/linux-x86_64`, { recursive: true });
        yield* fileSystem.writeFileString(`${agentRoot}/1.2.3/linux-x86_64/agent`, "binary");
        yield* fileSystem.makeDirectory(`${cacheDir}/external-npx-cache/example-agent`, {
          recursive: true,
        });
        yield* fileSystem.writeFileString(runnerCache, "{}");

        const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
          cacheDir,
          toolsDir: `${cacheDir}/tools`,
          registryUrl,
        });
        const hostSettings = yield* TestProviderHost.TestProviderHostSettings;
        const instanceId = ProviderInstanceId.make("uninstall-reference");
        yield* hostSettings.set({
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("acpRegistry"),
              displayName: "Uninstall reference",
              enabled: true,
              config: {
                agentId,
                commandPath: "/local/agent",
                ...(source ? { source } : {}),
              },
            },
          },
        });
        const first = yield* resolver.uninstallManagedBinary({ agentId: "example-agent" });
        expect(first).toEqual({ agentId: "example-agent", removed: !referenced });
        expect(yield* fileSystem.exists(agentRoot)).toBe(referenced);
        yield* hostSettings.set(DEFAULT_SERVER_SETTINGS);
        const second = yield* resolver.uninstallManagedBinary({ agentId: "example-agent" });

        expect(second).toEqual({ agentId: "example-agent", removed: referenced });
        expect(yield* resolver.uninstallManagedBinary({ agentId: "example-agent" })).toEqual({
          agentId: "example-agent",
          removed: false,
        });
        expect(yield* fileSystem.exists(agentRoot)).toBe(false);
        expect(yield* fileSystem.exists(runnerCache)).toBe(true);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          layerResolver((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, new Response("unused"))),
          ),
        ),
      );
    },
  );

  it.effect("resolves an installed agent while another agent's download is still running", () => {
    const slowArchiveUrl = "https://registry.test/slow-agent.bin";
    const agent = makeAgent({
      binary: { "linux-x86_64": { archive: archiveUrl, cmd: "./bin/example-agent" } },
    });
    const slowAgent = {
      ...agent,
      distribution: {
        binary: { "linux-x86_64": { archive: slowArchiveUrl, cmd: "./bin/slow-agent" } },
      },
      id: "slow-agent",
      name: "Slow Agent",
    };
    const binaryBytes = new TextEncoder().encode("#!/bin/sh\necho example\n");
    return Effect.gen(function* () {
      const downloadStarted = yield* Deferred.make<void>();
      const releaseDownload = yield* Deferred.make<void>();
      return yield* Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-acp-registry-parallel-install-",
        });
        const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
          cacheDir,
          toolsDir: `${cacheDir}/tools`,
          registryUrl,
        });

        yield* resolver.resolve(settings(), "/workspace");

        const prepareFiber = yield* resolver
          .prepare({ agentId: slowAgent.id })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(downloadStarted);

        const resolved = yield* resolver.resolve(settings(), "/workspace");
        expect(resolved.spawn.command).toContain(
          "/tools/example-agent/1.2.3/linux-x86_64/bin/example-agent",
        );
        expect(prepareFiber.pollUnsafe()).toBeUndefined();

        yield* Deferred.succeed(releaseDownload, undefined);
        expect(yield* Fiber.join(prepareFiber)).toMatchObject({ prepared: true });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          layerResolver((request) => {
            if (request.url === registryUrl) {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(JSON.stringify({ version: "1.0.0", agents: [slowAgent, agent] })),
                ),
              );
            }
            const response = HttpClientResponse.fromWeb(
              request,
              new Response(binaryBytes.buffer as ArrayBuffer),
            );
            if (request.url !== slowArchiveUrl) return Effect.succeed(response);
            return Deferred.succeed(downloadStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseDownload)),
              Effect.as(response),
            );
          }),
        ),
      );
    });
  });

  it.effect("answers from disk while the registry refresh runs, then honors a forced search", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cacheDir = yield* fs.makeTempDirectoryScoped();
      const agent = makeAgent({ npx: { package: "example-agent@1.2.3" } });
      yield* fs.makeDirectory(cacheDir + "/acp-registry");
      yield* fs.writeFileString(cacheDir + "/acp-registry/registry.json", makeRegistry(agent));
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let requests = 0;
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: cacheDir + "/tools",
        registryUrl,
      }).pipe(
        Effect.provide(
          layerResolver((request) =>
            Effect.gen(function* () {
              requests += 1;
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return HttpClientResponse.fromWeb(
                request,
                new Response(makeRegistry({ ...agent, version: requests + ".0.0" })),
              );
            }),
          ),
        ),
      );
      const search = (fresh = false) =>
        catalog
          .search({ query: "", fresh })
          .pipe(Effect.map((result) => result.agents[0]?.version));
      expect(yield* search()).toBe("1.2.3");
      yield* Deferred.await(started);
      expect(yield* search()).toBe("1.2.3");
      yield* Deferred.succeed(release, undefined);
      yield* catalog.refreshIndex({ maxAgeMs: 60_000 });
      expect(yield* search()).toBe("1.0.0");
      expect(yield* search(true)).toBe("2.0.0");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refreshes stale disk indexes with max-age, offline backoff, and invalidation", () => {
    const v1 = makeAgent({ npx: { package: "example-agent@1.0.0" } });
    const v2 = {
      ...makeAgent({ npx: { package: "example-agent@2.0.0" } }),
      version: "2.0.0",
    };
    let currentAgent = v2;
    let failNetwork = false;
    let requests = 0;

    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-refresh-index-",
      });
      yield* fileSystem.makeDirectory(`${cacheDir}/acp-registry`, { recursive: true });
      yield* fileSystem.writeFileString(`${cacheDir}/acp-registry/registry.json`, makeRegistry(v1));

      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });

      expect(yield* resolver.inspect(settings())).toMatchObject({
        status: "ready",
        version: "1.2.3",
      });
      expect(requests).toBe(0);

      // Cold disk cache has no network timestamp, so refreshIndex fetches v2.
      expect(yield* resolver.refreshIndex({ maxAgeMs: 60_000, failureBackoffMs: 10_000 })).toBe(
        true,
      );
      expect(requests).toBe(1);
      expect(yield* resolver.inspect(settings())).toMatchObject({
        status: "ready",
        version: "2.0.0",
      });

      // Within maxAgeMs, no network call happens.
      expect(yield* resolver.refreshIndex({ maxAgeMs: 60_000, failureBackoffMs: 10_000 })).toBe(
        false,
      );
      expect(requests).toBe(1);

      // After invalidateIndex, an offline failure preserves in-memory v2 and backs off.
      yield* resolver.invalidateIndex();
      failNetwork = true;
      expect(yield* resolver.refreshIndex({ maxAgeMs: 60_000, failureBackoffMs: 10_000 })).toBe(
        false,
      );
      expect(requests).toBe(2);
      expect(yield* resolver.inspect(settings())).toMatchObject({
        status: "ready",
        version: "2.0.0",
      });

      // Within failureBackoffMs, repeated background refreshes do not hammer the network.
      expect(yield* resolver.refreshIndex({ maxAgeMs: 60_000, failureBackoffMs: 10_000 })).toBe(
        false,
      );
      expect(requests).toBe(2);

      // Explicit invalidateIndex clears backoff so the next refresh retries immediately.
      failNetwork = false;
      currentAgent = {
        ...makeAgent({ npx: { package: "example-agent@2.0.0", args: ["--flag"] } }),
        version: "2.0.0",
      };
      yield* resolver.invalidateIndex();
      expect(yield* resolver.refreshIndex({ maxAgeMs: 60_000, failureBackoffMs: 10_000 })).toBe(
        true,
      );
      expect(requests).toBe(3);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerResolver((request) => {
          requests += 1;
          if (failNetwork) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(null, { status: 503 })),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(makeRegistry(currentAgent))),
          );
        }),
      ),
    );
  });
});

describe("acpRegistryManagedBinaryDirectories", () => {
  it.effect("lists managed package and binary command directories", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-bins-",
      });
      const install = (agent: string, version: string, target: string, commandDirectory = "") =>
        fileSystem.makeDirectory(
          path.join(cacheDir, "tools", agent, version, target, commandDirectory),
          { recursive: true },
        );
      yield* install("kimi", "1.49.0", "linux-x86_64", "bin");
      yield* install("kimi", "1.50.0", "linux-x86_64", "cmd");
      yield* install("kimi", "1.50.0", "darwin-aarch64");
      yield* install("other-agent", "0.2.0", "darwin-aarch64");
      const globalBin = path.join(cacheDir, "tools", "gemini", "0.56.0", "npm", "bin");
      const geminiCommand = path.join(globalBin, "gemini");
      const receiptsDirectory = path.join(cacheDir, "acp-registry", "package-installs");
      yield* fileSystem.makeDirectory(globalBin, { recursive: true });
      yield* fileSystem.makeDirectory(receiptsDirectory, { recursive: true });
      yield* fileSystem.writeFileString(geminiCommand, "#!/bin/sh\n");
      yield* fileSystem.chmod(geminiCommand, 0o755);
      yield* fileSystem.writeFileString(
        path.join(receiptsDirectory, "gemini.json"),
        encodeUnknownJson({
          agentId: "gemini",
          agentVersion: "0.56.0",
          distribution: "npx",
          packageSpec: "@google/gemini-cli@0.56.0",
          managerPath: "/usr/bin/npm",
          binDirectory: globalBin,
          executablePath: geminiCommand,
          packageRoot: path.join(
            cacheDir,
            "tools",
            "gemini",
            "0.56.0",
            "npm",
            "lib",
            "node_modules",
            "@google",
            "gemini-cli",
          ),
          packageVersion: "0.56.0",
        }),
      );
      yield* fileSystem.writeFileString(
        path.join(cacheDir, "acp-registry", "registry.json"),
        encodeUnknownJson({
          version: "1.0.0",
          agents: [
            {
              ...makeAgent({
                binary: {
                  "linux-x86_64": { archive: archiveUrl, cmd: "bin/kimi" },
                },
              }),
              id: "kimi",
              name: "Kimi",
              version: "1.49.0",
            },
            {
              ...makeAgent({
                binary: {
                  "linux-x86_64": { archive: archiveUrl, cmd: "cmd/kimi" },
                },
              }),
              id: "kimi",
              name: "Kimi",
              version: "1.50.0",
            },
          ],
        }),
      );

      const directories = yield* AcpRegistrySupport.acpRegistryManagedBinaryDirectories({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
        platform: "linux",
        architecture: "x64",
      });
      expect(directories).toEqual([
        globalBin,
        path.join(cacheDir, "tools", "kimi", "1.50.0", "linux-x86_64", "cmd"),
        path.join(cacheDir, "tools", "kimi", "1.49.0", "linux-x86_64", "bin"),
      ]);

      const missing = yield* AcpRegistrySupport.acpRegistryManagedBinaryDirectories({
        cacheDir: path.join(cacheDir, "does-not-exist"),
        toolsDir: path.join(cacheDir, "does-not-exist", "tools"),
        platform: "linux",
        architecture: "x64",
      });
      expect(missing).toEqual([]);
    }).pipe(
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Effect.provideService(HostProcess.LinuxLibc, "gnu"),
    ),
  );
});

describe("on a Windows host", () => {
  it.effect("resolves local executables under the configured Windows user directories", () => {
    const resolve = vi.fn(async (executable: string) => executable);
    return Effect.gen(function* () {
      const cacheDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const path = yield* Path.Path;
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
        registryUrl,
      });
      const environment = {
        UserProfile: "C:/Users/remote",
        LocalAppData: path.join(cacheDir, "redirected AppData"),
        Path: "",
      };
      const localSettings = settings({
        source: "local",
        commandPath: "%LOCALAPPDATA%/vendor/agent.exe",
      });
      const executable = path.join(environment.LocalAppData, "vendor", "agent.exe");

      expect((yield* catalog.inspect(localSettings, environment)).status).toBe("ready");
      expect(resolve).toHaveBeenLastCalledWith(executable, "win32", environment);

      const resolved = yield* catalog.resolve(localSettings, cacheDir, environment);
      expect(resolved.spawn.command).toBe(executable);
      expect(resolved.spawn.shell).toBe(false);

      yield* catalog.inspect(
        settings({
          source: "local",
          commandPath: "~/tools/agent.exe",
        }),
        environment,
      );
      expect(resolve).toHaveBeenLastCalledWith(
        path.join(environment.UserProfile, "tools", "agent.exe"),
        "win32",
        environment,
      );
    }).pipe(
      Effect.provideService(SpawnExecutableResolution, resolve),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provide(layerResolver(() => Effect.die("no network"))),
    );
  });

  it.effect(
    "uses a complete DeepSeek desktop installation only when dsh is missing from PATH",
    () => {
      const resolve = vi.fn<() => Promise<string | undefined>>(async () => undefined);
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cacheDir = yield* fs.makeTempDirectoryScoped();
        const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
          cacheDir,
          toolsDir: path.join(cacheDir, "tools"),
          registryUrl,
        });
        const environment = { LocalAppData: cacheDir };
        const resources = path.join(cacheDir, "Programs/DeepSeek Harness/resources");
        const node = path.join(resources, "runtime/primary-runtime/dependencies/node/bin/node.exe");
        const script = path.join(resources, "app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js");
        const local = settings({
          source: "local",
          commandPath: "dsh",
          commandArgs: ["--profile", "acp"],
        });
        for (const file of [node, script]) {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
          yield* fs.writeFileString(file, "");
        }

        const preferred = path.join(cacheDir, "path", "dsh.exe");
        resolve.mockResolvedValueOnce(preferred);
        expect((yield* catalog.resolve(local, cacheDir, environment)).spawn.command).toBe(
          preferred,
        );
        expect((yield* catalog.inspect(local, environment)).status).toBe("ready");
        expect((yield* catalog.resolve(local, cacheDir, environment)).spawn).toMatchObject({
          command: node,
          args: [script, "--profile", "acp"],
          shell: false,
        });

        // Stop at the process boundary and check the probe cannot persist sessions in the user's history.
        let patch = "";
        let contents = "";
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (!ChildProcess.isStandardCommand(command))
              return yield* Effect.die("unexpected pipe");
            expect(command.args.slice(0, 4)).toEqual([script, "--profile", "acp", "--patch"]);
            patch = String(command.args[4]);
            contents = yield* fs.readFileString(patch);
            return yield* PlatformError.systemError({
              _tag: "NotFound",
              module: "ChildProcess",
              method: "spawn",
            });
          }),
        );
        yield* probeAcpRegistryConfiguration({
          instanceId: ProviderInstanceId.make("desktop-dsh"),
          settings: local,
          cwd: cacheDir,
          environment,
        }).pipe(
          Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.ignore,
        );
        expect(yield* decodeUnknownJson(contents)).toContainEqual({
          id: "session-persistence-jsonl",
          config: { root: path.join(path.dirname(patch), "sessions") },
        });
        expect(yield* fs.exists(patch)).toBe(false);

        // The `acp` shorthand and a hand-entered node + bin.js setup must be isolated too.
        for (const variant of [
          { commandPath: "dsh", commandArgs: ["acp"] },
          { commandPath: node, commandArgs: [script, "--profile", "acp"] },
        ]) {
          let args: ReadonlyArray<string> = [];
          if (variant.commandPath === node) resolve.mockResolvedValueOnce(node);
          yield* probeAcpRegistryConfiguration({
            instanceId: ProviderInstanceId.make("desktop-dsh"),
            settings: settings({ source: "local", ...variant }),
            cwd: cacheDir,
            environment,
          }).pipe(
            Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
            Effect.provideService(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make((command) =>
                Effect.gen(function* () {
                  if (ChildProcess.isStandardCommand(command)) args = command.args.map(String);
                  return yield* PlatformError.systemError({
                    _tag: "NotFound",
                    module: "ChildProcess",
                    method: "spawn",
                  });
                }),
              ),
            ),
            Effect.ignore,
          );
          expect(args).toContain("--patch");
        }

        for (const file of [script, node]) {
          yield* fs.remove(file);
          expect((yield* catalog.inspect(local, environment)).status).toBe("missing_runner");
          expect((yield* Effect.flip(catalog.resolve(local, cacheDir, environment))).reason).toBe(
            "runner_unavailable",
          );
          yield* fs.writeFileString(file, "");
        }
      }).pipe(
        Effect.provideService(SpawnExecutableResolution, resolve),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provide(layerResolver(() => Effect.die("no network"))),
      );
    },
  );

  it.effect("starts the packaged DeepSeek desktop app through its own dsh.cmd", () => {
    const resolve = vi.fn<() => Promise<string | undefined>>(async () => undefined);
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cacheDir = yield* fs.makeTempDirectoryScoped();
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
        registryUrl,
      });
      const environment = { LocalAppData: cacheDir };
      const root = path.join(cacheDir, "Programs/DeepSeek Harness");
      const app = path.join(root, "DeepSeek Harness.exe");
      const archive = path.join(root, "resources/app.asar");
      const launcher = path.join(root, "resources/runtime/cli/bin/dsh.cmd");
      const script = path.join(
        archive,
        "dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js",
      );
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      // deepseek-harness dsh-v0.4.0-rc.1, apps/desktop/cli/dsh.cmd
      yield* fs.writeFileString(
        launcher,
        [
          "@echo off",
          "setlocal DisableDelayedExpansion",
          'set "ELECTRON_RUN_AS_NODE=1"',
          '"%~dp0..\\..\\..\\..\\DeepSeek Harness.exe" --expose-internals "%~dp0..\\..\\..\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" %*',
          "exit /b %errorlevel%",
          "",
        ].join("\r\n"),
      );
      const local = settings({
        source: "local",
        commandPath: "dsh",
        commandArgs: ["--profile", "acp"],
      });
      yield* fs.writeFileString(app, "");
      expect((yield* catalog.inspect(local, environment)).status).toBe("missing_runner");
      yield* fs.writeFileString(archive, "");

      const expected = {
        command: app,
        args: ["--expose-internals", script, "--profile", "acp"],
        env: { ...environment, ELECTRON_RUN_AS_NODE: "1" },
        shell: false,
      };
      expect((yield* catalog.resolve(local, cacheDir, environment)).spawn).toMatchObject(expected);
      // Also when the launcher itself is on PATH or entered by hand.
      resolve.mockResolvedValueOnce(launcher);
      expect((yield* catalog.resolve(local, cacheDir, environment)).spawn).toMatchObject(expected);

      let args: ReadonlyArray<string> = [];
      yield* probeAcpRegistryConfiguration({
        instanceId: ProviderInstanceId.make("desktop-dsh"),
        settings: settings({ source: "local", commandPath: "dsh", commandArgs: ["acp"] }),
        cwd: cacheDir,
        environment,
      }).pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, catalog),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            if (ChildProcess.isStandardCommand(command)) args = command.args.map(String);
            return Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                module: "ChildProcess",
                method: "spawn",
              }),
            );
          }),
        ),
        Effect.ignore,
      );
      expect(args.slice(0, 4)).toEqual(["--expose-internals", script, "acp", "--patch"]);
    }).pipe(
      Effect.provideService(SpawnExecutableResolution, resolve),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provide(layerResolver(() => Effect.die("no network"))),
    );
  });

  it.effect("launches an npm JS shim with Node instead of rejecting the .cmd", () => {
    const resolve = vi.fn(async (executable: string) =>
      executable === "node" ? "C:/nodejs/node.exe" : executable,
    );
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped();
      const path = yield* Path.Path;
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
        registryUrl,
      });
      const shim = path.join(cacheDir, "dsh.cmd");
      yield* fileSystem.writeFileString(shim, NPM_DSH_SHIM);
      const localSettings = settings({
        source: "local",
        commandPath: shim,
        commandArgs: ["--profile", "acp"],
      });

      expect((yield* catalog.inspect(localSettings, {})).status).toBe("ready");
      const resolved = yield* catalog.resolve(localSettings, cacheDir, {});
      expect(resolved.spawn).toMatchObject({
        command: "C:/nodejs/node.exe",
        args: [
          path.join(cacheDir, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"),
          "--profile",
          "acp",
        ],
        shell: false,
      });

      yield* fileSystem.writeFileString(shim, "@ECHO off\r\ncall other.bat %*\r\n");
      const rejected = yield* Effect.flip(catalog.resolve(localSettings, cacheDir, {}));
      expect(rejected.reason).toBe("runner_unavailable");
    }).pipe(
      Effect.provideService(SpawnExecutableResolution, resolve),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provide(layerResolver(() => Effect.die("no network"))),
    );
  });

  it.effect("resolves a relative npm shim from the server directory, not the project", () => {
    const resolve = vi.fn(async (executable: string) =>
      executable === "node" ? "C:/nodejs/node.exe" : executable,
    );
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped();
      const path = yield* Path.Path;
      const catalog = yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: path.join(cacheDir, "tools"),
        registryUrl,
      });
      const shim = path.join(cacheDir, "npm", "dsh.cmd");
      yield* fileSystem.makeDirectory(path.dirname(shim), { recursive: true });
      yield* fileSystem.writeFileString(shim, NPM_DSH_SHIM);
      const localSettings = settings({
        source: "local",
        commandPath: path.relative(process.cwd(), shim),
      });

      expect((yield* catalog.inspect(localSettings, {})).status).toBe("ready");
      const project = path.join(cacheDir, "project");
      const resolved = yield* catalog.resolve(localSettings, project, {});
      const script = resolved.spawn.args[0]!;
      expect(path.isAbsolute(script)).toBe(true);
      expect(path.relative(path.dirname(shim), script).startsWith("..")).toBe(false);
    }).pipe(
      Effect.provideService(SpawnExecutableResolution, resolve),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provide(layerResolver(() => Effect.die("no network"))),
    );
  });

  // Node's report walks worker threads and can corrupt the heap on Windows (nodejs/node#67133).
  it.effect("never builds a Node diagnostic report to detect Linux libc", () => {
    const getReport = vi.spyOn(process.report, "getReport");
    return Effect.gen(function* () {
      const cacheDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      yield* AcpRegistrySupport.acpRegistryManagedBinaryDirectories({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        platform: "win32",
        architecture: "x64",
      });
      expect(getReport).not.toHaveBeenCalled();
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          TestProviderHost.layer().pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("no network")),
          ),
        ),
      ),
      Effect.ensuring(Effect.sync(() => getReport.mockRestore())),
    );
  });
});

// What `npm install -g @deepseek-ai/dsh` writes on Windows (npm's cmd-shim).
const NPM_DSH_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  "",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
  "",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" %*',
  "",
].join("\r\n");
