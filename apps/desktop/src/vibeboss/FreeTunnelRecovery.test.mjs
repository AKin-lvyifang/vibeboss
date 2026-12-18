import * as NodeAssert from "node:assert/strict";
import * as Crypto from "@effect/platform-node/NodeCrypto";
import * as Services from "@effect/platform-node/NodeServices";
import { Clock, Effect, FileSystem, Layer, PlatformError, Queue, Sink, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import { it } from "@effect/vitest";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as Policy from "../app/DesktopManagedPolicy.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import { ElectronSafeStorage } from "../electron/ElectronSafeStorage.ts";
import * as Mobile from "./MobileAccess.ts";
import * as Config from "../../../server/src/config.ts";
import * as Auth from "../../../server/src/auth/EnvironmentAuth.ts";
import { SessionStore } from "../../../server/src/auth/SessionStore.ts";
import * as Secrets from "../../../server/src/auth/ServerSecretStore.ts";
import * as Environment from "../../../server/src/environment/ServerEnvironment.ts";
import * as Sqlite from "../../../server/src/persistence/Sqlite.ts";
import * as ManagedPolicy from "../../../server/src/policy/ManagedPolicy.ts";
import { CLOUDFLARED_VERSION } from "../../../../packages/shared/src/relayClient.ts";
import { fixture, machine } from "../../../../infra/vibeboss-tunnels/test/fixture.mjs";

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
function connector(launched, attempts, failures = 0) {
  let pid = 100;
  return ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const version = command.args[0] === "version";
      const stdout = Stream.make(
        new TextEncoder().encode(
          "cloudflared version " + CLOUDFLARED_VERSION + " (built 2026-01-01)\n",
        ),
      );
      if (!version) {
        yield* Queue.offer(attempts, yield* Clock.currentTimeMillis);
        if (failures > 0) {
          failures--;
          return yield* PlatformError.systemError({
            _tag: "Busy",
            module: "ChildProcess",
            method: "spawn",
          });
        }
        yield* Queue.offer(launched, undefined);
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(pid++),
        exitCode: version ? Effect.succeed(ChildProcessSpawner.ExitCode(0)) : Effect.never,
        exitStatus: version ? Effect.succeed({ _tag: "Exited", code: 0 }) : Effect.never,
        isRunning: Effect.succeed(!version),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout,
        stderr: Stream.empty,
        all: version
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

const withFreeTunnel = Effect.fn("test.withFreeTunnel")(
  function* (options, verify) {
    const f = yield* Effect.acquireRelease(
      Effect.promise(() => fixture(issuer)),
      (f) => Effect.promise(() => f.mf.dispose()),
    );
    const { api, db } = f;
    const desktop = machine(),
      other = machine();
    const send = (input) => f.send(other.request(input, { aud: issuer }));
    NodeAssert.equal(
      (yield* Effect.promise(async () => send({ action: "register", invite: await f.invite() })))
        .status,
      "registered",
    );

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
    let renewals = 0;
    let failIngress = options.failIngress;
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
          if (failIngress) {
            failIngress = false;
            return HttpClientResponse.fromWeb(
              req,
              new Response(null, { status: 503, headers: { "retry-after": "90" } }),
            );
          }
          NodeAssert.ok(sessions.mobileAccess.update(revision, hostname, managed));
          return HttpClientResponse.fromWeb(req, new Response(null, { status: 204 }));
        }
        if (url.origin === issuer) {
          if (url.pathname.endsWith("/renew")) renewals++;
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
        if (url.protocol === "https:") {
          NodeAssert.equal(url.hostname, current.rules.config.ingress[0].hostname);
          yield* Queue.offer(online, undefined);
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
      Layer.succeed(HttpClient.HttpClient, http),
      Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        connector(started, attempts, options.spawnFailures),
      ),
      Layer.succeed(ElectronPowerMonitor.ElectronPowerMonitor, {
        ...ElectronPowerMonitor.make,
        onSimpleEvent: () => Effect.void,
      }),
      Layer.succeed(ElectronSafeStorage, {
        isEncryptionAvailable: Effect.succeed(true),
        selectedStorageBackend: Effect.succeedNone,
        encryptString: (v) => Effect.succeed(new TextEncoder().encode(v)),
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
      yield* mobile.execute({ action: "free", invite: yield* Effect.promise(() => f.invite()) });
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
    withFreeTunnel({ failIngress: true }, ({ ingress, status, started, renewed, connected }) =>
      Effect.gen(function* () {
        yield* Queue.take(ingress);
        yield* TestClock.adjust("5 seconds");
        const failed = yield* status;
        NodeAssert.ok(failed.enabled);
        NodeAssert.equal(failed.phase, "process-error");
        yield* TestClock.adjust("84 seconds");
        NodeAssert.equal(yield* Queue.size(started), 0);
        yield* TestClock.adjust("6 seconds");
        NodeAssert.notEqual((yield* status).phase, "process-error");
        NodeAssert.equal(yield* connected, failed.domain);
        yield* Queue.take(renewed);
        NodeAssert.equal((yield* status).phase, "online");
      }),
    ),
);

it.effect("recovers after repeated spawn failures with bounded backoff", () =>
  withFreeTunnel({ spawnFailures: 5 }, ({ attempts, connected, status }) =>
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
  withFreeTunnel({ spawnFailures: 1 }, ({ attempts, mobile, status }) =>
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
          NodeAssert.ok(renewals() > 0, "connector loss did not trigger a lease check");
          yield* Queue.take(full);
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
