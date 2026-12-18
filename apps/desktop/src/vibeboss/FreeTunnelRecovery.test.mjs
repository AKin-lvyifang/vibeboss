import * as NodeAssert from "node:assert/strict";
import * as Crypto from "@effect/platform-node/NodeCrypto";
import * as Services from "@effect/platform-node/NodeServices";
import {
  Clock,
  Effect,
  FileSystem,
  Layer,
  PlatformError,
  Queue,
  Random,
  Sink,
  Stream,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import { it } from "@effect/vitest";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as Policy from "../app/DesktopManagedPolicy.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import {
  ElectronSafeStorage,
  ElectronSafeStorageEncryptError,
} from "../electron/ElectronSafeStorage.ts";
import * as Mobile from "./MobileAccess.ts";
import * as Config from "../../../server/src/config.ts";
import * as Auth from "../../../server/src/auth/EnvironmentAuth.ts";
import { SessionStore } from "../../../server/src/auth/SessionStore.ts";
import * as Secrets from "../../../server/src/auth/ServerSecretStore.ts";
import * as Environment from "../../../server/src/environment/ServerEnvironment.ts";
import * as Sqlite from "../../../server/src/persistence/Sqlite.ts";
import * as ManagedPolicy from "../../../server/src/policy/ManagedPolicy.ts";
import * as Runtime from "@t3tools/shared/VibeBossCloudflaredRuntime";
import * as RelayClient from "@t3tools/shared/relayClient";
import { fixture, machine } from "../../../../infra/vibeboss-tunnels/test/fixture.mjs";

const { CLOUDFLARED_VERSION } = RelayClient;

const issuer = "http://127.0.0.1:49154";
const local = new URL("http://127.0.0.1:3773");
const authLayer = Auth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(Sqlite.layerMemory),
  Layer.provide(Secrets.layer),
  Layer.provide(Environment.layerIdentity),
  Layer.provide(
    Layer.effect(
      Config.ServerConfig,
      Effect.map(Config.ServerConfig, (config) => ({ ...config, mode: "desktop" })),
    ).pipe(Layer.provide(Config.layerTest(process.cwd(), { prefix: "tunnel-recovery-" }))),
  ),
);

// Keep the real connector supervisor, replacing just the child process and its metrics socket.
function connector(launched, attempts, fault) {
  let pid = 100;
  return ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const version = command.args[0] === "version";
      const stdout = Stream.make(
        new TextEncoder().encode(
          "cloudflared version " + CLOUDFLARED_VERSION + " (built 2026-01-01)\n",
        ),
      );
      let lifetime = Effect.never;
      let registered = false;
      if (!version) {
        yield* Queue.offer(attempts, yield* Clock.currentTimeMillis);
        if (fault("busy")) {
          return yield* PlatformError.systemError({
            _tag: "Busy",
            module: "ChildProcess",
            method: "spawn",
          });
        }
        if (fault("pre-register")) lifetime = Effect.sleep("100 millis");
        else if (!fault("stalled")) {
          registered = true;
          if (fault("running-exit")) lifetime = Effect.sleep("10 seconds");
        }
        yield* Queue.offer(launched, command.command);
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(pid++),
        exitCode: version
          ? Effect.succeed(ChildProcessSpawner.ExitCode(0))
          : lifetime.pipe(Effect.as(ChildProcessSpawner.ExitCode(1))),
        exitStatus: version ? Effect.succeed({ _tag: "Exited", code: 0 }) : Effect.never,
        isRunning: Effect.succeed(!version),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout,
        stderr: Stream.empty,
        all: !registered
          ? stdout
          : Stream.make(
              new TextEncoder().encode(
                "INF Starting metrics server on 127.0.0.1:4001/metrics\nINF Registered tunnel connection connIndex=0 protocol=quic\n",
              ),
            ),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
}

const makeIssuer = Effect.gen(function* () {
  const f = yield* Effect.acquireRelease(
    Effect.promise(() => fixture(issuer)),
    (f) => Effect.promise(() => f.mf.dispose()),
  );
  const desktop = machine(),
    other = machine();
  const send = (input) => f.send(other.request(input, { aud: issuer }));
  NodeAssert.equal(
    (yield* Effect.promise(async () => send({ action: "register", invite: await f.invite() })))
      .status,
    "registered",
  );
  return { f, desktop, other, send, invite: yield* Effect.promise(() => f.invite()) };
});

const withFreeTunnel = Effect.fn("test.withFreeTunnel")(
  function* (options, verify) {
    const { f, desktop, other, send, invite } = options.issuer ?? (yield* makeIssuer);
    const { api, db } = f;
    const auth = yield* Auth.EnvironmentAuth;
    const sessions = yield* SessionStore;
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const binary = dir + "/cloudflared";
    yield* fs.writeFileString(binary, "mock");
    yield* fs.chmod(binary, 0o755);
    const started = yield* Queue.unbounded();
    const attempts = yield* Queue.unbounded();
    const online = yield* Queue.unbounded();
    const full = yield* Queue.unbounded();
    const ingress = yield* Queue.unbounded();
    const renewed = yield* Queue.unbounded();
    const setupFaults = yield* Queue.unbounded();
    const claims = [];
    const encryptions = [];
    const saves = [];
    let renewals = 0;
    const clock = yield* Clock.Clock;
    let lastFault = 0;
    const failures = [...(options.failures ?? [])];
    const fault = (stage) => {
      if (failures[0] !== stage) return false;
      lastFault = clock.currentTimeMillisUnsafe();
      failures.shift();
      return true;
    };
    const forwarding = [];
    let resume;
    const binaryInfo = yield* fs.stat(binary);
    let current;
    const http = HttpClient.make((req) =>
      Effect.gen(function* () {
        const url = new URL(req.url);
        const reply = (value, status = 200) =>
          HttpClientResponse.fromWeb(req, Response.json(value, { status }));
        const body = () => JSON.parse(new TextDecoder().decode(req.body.body));
        if (url.pathname.endsWith("/tunnel-proof")) {
          const { action, invite, generation } = body();
          return reply(
            desktop.request(
              action === "register"
                ? { action, invite }
                : action === "claim"
                  ? { action, generation, port: 3773 }
                  : { action, generation },
              { aud: issuer },
            ),
          );
        }
        if (url.pathname.endsWith("/mobile-ingress")) {
          const { revision, hostname, managed } = body();
          yield* Queue.offer(ingress, hostname);
          if (fault(hostname ? "open" : "close")) {
            return HttpClientResponse.fromWeb(
              req,
              new Response(null, { status: 503, headers: { "retry-after": "90" } }),
            );
          }
          NodeAssert.ok(sessions.mobileAccess.update(revision, hostname, managed));
          return HttpClientResponse.fromWeb(req, new Response(null, { status: 204 }));
        }
        if (url.origin === issuer) {
          if (url.pathname.endsWith("/claim")) {
            claims.push(yield* Clock.currentTimeMillis);
            if (fault("claim")) {
              yield* Queue.offer(setupFaults, "claim");
              return HttpClientResponse.fromWeb(
                req,
                new Response(null, {
                  status: 503,
                  headers: { "retry-after": String(90 * claims.length) },
                }),
              );
            }
          }
          if (url.pathname.endsWith("/renew")) {
            renewals++;
            if (options.renew) return yield* options.renew(reply, resume);
          }
          if (options.issuer && url.pathname.endsWith("/release")) {
            return reply({ status: "released", generation: 1 });
          }
          const response = yield* Effect.promise(() =>
            f.mf.dispatchFetch(req.url, {
              method: "POST",
              headers: { "x-vibeboss-proof": req.headers["x-vibeboss-proof"] },
              body: req.body.body,
            }),
          );
          const data = yield* Effect.promise(() => response.json());
          if (data.status === "renewed") yield* Queue.offer(renewed, undefined);
          if (data.status === "ready")
            current = [...api.tunnels.values()].find(
              (x) => x.rules.config.ingress[0].hostname === data.hostname,
            );
          if (data.error === "full") yield* Queue.offer(full, undefined);
          return reply(data, response.status);
        }
        if (url.pathname === "/ready")
          return reply(
            { readyConnections: current.disconnected ? 0 : 1 },
            current.disconnected ? 503 : 200,
          );
        if (url.pathname === "/config") return reply(current.rules);
        NodeAssert.equal(url.pathname, "/.well-known/t3/environment");
        if (url.origin === local.origin) {
          const now = yield* Clock.currentTimeMillis;
          forwarding.push(now);
          if ((options.outage && now > 0 && now < 1000) || fault("forward")) return reply({}, 503);
        }
        if (url.protocol === "https:") {
          NodeAssert.equal(url.hostname, current.rules.config.ingress[0].hostname);
          if (options.publicProbe) yield* options.publicProbe;
          yield* Queue.offer(online, yield* Clock.currentTimeMillis);
        }
        return reply({
          environmentId:
            (options.otherLoopback && url.origin === local.origin) ||
            (options.otherRemote && url.protocol === "https:")
              ? other.environmentId
              : desktop.environmentId,
          label: "VibeBoss",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.1.9",
          capabilities: { repositoryIdentity: true },
        });
      }),
    );
    const config = DesktopConfig.layerTest({
      T3CODE_HOME: dir,
      T3CODE_CLOUDFLARED_PATH: binary,
      VIBEBOSS_TUNNEL_ISSUER: issuer,
    });
    const environment = DesktopEnvironment.layer({
      dirname: dir,
      homeDirectory: dir,
      platform: options.wsl ? "win32" : "darwin",
      processArch: "arm64",
      appVersion: "0.1.9",
      appPath: dir,
      isPackaged: false,
      resourcesPath: dir,
      runningUnderArm64Translation: false,
    }).pipe(Layer.provide(config));
    const deps = Layer.mergeAll(
      environment,
      config,
      Policy.layerTest(),
      // An OS stat during a simulated restart must not race the next clock advance.
      Layer.succeed(FileSystem.FileSystem, {
        ...fs,
        stat: (path) => (path === binary ? Effect.succeed(binaryInfo) : fs.stat(path)),
        readLink: (path) =>
          Effect.suspend(() => {
            if (path.endsWith("vibeboss-free-tunnel.json") && encryptions.length) {
              saves.push(clock.currentTimeMillisUnsafe());
              if (fault("save")) {
                Queue.offerUnsafe(setupFaults, "save");
                return Effect.fail(
                  PlatformError.systemError({
                    _tag: "Busy",
                    module: "FileSystem",
                    method: "readLink",
                  }),
                );
              }
            }
            return fs.readLink(path);
          }),
      }),
      Layer.succeed(HttpClient.HttpClient, http),
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, connector(started, attempts, fault)),
      Layer.succeed(ElectronPowerMonitor.ElectronPowerMonitor, {
        ...ElectronPowerMonitor.make,
        onSimpleEvent: (_, handler) =>
          Effect.sync(() => {
            resume = handler;
          }),
      }),
      Layer.succeed(ElectronSafeStorage, {
        isEncryptionAvailable: Effect.sync(() => {
          if (fault("locked")) {
            Queue.offerUnsafe(setupFaults, "locked");
            return false;
          }
          return true;
        }),
        selectedStorageBackend: Effect.succeedNone,
        encryptString: (v) =>
          Effect.suspend(() => {
            encryptions.push(clock.currentTimeMillisUnsafe());
            if (options.failEncryptionAt === encryptions.length || fault("encrypt")) {
              Queue.offerUnsafe(setupFaults, "encrypt");
              return Effect.fail(
                new ElectronSafeStorageEncryptError({ cause: "temporarily unavailable" }),
              );
            }
            return Effect.succeed(new TextEncoder().encode(v));
          }),
        decryptString: (v) => Effect.succeed(new TextDecoder().decode(v)),
      }),
    );
    yield* Effect.gen(function* () {
      const mobile = yield* Mobile.MobileAccess;
      const status = mobile.execute({ action: "status" });
      const connected = Effect.gen(function* () {
        yield* Queue.take(started);
        yield* TestClock.adjust("3 seconds");
        yield* Queue.take(online);
        yield* TestClock.adjust("1 second");
        const state = yield* status;
        NodeAssert.equal(state.phase, "online");
        NodeAssert.ok(
          [...api.records.values()].some(
            (r) => r.name === state.domain && r.content === current.id + ".cfargotunnel.com",
          ),
        );
        return state.domain;
      });
      const backend = options.wsl ? new URL("http://172.24.64.2:3773") : local;
      yield* mobile.backendChanged(backend, desktop.environmentId);
      yield* mobile.execute({ action: "free", invite });
      yield* verify({
        status,
        connected,
        started,
        attempts,
        full,
        ingress,
        renewed,
        mobile,
        auth,
        sessions,
        api,
        db,
        send,
        current: () => current,
        renewals: () => renewals,
        setupFaults,
        backend,
        claims,
        encryptions,
        saves,
        lastFault: () => lastFault,
        online,
        failures,
        forwarding,
        resume,
      });
    }).pipe(Effect.provide(Mobile.layer.pipe(Layer.provideMerge(deps))));
  },
  Effect.provide(authLayer),
  Effect.provide(Layer.mergeAll(Crypto.layer, Services.layer)),
);

it.effect("identifies a WSL backend through Windows loopback and the paired public domain", () =>
  withFreeTunnel({ wsl: true }, ({ started, status, current }) =>
    Effect.gen(function* () {
      yield* Queue.take(started);
      yield* TestClock.adjust("5 seconds");
      const state = yield* status;
      NodeAssert.equal(state.localUrl, "http://172.24.64.2:3773");
      NodeAssert.equal(current().rules.config.ingress[0].service, local.origin);
      NodeAssert.equal(state.phase, "online");
    }),
  ),
);

it.effect.each(["otherLoopback", "otherRemote"])(
  "rejects a different environment at %s for WSL",
  (which) =>
    withFreeTunnel(
      { wsl: true, [which]: true },
      ({ ingress, started, status, sessions, current }) =>
        Effect.gen(function* () {
          yield* Queue.take(ingress);
          yield* TestClock.adjust("5 seconds");
          const state = yield* status;
          NodeAssert.equal(state.phase, "wrong-server");
          if (which === "otherLoopback") NodeAssert.equal(yield* Queue.size(started), 0);
          const host = current().rules.config.ingress[0].hostname;
          NodeAssert.ok(
            !sessions.mobileAccess.acceptsFree({
              url: "/ws",
              protocol: "https",
              headers: { host },
            }),
          );
        }),
    ),
);

it.effect(
  "automatically retries a transient ingress failure after Retry-After and renews the lease",
  () =>
    withFreeTunnel({ failures: ["close"] }, ({ ingress, status, started, renewed, connected }) =>
      Effect.gen(function* () {
        yield* Queue.take(ingress);
        yield* TestClock.adjust("5 seconds");
        const failed = yield* status;
        NodeAssert.ok(failed.enabled);
        NodeAssert.equal(failed.phase, "process-error");
        yield* TestClock.adjust("84 seconds");
        NodeAssert.equal(yield* Queue.size(started), 0);
        NodeAssert.equal(yield* Queue.size(ingress), 0, "cleanup repeated the failed close");
        yield* TestClock.adjust("6 seconds");
        NodeAssert.notEqual((yield* status).phase, "process-error");
        NodeAssert.equal(yield* connected, failed.domain);
        yield* Queue.take(renewed);
        NodeAssert.equal((yield* status).phase, "online");
      }),
    ),
);

it.effect.each([
  [
    "WSL forwarding is down for one second",
    { wsl: true, outage: true, failures: ["pre-register"] },
  ],
  [
    "WSL forwarding fails on the next attempt",
    { wsl: true, failures: ["pre-register", "forward"] },
  ],
  ["second spawn is busy", { failures: ["pre-register", "busy"] }],
])("recovers after a pre-registration exit when %s", ([, options]) =>
  withFreeTunnel(options, ({ started, attempts, status, forwarding }) =>
    Effect.gen(function* () {
      yield* Queue.take(started);
      yield* TestClock.adjust("210 seconds");
      NodeAssert.equal((yield* status).phase, "online");
      const times = options.wsl ? forwarding : yield* Queue.takeAll(attempts);
      NodeAssert.equal(times.length, options.outage ? 2 : 3);
      NodeAssert.ok(times[1] - times[0] >= 60_000);
      if (!options.outage) NodeAssert.ok(times[2] - times[1] >= 120_000);
    }),
  ),
);

it.effect(
  "keeps the same connector through separate slow public probes without overlapping checks",
  () => {
    const delays = [0, 7000, 0, 7000, 7000];
    let pending = 0;
    let peak = 0;
    const publicProbe = Effect.gen(function* () {
      peak = Math.max(peak, ++pending);
      yield* Effect.sleep(delays.shift() ?? 0).pipe(Effect.ensuring(Effect.sync(() => pending--)));
    });
    return withFreeTunnel(
      {
        publicProbe,
        renew: (reply) => Effect.succeed(reply({ status: "renewed", generation: 1 })),
      },
      ({ connected, attempts, ingress, status, online, renewals }) =>
        Effect.gen(function* () {
          yield* connected;
          yield* Queue.takeAll(ingress);
          yield* TestClock.adjust("90 seconds");
          NodeAssert.equal(yield* Queue.size(ingress), 0, "a slow probe closed the phone ingress");
          NodeAssert.equal(yield* Queue.size(attempts), 1);
          NodeAssert.equal(peak, 1);
          NodeAssert.ok(renewals() > 0);
          NodeAssert.deepEqual(delays, []);
          NodeAssert.equal(yield* Queue.size(online), 2);
          NodeAssert.equal((yield* status).phase, "online");
        }),
    );
  },
);

it.effect(
  "restarts after consecutive public probe timeouts and recovers on the same address",
  () => {
    const delays = [0, 7000, 11000];
    return withFreeTunnel(
      {
        publicProbe: Effect.suspend(() => Effect.sleep(delays.shift() ?? 0)),
        renew: (reply) => Effect.succeed(reply({ status: "renewed", generation: 1 })),
      },
      ({ connected, ingress, status, attempts }) =>
        Effect.gen(function* () {
          const address = yield* connected;
          yield* Queue.takeAll(ingress);
          yield* TestClock.adjust("41 seconds");
          NodeAssert.equal(
            yield* Queue.size(ingress),
            0,
            "closed before the confirmation timed out",
          );
          yield* TestClock.adjust("6 seconds");
          NodeAssert.deepEqual(Array.from(yield* Queue.takeAll(ingress)), [null]);
          NodeAssert.equal((yield* status).phase, "offline");
          yield* TestClock.adjust("66 seconds");
          NodeAssert.equal(yield* Queue.size(attempts), 2);
          NodeAssert.equal(yield* connected, address);
        }),
    );
  },
);

it.effect("stops the connector and its retry timer when the issuer revokes access", () =>
  withFreeTunnel(
    { renew: (reply) => Effect.succeed(reply({ error: "invite-required" }, 403)) },
    ({ mobile, connected, attempts, status, resume }) =>
      Effect.gen(function* () {
        yield* connected;
        resume();
        yield* TestClock.adjust("1 second");
        // Wait for the state change to reach disk before simulating a backend restart.
        yield* mobile.backendChanged(local, "test-only");
        yield* TestClock.adjust("15 minutes");
        NodeAssert.equal((yield* status).enabled, false);
        NodeAssert.equal(yield* Queue.size(attempts), 1);
      }),
  ),
);

it.effect("resumes an enabled lease after the keychain was locked at backend restart", () =>
  withFreeTunnel({}, ({ connected, failures, mobile, backend, setupFaults, claims, status }) =>
    Effect.gen(function* () {
      const original = yield* connected;
      failures.push("locked");
      yield* mobile.backendChanged(backend, "test-only");
      NodeAssert.equal(yield* Queue.take(setupFaults), "locked");
      yield* TestClock.adjust("59 seconds");
      NodeAssert.equal(claims.length, 1);
      NodeAssert.equal((yield* status).phase, "storage-error");
      yield* TestClock.adjust("8 seconds");
      NodeAssert.equal(yield* connected, original);
    }),
  ),
);

it.effect.each(["disable", "revocation"])("cancels a pending encryption retry on %s", (stop) =>
  withFreeTunnel(
    {
      failEncryptionAt: 1,
      renew: (reply) => Effect.succeed(reply({ error: "invite-required" }, 403)),
    },
    ({ setupFaults, mobile, resume, encryptions, attempts, renewals }) =>
      Effect.gen(function* () {
        NodeAssert.equal(yield* Queue.take(setupFaults), "encrypt");
        if (stop === "disable") yield* mobile.execute({ action: "disable" });
        resume();
        yield* TestClock.adjust("2 hours");
        NodeAssert.equal(yield* Queue.size(attempts), 0);
        NodeAssert.equal(encryptions.length, 1);
        NodeAssert.equal(renewals(), stop === "disable" ? 0 : 1);
      }),
  ),
);

it.effect.each(["initial claim", "reissue"])(
  "recovers from an encryption failure after %s without claiming twice",
  (stage) => {
    const reissue = stage === "reissue";
    let stale = reissue;
    return withFreeTunnel(
      {
        failEncryptionAt: reissue ? 3 : 1,
        renew: (reply) =>
          Effect.sync(() => {
            if (!stale) return reply({ status: "renewed", generation: 1 });
            stale = false;
            return reply({ error: "stale-generation" }, 409);
          }),
      },
      ({ setupFaults, claims, encryptions, connected, resume, status, renewals, started }) =>
        Effect.gen(function* () {
          if (reissue) {
            yield* connected;
            resume();
          }
          NodeAssert.equal(yield* Queue.take(setupFaults), "encrypt");
          yield* TestClock.adjust("59 seconds");
          NodeAssert.equal((yield* status).phase, "storage-error");
          NodeAssert.equal(yield* Queue.size(started), 0);
          yield* TestClock.adjust("8 seconds");
          NodeAssert.ok(
            encryptions.length > (reissue ? 3 : 1),
            "credential encryption never retried",
          );
          yield* connected;
          resume();
          yield* TestClock.adjust("61 seconds");
          NodeAssert.equal((yield* status).phase, "online");
          NodeAssert.ok(renewals() >= (reissue ? 2 : 1));
          NodeAssert.equal(claims.length, reissue ? 2 : 1);
        }),
    );
  },
);

it.effect("retries saving encrypted credentials without reclaiming or encrypting again", () =>
  withFreeTunnel(
    { failures: ["save"] },
    ({ setupFaults, claims, encryptions, saves, connected, status }) =>
      Effect.gen(function* () {
        NodeAssert.equal(yield* Queue.take(setupFaults), "save");
        yield* TestClock.adjust("1 second");
        NodeAssert.equal((yield* status).phase, "storage-error");
        yield* TestClock.adjust("66 seconds");
        NodeAssert.equal(saves.length, 2, "saving credentials never retried");
        yield* connected;
        NodeAssert.equal(claims.length, 1);
        NodeAssert.equal(encryptions.length, 2);
      }),
  ),
);

it.effect(
  "retries a failed owner upgrade after ten minutes without replacing the live process",
  () =>
    Effect.gen(function* () {
      const launched = yield* Queue.unbounded();
      const attempts = yield* Queue.unbounded();
      const downloads = [];
      const managed = (version) => ({
        status: "available",
        source: "managed",
        version,
        executablePath: "/managed/" + version,
      });
      let binary = managed("2026.10.3");
      const old = binary.executablePath;
      const runtime = yield* Runtime.make({ restartMode: "owner" }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          connector(launched, attempts, () => false),
        ),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((req) =>
            Effect.succeed(HttpClientResponse.fromWeb(req, Response.json({ readyConnections: 1 }))),
          ),
        ),
        Effect.provideService(RelayClient.RelayClient, {
          resolve: Effect.sync(() => binary),
          install: Effect.gen(function* () {
            downloads.push(yield* Clock.currentTimeMillis);
            if (downloads.length === 1)
              return yield* Effect.fail(
                new RelayClient.RelayClientInstallError({
                  reason: "download_failed",
                  message: "interrupted",
                }),
              );
            binary = managed(CLOUDFLARED_VERSION);
            return binary;
          }),
          pruneManagedVersions: Effect.void,
        }),
      );
      const config = { providerKind: "cloudflare_tunnel", connectorToken: machine().environmentId };
      const first = yield* runtime.applyConfig(config);
      NodeAssert.equal(yield* Queue.take(launched), old);
      yield* TestClock.adjust("599 seconds");
      NodeAssert.deepEqual(downloads, [0]);
      yield* TestClock.adjust("21 minutes");
      NodeAssert.deepEqual(downloads, [0, 600000]);
      NodeAssert.equal(yield* Queue.size(launched), 0);
      NodeAssert.equal((yield* runtime.applyConfig(config)).pid, first.pid);
      yield* runtime.applyConfig(null);
      yield* runtime.applyConfig(config);
      NodeAssert.equal(yield* Queue.take(launched), managed(CLOUDFLARED_VERSION).executablePath);
    }).pipe(Effect.provide(Services.layer)),
);

const stages = ["busy", "pre-register", "forward", "open", "close", "running-exit", "stalled"];
it.effect.each(Array.from({ length: 10 }, (_, i) => i))(
  "recovers from 20 finite fault sequences without a retry storm (seed %i)",
  (seed) =>
    Effect.gen(function* () {
      const issuer = yield* makeIssuer;
      for (let round = 0; round < 20; round++) {
        const failedClaims = yield* Random.nextIntBetween(0, 2);
        const failedEncryptions = yield* Random.nextIntBetween(0, 2);
        const setup = [
          ...Array(failedClaims).fill("claim"),
          ...Array(failedEncryptions).fill("encrypt"),
        ];
        const failures = [...setup];
        const count = yield* Random.nextIntBetween(2, 6);
        for (let i = 0; i < count; i++) failures.push(yield* Random.choice(stages));
        const rejected = yield* Random.nextIntBetween(1, 3);
        const label = JSON.stringify({ seed, round, failures, rejected });
        const requests = [];
        let inFlight = 0;
        let peak = 0;
        let successes = 0;
        const renew = Effect.fn("test.renew")(function* (reply, resume) {
          requests.push(yield* Clock.currentTimeMillis);
          peak = Math.max(peak, ++inFlight);
          resume();
          yield* Effect.sleep("200 millis");
          inFlight--;
          if (requests.length <= rejected) return reply({ error: "unavailable" }, 503);
          successes++;
          return reply({ status: "renewed", generation: 1 });
        });
        yield* withFreeTunnel(
          { issuer, wsl: true, failures, renew },
          ({
            ingress,
            setupFaults,
            claims,
            encryptions,
            forwarding,
            failures: remaining,
            lastFault,
            online,
            attempts,
            mobile,
            status,
            resume,
          }) =>
            Effect.gen(function* () {
              for (const stage of setup) {
                NodeAssert.equal(yield* Queue.take(setupFaults), stage, label);
                // Stop at Retry-After so the real Worker can answer before its simulated HTTP timeout.
                yield* TestClock.adjust(stage === "claim" ? 90_000 * claims.length : "330 seconds");
              }
              yield* Queue.take(ingress);
              NodeAssert.equal(claims.length, failedClaims + 1, label);
              for (let i = 1; i < claims.length; i++)
                NodeAssert.ok(claims[i] - claims[i - 1] >= 90_000 * i, label);
              for (let i = 1; i <= failedEncryptions; i++)
                NodeAssert.ok(encryptions[i] - encryptions[i - 1] >= 60_000, label);
              resume();
              yield* TestClock.adjust("45 minutes");
              NodeAssert.deepEqual(remaining, [], label);
              NodeAssert.equal((yield* status).phase, "online", label);
              // Even a silent child gets at most 3 minutes to register, then at most 330s of backoff.
              const probes = yield* Queue.takeAll(online);
              NodeAssert.ok(
                probes.some((time) => time > lastFault() && time - lastFault() <= 540_000),
                label,
              );
              NodeAssert.equal(peak, 1, label);
              NodeAssert.ok(successes > 0, label);
              for (const times of [forwarding, requests, yield* Queue.takeAll(attempts)]) {
                for (let i = 1; i < times.length; i++)
                  NodeAssert.ok(times[i] - times[i - 1] >= 60_000, label);
              }
              yield* mobile.execute({ action: "disable" });
              const calls = requests.length;
              resume();
              yield* TestClock.adjust("2 hours");
              NodeAssert.equal(yield* Queue.size(attempts), 0, label);
              NodeAssert.equal(requests.length, calls, label);
              NodeAssert.equal((yield* status).enabled, false, label);
            }),
        ).pipe(Effect.scoped);
      }
    }).pipe(Random.withSeed(seed)),
);

it.effect("recovers after repeated spawn failures with bounded backoff", () =>
  withFreeTunnel({ failures: Array(5).fill("busy") }, ({ attempts, connected, status }) =>
    Effect.gen(function* () {
      let previous = yield* Queue.take(attempts);
      for (const delay of [60, 120, 240, 300, 300]) {
        const deadline = (yield* Clock.currentTimeMillis) + delay * 1100;
        yield* TestClock.setTime(deadline);
        const next = yield* Queue.take(attempts);
        NodeAssert.ok(
          next - previous >= delay * 1000 && next <= deadline,
          `expected ${delay}s plus jitter, got ${next - previous}ms`,
        );
        previous = next;
      }
      yield* connected;
      NodeAssert.equal((yield* status).phase, "online");
    }),
  ),
);

it.effect("disabling free access cancels a pending connector retry", () =>
  withFreeTunnel({ failures: ["busy"] }, ({ attempts, mobile, status }) =>
    Effect.gen(function* () {
      yield* Queue.take(attempts);
      yield* TestClock.adjust("5 seconds");
      yield* mobile.execute({ action: "disable" });
      yield* TestClock.adjust("15 minutes");
      NodeAssert.equal(yield* Queue.size(attempts), 0);
      NodeAssert.equal((yield* status).enabled, false);
    }),
  ),
);

it.effect(
  "a desktop reclaimed after the last read waits for capacity and reconnects the paired phone",
  () =>
    withFreeTunnel(
      {},
      ({ connected, auth, sessions, renewals, current, api, db, send, status, full }) =>
        Effect.gen(function* () {
          const address = yield* connected;
          const pair = yield* auth.issuePairingCredential();
          const phone = yield* auth.createBrowserSession(pair.credential, { deviceType: "mobile" });
          const req = {
            url: "/ws",
            protocol: "https",
            headers: { host: address, origin: "https://" + address },
            cookies: { [sessions.publicCookieName]: phone.sessionToken },
          };
          NodeAssert.ok(sessions.mobileAccess.acceptsFree(req));
          const original = yield* auth.authenticateWebSocketUpgrade(req, "rpc");
          NodeAssert.equal(renewals(), 0);
          const old = current();
          Object.assign(old, {
            status: "down",
            connections: [],
            conns_inactive_at: "2020-01-01T00:00:00Z",
          });
          yield* Effect.promise(() => db.prepare("UPDATE allocations SET renewed=0").run());
          api.otherDns = 199;
          let reads = 0;
          const handle = api.handle;
          api.handle = async (request) => {
            const response = await handle(request);
            if (
              request.method === "GET" &&
              new URL(request.url).pathname.endsWith("/" + old.id) &&
              ++reads === 2
            )
              Object.assign(old, { status: "healthy", connections: [{}], conns_inactive_at: null });
            return response;
          };
          const replacement = yield* Effect.promise(() =>
            send({ action: "claim", generation: 0, port: 4773 }),
          );
          NodeAssert.equal(replacement.status, "ready");
          NodeAssert.ok(old.status === "healthy" && old.disconnected && !api.tunnels.has(old.id));
          yield* TestClock.adjust("31 seconds");
          yield* Queue.take(full);
          NodeAssert.ok(renewals() > 0, "connector loss did not trigger a lease check");
          yield* TestClock.adjust("1 second");
          NodeAssert.equal((yield* status).phase, "full");
          NodeAssert.ok((yield* status).enabled);
          NodeAssert.ok(sessions.mobileAccess.blocked(req));
          yield* Effect.promise(() =>
            send({ action: "release", generation: replacement.generation }),
          );
          yield* TestClock.adjust("60 seconds");
          NodeAssert.equal(yield* connected, address);
          NodeAssert.notEqual(current().id, old.id);
          NodeAssert.ok(sessions.mobileAccess.acceptsFree(req));
          const restored = yield* auth.authenticateWebSocketUpgrade(req, "rpc");
          NodeAssert.ok(original.sessionId && original.sessionId === restored.sessionId);
          NodeAssert.equal((yield* sessions.listActive()).length, 1);
        }),
    ),
);
