import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CLOUDFLARED_VERSION } from "@t3tools/shared/relayClient";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { makeLease } from "./FreeTunnelLease.ts";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DailyActivity from "./DailyActivity.ts";
import * as MobileAccess from "./MobileAccess.ts";

const local = new URL("http://127.0.0.1:3773");
const fakeHttp = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      Response.json({
        environmentId: new URL(request.url).hostname === "wrong.example.org" ? "other" : "mine",
        label: "VibeBoss",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "0.1.9",
        capabilities: { repositoryIdentity: true },
      }),
    ),
  ),
);

it.effect("requires the public descriptor to identify this computer", () =>
  Effect.gen(function* () {
    assert.equal(
      yield* MobileAccess.probeMobileEndpoint(local.origin, "phone.example.org"),
      "online",
    );
    assert.equal(
      yield* MobileAccess.probeMobileEndpoint(local.origin, "wrong.example.org"),
      "wrong-server",
    );
  }).pipe(Effect.provideService(HttpClient.HttpClient, fakeHttp)),
);

it.effect(
  "protects the token and port while supervising restarts, transport fallback and shutdown",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      const executable = baseDir + "/cloudflared";
      yield* fs.writeFileString(executable, "mock");
      yield* fs.chmod(executable, 0o755);
      const config = DesktopConfig.layerTest({
        T3CODE_HOME: baseDir,
        T3CODE_CLOUDFLARED_PATH: executable,
      });
      const environment = DesktopEnvironment.layer({
        dirname: "/repo/apps/desktop/src",
        homeDirectory: baseDir,
        platform: "darwin",
        processArch: "arm64",
        appVersion: "1.2.3",
        appPath: "/repo",
        isPackaged: true,
        resourcesPath: "/missing",
        runningUnderArm64Translation: false,
      }).pipe(Layer.provide(config));
      const started = yield* Queue.unbounded<{
        command: ChildProcess.StandardCommand;
        exit: Deferred.Deferred<ChildProcessSpawner.ExitCode>;
        output: Queue.Queue<Uint8Array>;
      }>();
      let nextPid = 123;
      let stopped = 0;
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (!ChildProcess.isStandardCommand(command))
            return yield* Effect.die("unexpected pipeline");
          const version = command.args[0] === "version";
          const exit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
          const output = yield* Queue.unbounded<Uint8Array>();
          if (!version) {
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                stopped++;
              }),
            );
            yield* Queue.offer(started, { command, exit, output });
          }
          const exitCode = ChildProcessSpawner.ExitCode(0);
          const stdout = Stream.make(
            new TextEncoder().encode(
              "cloudflared version " + CLOUDFLARED_VERSION + " (built 2026-01-01)\n",
            ),
          );
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(nextPid++),
            exitCode: version ? Effect.succeed(exitCode) : Deferred.await(exit),
            exitStatus: version ? Effect.succeed({ _tag: "Exited", code: exitCode }) : Effect.never,
            isRunning: Effect.succeed(!version),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout,
            stderr: Stream.empty,
            all: version ? stdout : Stream.fromQueue(output),
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );
      const token = "synthetic-token";
      const deps = Layer.mergeAll(
        DailyActivity.layerDisabled,
        ElectronWindow.layer,
        environment,
        config,
        DesktopManagedPolicy.layerTest(),
        Layer.succeed(ElectronPowerMonitor.ElectronPowerMonitor, {
          ...ElectronPowerMonitor.make,
          onSimpleEvent: () => Effect.void,
        }),
        NodeCrypto.layer,
        Layer.succeed(HttpClient.HttpClient, fakeHttp),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
          isEncryptionAvailable: Effect.succeed(true),
          selectedStorageBackend: Effect.succeedNone,
          encryptString: (value) =>
            Effect.sync(() => {
              assert.equal(value, token);
              return new Uint8Array([7, 4]);
            }),
          decryptString: (data) =>
            Effect.sync(() => {
              assert.deepEqual([...data], [7, 4]);
              return token;
            }),
        }),
      );
      yield* Effect.gen(function* () {
        const access = yield* MobileAccess.MobileAccess;
        yield* access.backendChanged(local);
        assert.equal(
          (yield* access.execute({
            action: "enable",
            domain: "bad.example.org/?host=other",
            token,
          })).phase,
          "invalid",
        );
        const enabled = yield* access.execute({
          action: "enable",
          domain: "https://phone.example.org/",
          token,
        });
        assert.equal(enabled.domain, "phone.example.org");
        assert.notInclude(JSON.stringify(enabled), token);
        const { command } = yield* Queue.take(started);
        assert.equal(command.options.env?.TUNNEL_TOKEN, token);
        assert.notInclude(command.args.join(" "), token);
        assert.equal(command.args.at(-1), "run");
        const file = baseDir + "/userdata/vibeboss-mobile-access.json";
        const saved = yield* fs.readFileString(file);
        assert.notInclude(saved, token);
        assert.include(saved, "BwQ=");
        yield* access.backendChanged(null);
        assert.equal(stopped, 1);
        yield* access.backendChanged(new URL("http://127.0.0.1:3774"));
        assert.equal((yield* access.execute({ action: "status" })).phase, "port-changed");
        yield* access.backendChanged(local);
        const restored = yield* Queue.take(started);
        assert.equal(restored.command.options.env?.TUNNEL_TOKEN, token);
        yield* Deferred.succeed(restored.exit, ChildProcessSpawner.ExitCode(1));
        const restarted = yield* Queue.take(started);
        assert.notInclude(restarted.command.args, "--protocol");
        yield* Queue.offer(
          restarted.output,
          new TextEncoder().encode(
            'ERR Failed to dial a quic connection error="timeout: no recent network activity" connIndex=1\n'.repeat(
              30,
            ),
          ),
        );
        const fallback = yield* Queue.take(started);
        assert.deepEqual(fallback.command.args.slice(-3), ["--protocol", "http2", "run"]);
        assert.equal(fallback.command.options.env?.TUNNEL_TOKEN, token);
        assert.equal((yield* access.execute({ action: "disable" })).phase, "off");
        assert.equal(stopped, 4);
        yield* access.backendChanged(local);
        assert.isFalse((yield* access.execute({ action: "status" })).enabled);
        yield* access.execute({ action: "forget" });
        assert.isFalse(yield* fs.exists(file));
      }).pipe(Effect.provide(MobileAccess.layer.pipe(Layer.provideMerge(deps))));
    }).pipe(Effect.provide(NodeServices.layer)),
);

const leaseStorage = (
  encryptString: ElectronSafeStorage.ElectronSafeStorage["Service"]["encryptString"],
) =>
  Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
    isEncryptionAvailable: Effect.succeed(true),
    selectedStorageBackend: Effect.succeedNone,
    encryptString,
    decryptString: () => Effect.die("Lease bookkeeping must not decrypt connector credentials"),
  });

const readGeneration = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ generation: Schema.Int })),
);

it.effect(
  "recovers an unacknowledged port change across restart without releasing a replacement",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      for (const sameLease of [true, false]) {
        const stateDir = yield* fs.makeTempDirectoryScoped();
        const retrying = yield* Deferred.make<void>();
        const sent = yield* Queue.unbounded<number>();
        let committed = false;
        const http = HttpClient.make((req) =>
          Effect.gen(function* () {
            const reply = (data: unknown, status = 200) =>
              HttpClientResponse.fromWeb(req, Response.json(data, { status }));
            const path = new URL(req.url).pathname;
            const body =
              req.body._tag === "Uint8Array" ? new TextDecoder().decode(req.body.body) : "";
            if (path.endsWith("/tunnel-proof")) return reply({ body, proof: "test-only" });
            if (path === "/v1/machines")
              return reply({
                status: "registered",
                generation: committed ? 4 : 3,
                leaseId: committed && !sameLease ? "replacement" : "original",
              });
            if (path.endsWith("/claim")) {
              committed = true;
              return HttpClientResponse.fromWeb(req, new Response(null, { status: 200 }));
            }
            const { generation } = readGeneration(body);
            yield* Queue.offer(sent, generation);
            if (generation === 4) return reply({ status: "released", generation: 5 });
            return reply({ error: "stale-generation" }, 409);
          }),
        );
        const open = makeLease({
          stateDir,
          packaged: false,
          set: (phase) =>
            phase === "retrying"
              ? Deferred.succeed(retrying, undefined).pipe(Effect.asVoid)
              : Effect.void,
          run: () => Effect.die("lost reply cannot start a connector"),
        }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provide(
            Layer.mergeAll(
              DesktopConfig.layerTest({ VIBEBOSS_TUNNEL_ISSUER: "http://127.0.0.1:48454" }),
              leaseStorage(() => Effect.die("A lost reply has no credentials to encrypt")),
            ),
          ),
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const lease = yield* open;
            yield* lease.load(local.origin, "test-only");
            yield* lease.enable;
            yield* lease.start({ lease: "test", until: 21600000 });
            yield* Deferred.await(retrying);
            yield* lease.load("");
            yield* lease.stop;
            assert.isTrue(lease.snapshot().pendingRelease);
          }),
        );
        const restarted = yield* open;
        yield* restarted.load(local.origin, "test-only");
        assert.equal(yield* Queue.take(sent), 3);
        yield* TestClock.adjust("5 seconds");
        assert.equal(yield* Queue.take(sent), sameLease ? 4 : 3);
        if (!sameLease) assert.isTrue(restarted.snapshot().pendingRelease);
      }
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("keeps a full lease enabled, retries, and reclaims the original address on resume", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const attempts = yield* Queue.unbounded<string>();
    const address = "vb-" + "c".repeat(32) + ".tunnel.test";
    const random = yield* SecureRandom.SecureRandom;
    const connection = yield* random.uuidV4();
    let full = true;
    let generation = 0;
    const http = HttpClient.make((req) =>
      Effect.sync(() => {
        const path = new URL(req.url).pathname;
        const reply = (data: unknown, status = 200) =>
          HttpClientResponse.fromWeb(req, Response.json(data, { status }));
        if (path.endsWith("/tunnel-proof")) return reply({ body: "{}", proof: "test-only" });
        if (path.endsWith("/machines")) return reply({ status: "registered", generation });
        if (path.endsWith("/claim"))
          return full
            ? reply({ error: "full" }, 409)
            : reply({ status: "ready", generation, hostname: address, connectorToken: connection });
        if (path.endsWith("/renew")) return reply({ error: "stale-generation" }, 409);
        return reply({ status: "released", generation: generation + 1 });
      }),
    );
    const open = makeLease({
      stateDir,
      packaged: false,
      set: (phase) =>
        phase === "full" ? Queue.offer(attempts, phase).pipe(Effect.asVoid) : Effect.void,
      run: (config) => Queue.offer(attempts, config.domain).pipe(Effect.andThen(Effect.never)),
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provide(
        Layer.mergeAll(
          DesktopConfig.layerTest({ VIBEBOSS_TUNNEL_ISSUER: "http://127.0.0.1:48454" }),
          leaseStorage(() => Effect.succeed(new Uint8Array([1]))),
        ),
      ),
    );
    const lease = yield* open;
    yield* lease.load(local.origin, "test-only");
    yield* lease.enable;
    yield* lease.start({ lease: yield* random.uuidV4(), until: 21600000 });
    assert.equal(yield* Queue.take(attempts), "full");
    assert.isTrue(lease.snapshot().enabled);
    assert.isTrue(lease.snapshot().enrolled);
    full = false;
    yield* TestClock.adjust("60 seconds");
    assert.equal(yield* Queue.take(attempts), address);
    generation++;
    lease.resume();
    assert.equal(yield* Queue.take(attempts), address);
    yield* lease.stop;
    assert.isFalse(lease.snapshot().enabled);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.each(["5", "240", "Thu, 01 Jan 1970 00:04:01 GMT"])(
  "serializes outage and wake-up checks behind renewal retries (Retry-After %s)",
  (after) =>
    Effect.gen(function* () {
      const stateDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const random = yield* SecureRandom.SecureRandom;
      const connection = yield* random.uuidV4();
      const ready = yield* Deferred.make<Effect.Effect<void>>();
      const attempts: number[] = [];
      let inFlight = 0,
        peak = 0;
      const http = HttpClient.make((req) =>
        Effect.gen(function* () {
          const path = new URL(req.url).pathname;
          const reply = (data: unknown) => HttpClientResponse.fromWeb(req, Response.json(data));
          if (path.endsWith("/tunnel-proof")) return reply({ body: "{}", proof: "test-only" });
          if (path.endsWith("/machines")) return reply({ status: "registered", generation: 0 });
          if (path.endsWith("/claim"))
            return reply({
              status: "ready",
              generation: 0,
              hostname: "vb-" + "a".repeat(32) + ".tunnel.test",
              connectorToken: connection,
            });
          assert.isTrue(path.endsWith("/renew"));
          attempts.push(yield* Clock.currentTimeMillis);
          peak = Math.max(peak, ++inFlight);
          yield* Effect.sleep("200 millis");
          inFlight--;
          const options = { status: 503, headers: { "retry-after": after } };
          return HttpClientResponse.fromWeb(
            req,
            after === "240"
              ? new Response("busy", options)
              : Response.json({ error: "unavailable" }, options),
          );
        }),
      );
      const lease = yield* makeLease({
        stateDir,
        packaged: false,
        set: () => Effect.void,
        run: (_, check) => Deferred.succeed(ready, check).pipe(Effect.andThen(Effect.never)),
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provide(
          Layer.mergeAll(
            DesktopConfig.layerTest({ VIBEBOSS_TUNNEL_ISSUER: "http://127.0.0.1:48454" }),
            leaseStorage(() => Effect.succeed(new Uint8Array([1]))),
          ),
        ),
      );
      yield* lease.load(local.origin, "test-only");
      yield* lease.enable;
      yield* lease.start({ lease: yield* random.uuidV4(), until: 21600000 });
      const check = yield* Deferred.await(ready);
      yield* check;
      yield* TestClock.adjust("100 millis");
      lease.resume();
      for (let i = 0; i < 31; i++) {
        yield* TestClock.adjust("6100 millis");
        yield* check;
      }
      yield* TestClock.adjust("800 millis");
      assert.equal(peak, 1);
      if (after === "5") assert.isTrue(attempts.length >= 2 && attempts.length <= 3);
      else assert.equal(attempts.length, 1);
      yield* TestClock.adjust("60 seconds");
      if (after === "5") {
        assert.equal(attempts.length, 3);
        assert.isAtLeast(attempts[1]! - attempts[0]!, 60_200);
        assert.isAtLeast(attempts[2]! - attempts[1]!, 120_200);
      } else {
        assert.equal(attempts.length, 2);
        assert.isAtLeast(attempts[1]!, after === "240" ? 240_200 : 241_000);
      }
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
