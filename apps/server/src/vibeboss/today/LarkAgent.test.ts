import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Settings from "../../serverSettings.ts";
import * as Agent from "./LarkAgent.ts";
import * as Today from "./Today.ts";

const oldPreset = "~/Library/Application Support/doubao_cli/app/current/doubao";
const instanceId = ProviderInstanceId.make("office");

it.effect(
  "uses the same corrected Windows preset for ACP and sign-in, preserving custom paths",
  () =>
    Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const config = (yield* settings.getSettings).providerInstances[instanceId]?.config;
      assert.deepEqual(config, {
        source: "local",
        commandPath: "%LOCALAPPDATA%/doubao_cli/app/current/doubao.exe",
        commandArgs: ["acp", "serve"],
      });
      assert.deepEqual(yield* Today.doubaoAgent, {
        added: true,
        automatic: false,
        binary: String.raw`D:\用户 数据\doubao_cli\app\current\doubao.exe`,
      });
      const custom = String.raw`D:\Program Files\Work\doubao.exe`;
      yield* settings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("acpRegistry"),
            config: { source: "local", commandPath: custom },
          },
        },
      });
      assert.strictEqual((yield* Today.doubaoAgent).binary, custom);
    }).pipe(
      Effect.provide(
        Settings.layerTest({
          providerInstances: {
            [instanceId]: {
              driver: "acpRegistry",
              config: { source: "local", commandPath: oldPreset, commandArgs: ["acp", "serve"] },
            },
          },
        }),
      ),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, { LocalAppData: String.raw`D:\用户 数据` }),
    ),
);

it.effect("resolves defaults and home-relative CLI paths on the host", () =>
  Effect.gen(function* () {
    const win = (command?: string) =>
      Agent.resolveBinary(command).pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Environment, { USERPROFILE: String.raw`C:\Users\Alice` }),
      );
    const expected = String.raw`C:\Users\Alice\AppData\Local\doubao_cli\app\current\doubao.exe`;
    assert.strictEqual(yield* win(), expected);
    assert.strictEqual(yield* win(oldPreset), expected);
    assert.strictEqual(
      yield* win("~\\Tools\\doubao.exe"),
      String.raw`C:\Users\Alice\Tools\doubao.exe`,
    );
    const bare = String.raw`D:\Program Files\Work\doubao`;
    assert.strictEqual(
      yield* win(bare).pipe(
        Effect.provideService(SpawnExecutableResolution, async (command) =>
          command === bare ? `${bare}.EXE` : undefined,
        ),
      ),
      `${bare}.EXE`,
    );
    assert.strictEqual(
      yield* Agent.resolveBinary(),
      "/Users/test/Library/Application Support/doubao_cli/app/current/doubao",
    );
    assert.strictEqual(yield* Agent.resolveBinary("~/bin/doubao"), "/Users/test/bin/doubao");
    assert.strictEqual(
      yield* Agent.resolveBinary(oldPreset).pipe(
        Effect.provideService(HostProcess.Environment, {}),
      ),
      "/Users/test/Library/Application Support/doubao_cli/app/current/doubao",
    );
  }).pipe(
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.HomeDirectory, "/Users/test"),
    Effect.provideService(HostProcess.Environment, { HOME: "/Users/test" }),
  ),
);

it("keeps the drive and spaces when reading QR image paths from CLI output", () => {
  for (const file of [
    String.raw`C:\Users\Alice\AppData\Local\Temp\qrcode.png`,
    String.raw`C:\Users\张 三\AppData\Local\Temp\qrcode.png`,
    "C:/Users/Alice/Temp/qrcode.png",
    "/tmp/qrcode.png",
  ]) {
    assert.strictEqual(Agent.qrImagePath(`QR code: "${file}"\r\n`), file);
  }
});

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "does not reuse sign-in status when switching to another CLI",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const first = path.join(dir, "signed-in");
      const second = path.join(dir, "signed-out");
      yield* fs.writeFileString(first, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      yield* fs.writeFileString(second, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
      assert.isTrue((yield* Effect.promise(() => Agent.loginState(first))).signedIn);
      assert.isFalse((yield* Effect.promise(() => Agent.loginState(second))).signedIn);
    }).pipe(Effect.provide(NodeServices.layer)),
);
