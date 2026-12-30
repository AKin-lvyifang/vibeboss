import * as NodeCrypto from "node:crypto";
import * as NodeAssert from "node:assert/strict";
import * as Crypto from "@effect/platform-node/NodeCrypto";
import * as Services from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { localTunnelMac, tunnelProofPath } from "@t3tools/shared/VibeBossTunnelProof";
import * as TunnelProof from "../../../server/src/vibeboss/TunnelProof.ts";
import * as EnvironmentKeys from "../../../server/src/cloud/environmentKeys.ts";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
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
import * as DailyActivity from "./DailyActivity.ts";
import * as Mobile from "./MobileAccess.ts";
import { EdgeLookup } from "./FreeTunnelEdges.ts";
import * as Config from "../../../server/src/config.ts";
import * as Auth from "../../../server/src/auth/EnvironmentAuth.ts";
import { SessionStore } from "../../../server/src/auth/SessionStore.ts";
import * as Secrets from "../../../server/src/auth/ServerSecretStore.ts";
import * as Environment from "../../../server/src/environment/ServerEnvironment.ts";
import * as Sqlite from "../../../server/src/persistence/Sqlite.ts";
import * as ManagedPolicy from "../../../server/src/policy/ManagedPolicy.ts";
import * as Runtime from "@t3tools/shared/VibeBossCloudflaredRuntime";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fixture, machine } from "../../../../infra/vibeboss-tunnels/test/fixture.mjs";

const { CLOUDFLARED_VERSION } = RelayClient;

const localIssuer = "http://127.0.0.1:49154";
const productionIssuer = "https://tunnels.vibeboss.io";
const retiredIssuer = "https://vibeboss-tunnels.lvyifang123.workers.dev";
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
function connector(launched, attempts, fault, commands = []) {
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
      let lines = "";
      const exited = yield* Deferred.make();
      if (!version) {
        yield* Queue.offer(attempts, yield* Clock.currentTimeMillis);
        if (fault("busy")) {
          return yield* PlatformError.systemError({
            _tag: "Busy",
            module: "ChildProcess",
            method: "spawn",
          });
        }
        commands.push(command.args);
        registered = fault("registered-srv");
        if (registered || fault("srv")) {
          lines =
            'ERR Initiating shutdown error="Could not lookup srv records on _v2-origintunneld._tcp.argotunnel.com: no such host"\n';
          lifetime = Deferred.succeed(exited, undefined);
        } else if (fault("management-dns")) {
          lines =
            "ERR edge discovery: error looking up Cloudflare edge IPs: the DNS query failed\n";
          lifetime = Effect.void;
        } else if (fault("pre-register")) lifetime = Effect.sleep("100 millis");
        else if (!fault("stalled")) {
          registered = true;
          if (fault("running-exit")) lifetime = Effect.sleep("10 seconds");
        }
        yield* Queue.offer(launched, command.command);
      }
      const output = new TextEncoder().encode(
        (registered
          ? "INF Starting metrics server on 127.0.0.1:4001/metrics\nINF Registered tunnel connection connIndex=0 protocol=quic\n"
          : "") + lines,
      );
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
        // A short-lived connector can exit before the last stderr chunk arrives.
        all: version
          ? stdout
          : lines.includes("Initiating shutdown")
            ? Stream.fromEffect(Deferred.await(exited).pipe(Effect.as(output)))
            : Stream.make(output),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
}

const makeIssuer = Effect.fnUntraced(function* (issuer = localIssuer) {
  const f = yield* Effect.acquireRelease(
    Effect.promise(() =>
      fixture(issuer, undefined, issuer === productionIssuer ? "vibeboss.io" : "tunnel.test"),
    ),
    (f) => Effect.promise(() => f.mf.dispose()),
  );
  const desktop = machine();
  const other = machine();
  const send = (input) => f.send(other.request(input, { aud: issuer }));
  NodeAssert.equal(
    (yield* Effect.promise(() => send({ action: "register" }))).status,
    "registered",
  );
  return { f, desktop, other, send };
});

const withFreeTunnel = Effect.fn("test.withFreeTunnel")(
  function* (options, verify) {
    const issuer = options.packaged ? productionIssuer : localIssuer;
    const { f, desktop, other, send } = options.issuer ?? (yield* makeIssuer(issuer));
    const { api, db } = f;
    const auth = yield* Auth.EnvironmentAuth;
    const sessions = yield* SessionStore;
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const binary = dir + "/cloudflared";
    yield* fs.writeFileString(binary, "mock");
    yield* fs.chmod(binary, 0o755);
    const started = yield* Queue.unbounded();
    const commands = [];
    const lookups = [];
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
    const checked = yield* Queue.unbounded();
    let entitlement;
    const digest = (value) => NodeCrypto.createHash("sha256").update(value).digest("base64url");
    let challenge;
    const account = {
      state: "active",
      kind: "lifetime",
      endsAt: null,
      nextStartsAt: null,
      binding: { deviceId: "device", name: "desktop", version: 1, isCurrentDevice: true },
      trial: { accountRemaining: 3, canStart: false },
    };
    const site = {
      offline: false,
      polls: [],
      issues: [],
      trials: 0,
      released: 0,
      block: false,
      denied: false,
    };
    const requested = yield* Queue.unbounded();
    const releases = yield* Queue.unbounded();

    if (options.login)
      Object.assign(account, {
        state: "none",
        kind: null,
        trial: { accountRemaining: 3, canStart: true },
      });

    yield* fs.makeDirectory(dir + "/userdata", { recursive: true });
    if (!options.login)
      yield* fs.writeFileString(dir + "/userdata/vibeboss-account.enc", btoa("fixture"));

    const http = HttpClient.make((req) =>
      Effect.gen(function* () {
        const url = new URL(req.url);
        const reply = (value, status = 200) =>
          HttpClientResponse.fromWeb(req, Response.json(value, { status }));
        const body = () => JSON.parse(new TextDecoder().decode(req.body.body));
        if (url.pathname.endsWith("/tunnel-proof")) {
          const { action, purpose, generation, entitlementHash } = body();
          if (action === "identity")
            return reply({ environmentId: desktop.environmentId, publicKey: "fixture" });
          if (["desktop/exchange", "trials", "lease"].includes(action))
            return reply({ proof: body().sha256 });

          const releasing = action === "release" || purpose === "release";
          NodeAssert.ok(releasing ? !entitlementHash : entitlementHash === digest(entitlement));
          return reply(
            desktop.request(
              action === "register"
                ? { action, purpose }
                : action === "claim"
                  ? { action, generation, port: 3773 }
                  : { action, generation },
              { aud: site.proofAudience ?? body().aud },
              releasing ? null : entitlement,
            ),
          );
        }
        if (url.origin === "https://vibeboss.io") {
          const serverTimeAt = yield* Clock.currentTimeMillis;
          if (site.offline) return reply({ error: "UNAVAILABLE" }, 503);
          if (url.pathname.endsWith("/desktop/start")) {
            NodeAssert.equal(body().codeChallengeMethod, "S256");
            NodeAssert.equal(body().clientId, "vibeboss-desktop");
            challenge = body().codeChallenge;
            return reply({
              requestId: "test-id",
              userCode: "123456",
              expiresAt: serverTimeAt + 300000,
              intervalSeconds: 5,
            });
          }
          if (url.pathname.endsWith("/desktop/logout")) {
            if (site.signedOut) yield* Deferred.succeed(site.signedOut, undefined);
            return reply({ ok: true });
          }
          if (url.pathname === "/api/vb/status") {
            NodeAssert.ok(req.headers.authorization);
            yield* Queue.offer(checked, undefined);
            if (site.block) return yield* Effect.never;
            if (site.statusError) return reply({ error: site.statusError }, 401);
            return reply({ ...account, serverTimeAt, email: "test@example.org" });
          }
          NodeAssert.ok(req.headers["x-vibeboss-proof"] === digest(req.body.body));
          if (url.pathname.endsWith("/desktop/exchange")) {
            NodeAssert.ok(digest(body().codeVerifier) === challenge);
            site.polls.push(serverTimeAt);
            if (site.denied) return reply({ error: "DESKTOP_DENIED" }, 403);
            if (site.polls.length === 1) return reply({ intervalSeconds: 5 }, 202);
            if (site.polls.length === 2)
              return reply({ error: "RATE_LIMITED", retryAfter: 17 }, 429);
            return reply({
              session: "synthetic-private",
              deviceId: "device",
              expiresAt: serverTimeAt + 6000000,
            });
          }
          if (url.pathname === "/api/vb/trials") {
            site.trials++;
            Object.assign(account, {
              state: "active",
              kind: "trial",
              endsAt: serverTimeAt + 86400000,
              trial: { accountRemaining: 2, canStart: false },
            });
            return reply({ ...account, serverTimeAt, email: "test@example.org" });
          }
          NodeAssert.equal(url.pathname, "/api/vb/lease");
          site.issues.push(body().bindIfFree);

          entitlement = desktop.entitlement();
          return reply({
            lease: entitlement,
            serverTimeAt,
            bindingVersion: 1,
            expiresAt: Math.min(
              account.endsAt ?? Infinity,
              serverTimeAt + (options.ttl ?? 21600000),
            ),
          });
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
          if (url.pathname.endsWith("/release")) {
            NodeAssert.ok(!req.headers["x-vibeboss-entitlement"]);
            site.released++;
            yield* Queue.offer(releases, undefined);
            if (site.offline) return reply({ error: "unavailable" }, 503);
          } else NodeAssert.ok(req.headers["x-vibeboss-entitlement"] === entitlement);

          if (url.pathname.endsWith("/claim")) {
            claims.push(yield* Clock.currentTimeMillis);
            yield* Queue.offer(requested, undefined);
            if (options.holdClaim) yield* Effect.sleep("20 seconds");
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
              headers: {
                "x-vibeboss-proof": req.headers["x-vibeboss-proof"],
                ...(req.headers["x-vibeboss-entitlement"] && {
                  "x-vibeboss-entitlement": req.headers["x-vibeboss-entitlement"],
                }),
              },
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
        if (url.hostname === "custom.example.org")
          return reply({
            environmentId: desktop.environmentId,
            label: "test",
            platform: { os: "darwin", arch: "arm64" },
            serverVersion: "0.1.9",
            capabilities: { repositoryIdentity: true },
          });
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
      VIBEBOSS_TUNNEL_ISSUER: options.issuerOverride ?? (options.packaged ? undefined : issuer),
    });
    const environment = DesktopEnvironment.layer({
      dirname: dir,
      homeDirectory: dir,
      platform: options.wsl ? "win32" : "darwin",
      processArch: "arm64",
      appVersion: "0.1.9",
      appPath: dir,
      isPackaged: !!options.packaged,
      resourcesPath: dir,
      runningUnderArm64Translation: false,
    }).pipe(Layer.provide(config));
    const deps = Layer.mergeAll(
      DailyActivity.layerDisabled,
      environment,
      config,
      Policy.layerTest(),
      // An OS stat during a simulated restart must not race the next clock advance.
      Layer.succeed(FileSystem.FileSystem, {
        ...fs,
        stat: (path) => (path === binary ? Effect.succeed(binaryInfo) : fs.stat(path)),
        readLink: (path) =>
          Effect.withFiber((writer) => {
            if (path.endsWith("vibeboss-free-tunnel.json") && encryptions.length) {
              if (site.leaseWriters) Queue.offerUnsafe(site.leaseWriters, writer);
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
      Layer.succeed(HostProcess.Environment, options.env ?? {}),
      Layer.succeed(EdgeLookup, (hostname) => {
        lookups.push(hostname);
        const first = hostname === "region1.v2.argotunnel.com";
        if (options.edgeAnswers) return Effect.succeed(options.edgeAnswers[first ? 0 : 1]);
        return Effect.succeed(
          first
            ? ["192.0.2.1", "192.0.2.1", "192.0.2.3", "2001:db8::1", "2001:db8::3"]
            : ["192.0.2.2", "192.0.2.4", "2001:db8::2", "2001:db8::4"],
        );
      }),
      Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        connector(started, attempts, fault, commands),
      ),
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
      if (!options.login) {
        yield* Queue.take(checked);
        yield* TestClock.adjust("0 millis");
        NodeAssert.equal((yield* status).account.state, "active");
        yield* mobile.execute({ action: "free" });
      }
      yield* verify({
        account,
        site,
        checked,
        requested,
        releases,
        status,
        connected,
        started,
        commands,
        lookups,
        attempts,
        full,
        ingress,
        renewed,
        mobile,
        auth,
        sessions,
        api,
        db,
        expireLine: Effect.promise(async () => {
          await db.prepare("UPDATE allocations SET access_until=0").run();
          await f.cron();
          NodeAssert.equal(api.tunnels.size, 0);
        }),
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

it.effect("retries fatal SRV discovery immediately and rediscovers edges on the next network", () =>
  withFreeTunnel(
    { failures: ["srv", "running-exit"], env: { TUNNEL_EDGE_IP_VERSION: "4" } },
    ({ started, commands, status, claims, lookups, resume }) =>
      Effect.gen(function* () {
        yield* Queue.take(started);
        yield* TestClock.adjust("4 seconds");
        NodeAssert.equal(commands.length, 2);
        NodeAssert.equal((yield* status).phase, "online");
        NodeAssert.equal(commands[0].includes("--edge"), false);
        NodeAssert.deepEqual(commands[1].slice(-9), [
          "--edge",
          "192.0.2.1:7844",
          "--edge",
          "192.0.2.2:7844",
          "--edge",
          "192.0.2.3:7844",
          "--edge",
          "192.0.2.4:7844",
          "run",
        ]);
        yield* TestClock.adjust("7 seconds");
        resume();
        yield* TestClock.adjust("68 seconds");
        NodeAssert.equal(commands.length, 3);
        NodeAssert.deepEqual(commands[2], commands[0]);
        NodeAssert.equal((yield* status).phase, "online");
        NodeAssert.equal(claims.length, 1);
        NodeAssert.deepEqual(lookups.sort(), [
          "region1.v2.argotunnel.com",
          "region2.v2.argotunnel.com",
        ]);
      }),
  ),
);

it.effect("waits for the normal retry when only one distinct permitted edge remains", () =>
  withFreeTunnel(
    {
      failures: ["srv"],
      env: { TUNNEL_EDGE_IP_VERSION: "4" },
      edgeAnswers: [["192.0.2.1", "2001:db8::1"], ["192.0.2.1"]],
    },
    ({ started, commands, status, lookups }) =>
      Effect.gen(function* () {
        yield* Queue.take(started);
        yield* TestClock.adjust("59 seconds");
        NodeAssert.equal(lookups.length, 2);
        NodeAssert.equal(commands.length, 1);
        NodeAssert.equal((yield* status).phase, "process-error");
        yield* TestClock.adjust("12 seconds");
        NodeAssert.equal(commands.length, 2);
        NodeAssert.deepEqual(commands[1], commands[0]);
        NodeAssert.equal((yield* status).phase, "online");
      }),
  ),
);

it.effect("keeps four active slots when each region returns one IPv4 and one IPv6", () =>
  withFreeTunnel(
    {
      failures: ["srv"],
      edgeAnswers: [
        ["192.0.2.1", "2001:db8::1"],
        ["192.0.2.2", "2001:db8::2"],
      ],
    },
    ({ started, commands, status }) =>
      Effect.gen(function* () {
        yield* Queue.take(started);
        yield* TestClock.adjust("4 seconds");
        NodeAssert.equal((yield* status).phase, "online");
        NodeAssert.deepEqual(
          commands[1].filter((arg) => arg.endsWith(":7844")),
          ["192.0.2.1:7844", "[2001:db8::1]:7844", "192.0.2.2:7844", "[2001:db8::2]:7844"],
        );
      }),
  ),
);

it.effect("keeps both IP families and only tries static edges once per connection attempt", () =>
  withFreeTunnel({ failures: ["srv", "srv"] }, ({ started, commands, status, lookups }) =>
    Effect.gen(function* () {
      yield* Queue.take(started);
      yield* TestClock.adjust("59 seconds");
      NodeAssert.equal(commands.length, 2);
      NodeAssert.equal(lookups.length, 2);
      NodeAssert.deepEqual(
        commands[1].filter((arg) => arg.endsWith(":7844")),
        [
          "192.0.2.1:7844",
          "192.0.2.2:7844",
          "192.0.2.3:7844",
          "192.0.2.4:7844",
          "[2001:db8::1]:7844",
          "[2001:db8::2]:7844",
          "[2001:db8::3]:7844",
          "[2001:db8::4]:7844",
        ],
      );
      yield* TestClock.adjust("12 seconds");
      NodeAssert.equal(commands.length, 3);
      NodeAssert.deepEqual(commands[2], commands[0]);
      NodeAssert.equal((yield* status).phase, "online");
    }),
  ),
);

it.effect.each([
  ["normal DNS", [], {}],
  ["a management DNS warning and unrelated exit", ["management-dns"], {}],
  ["a previously registered connector", ["registered-srv"], {}],
  ["an explicit edge", ["srv"], { TUNNEL_EDGE: "192.0.2.10:7844" }],
])("preserves default discovery and retry timing with %s", ([, failures, env]) =>
  withFreeTunnel({ failures, env }, ({ started, commands, status, lookups }) =>
    Effect.gen(function* () {
      yield* Queue.take(started);
      yield* TestClock.adjust("5 seconds");
      NodeAssert.equal(commands.length, 1);
      NodeAssert.equal(commands[0].includes("--edge"), false);
      if (failures.length === 0) NodeAssert.equal((yield* status).phase, "online");
      yield* TestClock.adjust("65 seconds");
      NodeAssert.equal(commands.length, failures.length ? 2 : 1);
      NodeAssert.deepEqual(commands.at(-1), commands[0]);
      NodeAssert.deepEqual(lookups, []);
      NodeAssert.equal((yield* status).phase, "online");
    }),
  ),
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

it.effect.each([
  ["after it was online", [0, 7000, 11000, 11000, 11000]],
  ["right after it registers", [7000, 11000, 11000]],
])("keeps a registered connector while the network is slow %s", ([, slow]) => {
  const delays = [...slow];
  return withFreeTunnel(
    {
      publicProbe: Effect.suspend(() => Effect.sleep(delays.shift() ?? 0)),
      renew: (reply) => Effect.succeed(reply({ status: "renewed", generation: 1 })),
    },
    ({ started, ingress, status, attempts }) =>
      Effect.gen(function* () {
        yield* Queue.take(started);
        yield* TestClock.adjust("3 seconds");
        yield* Queue.takeAll(ingress);
        yield* TestClock.adjust("100 seconds");
        NodeAssert.deepEqual(delays, []);
        NodeAssert.equal(yield* Queue.size(ingress), 0, "a slow network closed the phone ingress");
        NodeAssert.equal(yield* Queue.size(attempts), 1);
        NodeAssert.equal((yield* status).phase, "online");
      }),
  );
});

it.effect(
  "restarts after two minutes of failed public probes and recovers on the same address",
  () => {
    let broken = false;
    return withFreeTunnel(
      {
        publicProbe: Effect.suspend(() => (broken ? Effect.sleep("11 seconds") : Effect.void)),
        renew: (reply) => Effect.succeed(reply({ status: "renewed", generation: 1 })),
      },
      ({ connected, ingress, status, attempts }) =>
        Effect.gen(function* () {
          const address = yield* connected;
          yield* Queue.takeAll(ingress);
          broken = true;
          yield* TestClock.adjust("2 minutes");
          NodeAssert.equal(yield* Queue.size(ingress), 0, "restarted before the outage limit");
          yield* TestClock.adjust("50 seconds");
          NodeAssert.deepEqual(Array.from(yield* Queue.takeAll(ingress)), [null]);
          NodeAssert.equal((yield* status).phase, "offline");
          broken = false;
          yield* TestClock.adjust("66 seconds");
          NodeAssert.equal(yield* Queue.size(attempts), 2);
          NodeAssert.equal(yield* connected, address);
        }),
    );
  },
);

it.effect("stops the connector and its retry timer when the issuer revokes access", () =>
  withFreeTunnel(
    { renew: (reply) => Effect.succeed(reply({ error: "binding-superseded" }, 403)) },
    ({ mobile, connected, attempts, status, resume, releases }) =>
      Effect.gen(function* () {
        yield* connected;
        resume();
        // Release starts only after the state change has reached disk.
        yield* Queue.take(releases);
        yield* mobile.backendChanged(local, "test-only");
        yield* TestClock.adjust("15 minutes");
        NodeAssert.equal((yield* status).enabled, false);
        NodeAssert.equal(yield* Queue.size(attempts), 1);
      }),
  ),
);

it.effect.each([
  ["binding-superseded", "device-mismatch"],
  ["device-mismatch", "verification-failed"],
])("tells a %s rejection apart as %s", ([error, phase]) =>
  withFreeTunnel(
    { renew: (reply) => Effect.succeed(reply({ error }, 403)) },
    ({ connected, status, resume, releases }) =>
      Effect.gen(function* () {
        yield* connected;
        resume();
        yield* Queue.take(releases);
        const settled = yield* status.pipe(
          Effect.tap(() => TestClock.withLive(Effect.sleep("10 millis"))),
          Effect.repeat({ while: (state) => state.phase === "pending-release" }),
        );
        NodeAssert.equal(settled.phase, phase);
        NodeAssert.equal(settled.enabled, false);
        NodeAssert.equal(settled.account.otherComputer, undefined);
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
      renew: (reply) => Effect.succeed(reply({ error: "binding-superseded" }, 403)),
    },
    ({ setupFaults, mobile, resume, encryptions, attempts, renewals, releases }) =>
      Effect.gen(function* () {
        NodeAssert.equal(yield* Queue.take(setupFaults), "encrypt");
        if (stop === "disable") yield* mobile.execute({ action: "disable" });
        resume();
        yield* Queue.take(releases);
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
      const issuer = yield* makeIssuer();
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

it.effect(
  "requires browser approval, obeys polling backoff and only spends a pass on request",
  () =>
    withFreeTunnel(
      { login: true },
      ({ account, site, mobile, status, checked, connected, claims }) =>
        Effect.gen(function* () {
          const send = (action) => mobile.execute({ action });
          NodeAssert.equal((yield* status).account.state, "signed-out");
          NodeAssert.equal((yield* send("free")).enabled, false);
          const pending = (yield* send("login")).account;
          NodeAssert.equal(
            pending.authorizationUrl,
            "https://vibeboss.io/authorize?request=test-id",
          );
          NodeAssert.equal(pending.code, "123456");
          yield* send("cancel-login");
          yield* TestClock.adjust("10 seconds");
          NodeAssert.equal(site.polls.length, 0);
          site.denied = true;
          yield* send("login");
          yield* TestClock.adjust("10 seconds");
          NodeAssert.equal((yield* status).account.problem, "authorization");
          site.denied = false;
          site.polls = [];
          const start = yield* Clock.currentTimeMillis;
          yield* send("login");
          yield* TestClock.adjust("27 seconds");
          yield* Queue.take(checked);
          yield* TestClock.adjust("0 millis");
          NodeAssert.deepEqual(
            site.polls.map((t) => t - start),
            [5000, 10000, 27000],
          );
          const signed = yield* status;
          NodeAssert.ok(!JSON.stringify(signed).includes("synthetic-private"));
          NodeAssert.equal(signed.account.state, "none");
          NodeAssert.equal(signed.account.tickets, 3);
          NodeAssert.equal(site.trials, 0);
          yield* send("trial");
          yield* TestClock.adjust("0 millis");
          yield* send("trial");
          NodeAssert.equal(site.trials, 1);
          NodeAssert.equal((yield* status).account.state, "trial");
          NodeAssert.equal((yield* status).account.tickets, 2);
          NodeAssert.equal(claims.length, 0);
          yield* send("free");
          yield* connected;
          NodeAssert.deepEqual(site.issues, [true]);
          const now = yield* Clock.currentTimeMillis;
          account.kind = "subscription";
          account.endsAt = now + 30 * 86400000;
          yield* send("refresh");
          yield* TestClock.adjust("0 millis");
          NodeAssert.equal((yield* status).account.state, "active");
          NodeAssert.deepEqual(site.issues, [true, false]);
          account.endsAt = now + 72 * 3600000;
          yield* send("refresh");
          yield* TestClock.adjust("0 millis");
          NodeAssert.equal((yield* status).account.state, "expiring");
          account.endsAt = now;
          account.state = "expired";
          account.nextStartsAt = now + 86400000;
          yield* send("refresh");
          yield* TestClock.adjust("0 millis");
          NodeAssert.equal((yield* status).account.state, "expired");
          NodeAssert.equal((yield* status).account.nextStartsAt, account.nextStartsAt);
          NodeAssert.equal((yield* status).enabled, true);
          yield* send("logout");
          NodeAssert.equal((yield* status).account.state, "signed-out");
          NodeAssert.equal((yield* status).account.problem, undefined);
        }),
    ),
);

it.effect.each(["free", "custom"])(
  "signing out an invalid session with an online %s tunnel",
  (route) =>
    withFreeTunnel({}, ({ site, connected, mobile, started, status }) =>
      Effect.gen(function* () {
        yield* connected;
        if (route === "custom") {
          yield* mobile.execute({
            action: "enable",
            domain: "custom.example.org",
            token: "fixture-custom",
          });
          yield* Queue.take(started);
          yield* TestClock.adjust("0 millis");
          NodeAssert.equal((yield* status).phase, "online");
        }
        site.leaseWriters = yield* Queue.unbounded();
        site.signedOut = yield* Deferred.make();
        site.statusError = route === "free" ? "AUTH_REQUIRED" : "ACCOUNT_DISABLED";
        yield* mobile.execute({ action: "refresh" });
        yield* Deferred.await(site.signedOut);
        if (route === "free") {
          // Wait for both the stop and the release receipt to be persisted.
          yield* Queue.take(site.leaseWriters);
          yield* Fiber.join(yield* Queue.take(site.leaseWriters));
        }
        const { phase, enabled, domain, account } = yield* status;
        NodeAssert.deepEqual(
          { phase, enabled, domain, account },
          {
            phase: route === "free" ? "off" : "online",
            enabled: route === "custom",
            domain: route === "free" ? "" : "custom.example.org",
            account: { state: "signed-out", refreshing: false, problem: "session-expired" },
          },
        );
      }),
    ),
);

it.effect("closes the admitted hostname at the independent deadline while status is stalled", () =>
  withFreeTunnel({ ttl: 15000 }, ({ site, mobile, status, connected, sessions, releases }) =>
    Effect.gen(function* () {
      const host = yield* connected;
      const req = { url: "/ws", protocol: "https", headers: { host, origin: "https://" + host } };
      NodeAssert.ok(sessions.mobileAccess.acceptsFree(req));
      site.offline = true;
      yield* mobile.execute({ action: "refresh" });
      yield* TestClock.adjust("1 second");
      NodeAssert.equal((yield* status).account.problem, "offline");
      NodeAssert.equal((yield* status).account.state, "active");
      NodeAssert.ok(sessions.mobileAccess.acceptsFree(req));
      site.offline = false;
      site.block = true;
      yield* mobile.execute({ action: "refresh" });
      yield* TestClock.adjust("11 seconds");
      NodeAssert.ok(sessions.mobileAccess.blocked(req));
      yield* Queue.take(releases);
      NodeAssert.notEqual((yield* status).account.state, "expired");
    }),
  ),
);

it.effect.each(["disable", "enable", "logout"])("a slow claim cannot undo %s", (action) =>
  withFreeTunnel(
    { holdClaim: true },
    ({ site, mobile, status, requested, releases, attempts, backend }) =>
      Effect.gen(function* () {
        yield* Queue.take(requested);
        site.offline = action === "logout";
        yield* mobile.execute(
          action === "enable"
            ? { action, domain: "custom.example.org", token: "fixture-custom" }
            : { action },
        );
        yield* Queue.take(releases);
        yield* TestClock.adjust("31 seconds");
        const result = yield* status;
        NodeAssert.equal(result.enabled, action === "enable");
        NodeAssert.equal(result.domain, action === "enable" ? "custom.example.org" : "");
        NodeAssert.equal(yield* Queue.size(attempts), action === "enable" ? 1 : 0);
        if (action === "logout") {
          NodeAssert.equal(result.account.state, "signed-out");
          NodeAssert.equal(result.phase, "pending-release");
          site.offline = false;
          yield* Queue.clear(releases);
          yield* mobile.backendChanged(backend, "test-only");
          yield* Queue.take(releases);
          NodeAssert.equal((yield* status).account.state, "signed-out");
        }
      }),
  ),
);

it.effect("refreshes after three hours and detects a rebind on wake", () =>
  withFreeTunnel(
    { renew: (reply) => Effect.succeed(reply({ status: "renewed", generation: 0 })) },
    ({ account, site, connected, status, resume, releases }) =>
      Effect.gen(function* () {
        yield* connected;
        yield* TestClock.adjust("3 hours");
        NodeAssert.deepEqual(site.issues, [true, false]);
        account.binding = {
          deviceId: "new",
          name: "New computer",
          version: 2,
          isCurrentDevice: false,
        };
        resume();
        yield* Queue.take(releases);
        const state = yield* status;
        NodeAssert.equal(state.account.otherComputer, "New computer");
        NodeAssert.equal(state.domain, "");
        NodeAssert.deepEqual(site.issues, [true, false]);
      }),
  ),
);

it.effect("a development desktop refuses a retired Worker address", () =>
  withFreeTunnel({ issuerOverride: retiredIssuer }, ({ mobile, claims }) =>
    Effect.gen(function* () {
      const result = yield* mobile.execute({ action: "free" });
      NodeAssert.equal(result.phase, "unconfigured");
      NodeAssert.equal(result.enabled, false);
      NodeAssert.equal(claims.length, 0);
    }),
  ),
);

it.effect("a packaged desktop uses the new issuer and reclaims an expired line on startup", () =>
  withFreeTunnel({ packaged: true }, ({ connected, mobile, backend, expireLine, current }) =>
    Effect.gen(function* () {
      const address = yield* connected;
      const previous = current().id;
      yield* mobile.backendChanged(null);
      yield* expireLine;
      yield* mobile.backendChanged(backend, "test-only");
      NodeAssert.equal(yield* connected, address);
      NodeAssert.notEqual(current().id, previous);
    }),
  ),
);

it.effect.each([false, true])(
  "can turn on again after an obsolete proof (already released: %s)",
  (released) =>
    withFreeTunnel(
      { packaged: true, issuerOverride: retiredIssuer },
      ({
        connected,
        site,
        resume,
        releases,
        mobile,
        backend,
        status,
        checked,
        current,
        expireLine,
      }) =>
        Effect.gen(function* () {
          const address = yield* connected;
          const previous = current().id;
          site.proofAudience = retiredIssuer;
          resume();
          yield* Queue.take(releases);
          yield* TestClock.adjust("0 millis");
          NodeAssert.equal((yield* status).phase, "pending-release");
          NodeAssert.equal((yield* status).enabled, false);
          yield* mobile.backendChanged(null);
          if (released) yield* expireLine;
          yield* Queue.clear(checked);
          site.proofAudience = undefined;
          site.leaseWriters = yield* Queue.unbounded();
          yield* mobile.backendChanged(backend, "test-only");
          // The release request can finish before its receipt is persisted and the switch is usable.
          yield* Fiber.join(yield* Queue.take(site.leaseWriters));
          yield* Queue.take(checked);
          yield* TestClock.adjust("0 millis");
          NodeAssert.equal((yield* status).phase, "off");
          yield* mobile.execute({ action: "free" });
          NodeAssert.equal(yield* connected, address);
          NodeAssert.notEqual(current().id, previous);
        }),
    ),
);

it.effect(
  "uses the same environment key for account proofs and the Worker's entitlement hash",
  () =>
    Effect.gen(function* () {
      const secret = NodeCrypto.randomUUID();
      const config = Layer.effect(
        Config.ServerConfig,
        Effect.map(Config.ServerConfig, (c) => ({
          ...c,
          mode: "desktop",
          desktopBootstrapSecret: secret,
        })),
      ).pipe(Layer.provide(Config.layerTest(process.cwd(), { prefix: "vb-proof-" })));
      const services = yield* Layer.build(
        HttpRouter.serve(TunnelProof.layer, { disableLogger: true, disableListenLog: true }).pipe(
          Layer.provide(EnvironmentKeys.layer),
          Layer.provide(Secrets.layer),
          Layer.provide(Environment.layerIdentity),
          Layer.provide(config),
          Layer.provideMerge(NodeHttpServer.layerTest),
        ),
      );
      const http = yield* HttpServer.makeTestClient.pipe(
        Effect.provide(NodeHttpClient.layerNodeHttp),
        Effect.provide(services),
      );
      const request = Effect.fnUntraced(function* (fields) {
        const body = JSON.stringify({
          jti: NodeCrypto.randomUUID(),
          iat: Math.floor((yield* Clock.currentTimeMillis) / 1000),
          aud: "https://vibeboss.io",
          ...fields,
        });
        const result = yield* http.execute(
          HttpClientRequest.post(tunnelProofPath).pipe(
            HttpClientRequest.bodyText(body, "application/json"),
            HttpClientRequest.setHeader("x-vibeboss-local", yield* localTunnelMac(secret, body)),
          ),
        );
        return result.status === 200 ? yield* result.json : null;
      });
      const identity = yield* request({ action: "identity" });
      const key = NodeCrypto.createPublicKey({
        key: Buffer.from(identity.publicKey, "base64url"),
        format: "der",
        type: "spki",
      });
      const check = (signed, typ) => {
        const [header, payload, signature] = signed.proof.split(".");
        NodeAssert.ok(
          NodeCrypto.verify(
            null,
            Buffer.from(header + "." + payload),
            key,
            Buffer.from(signature, "base64url"),
          ),
        );
        const decoded = JSON.parse(Buffer.from(header, "base64url").toString());
        NodeAssert.equal(decoded.alg, "EdDSA");
        NodeAssert.equal(decoded.typ, typ);
        const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
        NodeAssert.equal(claims.environmentId, identity.environmentId);
        NodeAssert.equal(claims.fingerprint, identity.fingerprint);
        return claims;
      };
      const hash = NodeCrypto.createHash("sha256").update("fixture").digest("base64url");
      for (const action of ["desktop/exchange", "trials", "lease"]) {
        const claims = check(
          yield* request({ action, sha256: hash }),
          "vibeboss-account-proof+jwt",
        );
        NodeAssert.equal(claims.path, "/api/vb/" + action);
        NodeAssert.equal(claims.sha256, hash);
        NodeAssert.equal(claims.aud, "https://vibeboss.io");
      }
      const register = { action: "register", aud: productionIssuer };
      NodeAssert.equal(yield* request(register), null);
      for (const aud of [retiredIssuer, "https://tunnels.vibeboss.io.example.org"]) {
        NodeAssert.equal(yield* request({ ...register, entitlementHash: hash, aud }), null);
      }
      const signed = yield* request({ ...register, entitlementHash: hash });
      const claims = check(signed, "vibeboss-free-tunnel+jwt");
      NodeAssert.equal(claims.aud, productionIssuer);
      NodeAssert.equal(claims.entitlementHash, hash);
      NodeAssert.deepEqual(JSON.parse(signed.body), { action: "register" });
      const recovery = yield* request({ ...register, purpose: "release" });
      NodeAssert.deepEqual(JSON.parse(recovery.body), { action: "register", purpose: "release" });
    }).pipe(Effect.provide(Layer.mergeAll(Crypto.layer, Services.layer))),
);
