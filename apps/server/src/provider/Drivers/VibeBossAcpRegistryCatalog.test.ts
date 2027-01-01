import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import { probeAcpRegistryConfiguration } from "@t3tools/provider-acp-registry/testing";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";
import * as VibeBossAcpRegistryCatalog from "./VibeBossAcpRegistryCatalog.ts";

const settings = Schema.decodeSync(AcpRegistrySettings);
const decodeUnknownJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const windowsCatalog = VibeBossAcpRegistryCatalog.layer.pipe(
  Layer.provide(TestProviderHost.layer()),
  Layer.provide(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("no network")),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

describe("VibeBoss ACP catalog", () => {
  it.effect(
    "repairs a shadowed preset without taking over custom commands, even after an update",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "vb user " });
        const windows = (yield* HostProcess.Platform) === "win32";
        const root = path.join(home, ".vibeboss", "tools", "vendor", "deepseek");
        const local = settings({
          source: "local",
          commandPath: "dsh",
          commandArgs: ["--profile", "acp"],
        });
        const custom = path.join(home, "user.exe");
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog.pipe(
          Effect.provide(windowsCatalog),
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(SpawnExecutableResolution, () => custom),
          Effect.provideService(HostProcess.Platform, windows ? "win32" : "darwin"),
        );
        for (const release of ["v-abc123", "v-def456"]) {
          const node = path.join(root, release, windows ? "node.exe" : "bin/node");
          const script = path.join(
            root,
            release,
            windows ? "" : "lib",
            "node_modules/@deepseek-ai/dsh/lib/bin.js",
          );
          for (const file of [node, script]) {
            yield* fs.makeDirectory(path.dirname(file), { recursive: true });
            yield* fs.writeFileString(file, "");
          }
          yield* fs.writeFileString(path.join(root, "active"), release);
          const launch = (yield* catalog.resolve(local, home, {})).spawn;
          expect(launch).toMatchObject({
            command: node,
            args: [script, "--profile", "acp"],
            shell: false,
          });
          for (const override of [{ commandPath: custom }, { commandArgs: ["custom"] }]) {
            expect(
              (yield* catalog.resolve({ ...local, ...override }, home, {})).spawn.command,
            ).toBe(custom);
          }
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect(
    "uses a complete DeepSeek desktop installation only when dsh is missing from PATH",
    () => {
      const resolve = vi.fn<() => Promise<string | undefined>>(async () => undefined);
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cacheDir = yield* fs.makeTempDirectoryScoped();
        const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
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
        Effect.provide(windowsCatalog),
        Effect.provideService(SpawnExecutableResolution, resolve),
        Effect.provideService(HostProcess.Platform, "win32"),
      );
    },
  );

  it.effect("starts the packaged DeepSeek desktop app through its own dsh.cmd", () => {
    const resolve = vi.fn<() => Promise<string | undefined>>(async () => undefined);
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cacheDir = yield* fs.makeTempDirectoryScoped();
      const catalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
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
      Effect.provide(windowsCatalog),
      Effect.provideService(SpawnExecutableResolution, resolve),
      Effect.provideService(HostProcess.Platform, "win32"),
    );
  });
});
