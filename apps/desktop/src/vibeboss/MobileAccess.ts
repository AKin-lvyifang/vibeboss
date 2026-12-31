import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import type { DesktopCommunityCommand, CommunityReply } from "@t3tools/contracts/vibebossCommunity";
import type {
  VibeBossMobileAccessCommand,
  VibeBossMobileAccessState,
} from "@t3tools/contracts/vibebossMobileAccess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as CloudflaredRuntime from "@t3tools/shared/VibeBossCloudflaredRuntime";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FiberHandle from "effect/FiberHandle";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { VIBEBOSS_ACCOUNT_CHANGED_CHANNEL } from "../ipc/channels.ts";
import { makeIngressClient } from "./FreeTunnelClient.ts";
import { resolveFreeTunnelEdges } from "./FreeTunnelEdges.ts";
import { canEncrypt, makeLease, supervise } from "./FreeTunnelLease.ts";
import { makeAccount } from "./VibeBossAccount.ts";

const SavedTunnel = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.Boolean,
    domain: Schema.String,
    localUrl: Schema.String,
    encryptedToken: Schema.String,
    preferFree: Schema.optionalKey(Schema.Boolean),
  }),
);
type SavedTunnel = typeof SavedTunnel.Type;
const encodeTunnel = Schema.encodeEffect(SavedTunnel);
const decodeTunnel = Schema.decodeUnknownEffect(SavedTunnel);
type Phase = VibeBossMobileAccessState["phase"];
// A slow office network can stall public probes for tens of seconds while the connector stays
// registered. Restarting then turns slowness into an outage, so wait this long first.
const PUBLIC_PROBE_OUTAGE_LIMIT = Duration.toMillis("2 minutes");

export class MobileAccess extends Context.Service<
  MobileAccess,
  {
    readonly community: (input: DesktopCommunityCommand) => Effect.Effect<CommunityReply>;
    readonly backendChanged: (url: URL | null, secret?: string) => Effect.Effect<void>;
    readonly execute: (
      command: VibeBossMobileAccessCommand,
    ) => Effect.Effect<VibeBossMobileAccessState>;
  }
>()("@t3tools/desktop/vibeboss/MobileAccess") {}

function publicDomain(value: string) {
  const domain = value
    .trim()
    .replace(/^https:\/\//i, "")
    .replace(/\/$/, "")
    .toLowerCase();
  return domain.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain) &&
    !/\.(?:local|localhost|internal)$/.test(domain)
    ? domain
    : null;
}

const compareEnvironments = Effect.fn("MobileAccess.probe")(
  function* (localUrl: string, target: string, _timeout?: Duration.Input) {
    const client = yield* HttpClient.HttpClient;
    const descriptor = (origin: string) =>
      client
        .get(new URL("/.well-known/t3/environment", origin))
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(ExecutionEnvironmentDescriptor)),
        );
    const local = yield* descriptor(localUrl);
    const remote = yield* descriptor(target);
    return local.environmentId === remote.environmentId
      ? ("online" as const)
      : ("wrong-server" as const);
  },
  (effect, _localUrl, _target, timeout?: Duration.Input) =>
    effect.pipe(
      Effect.scoped,
      Effect.timeout(timeout ?? "6 seconds"),
      Effect.orElseSucceed(() => "offline" as const),
    ),
);

export const probeMobileEndpoint = (localUrl: string, domain: string, timeout?: Duration.Input) =>
  compareEnvironments(localUrl, "https://" + domain, timeout);

const make = Effect.gen(function* () {
  const { stateDir, baseDir, isPackaged, platform } = yield* DesktopEnvironment.DesktopEnvironment;
  const policy = yield* DesktopManagedPolicy.DesktopManagedPolicy;
  const safe = yield* ElectronSafeStorage.ElectronSafeStorage;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const client = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // GitHub release assets redirect to a download host. The identity probe must stay on the configured origin.
  const binaries = yield* RelayClient.makeCloudflaredRelayClient({ baseDir }).pipe(
    Effect.provideService(HttpClient.HttpClient, client.pipe(HttpClient.followRedirects(5))),
  );
  const filePath = path.join(stateDir, "vibeboss-mobile-access.json");
  const handle = yield* FiberHandle.make<void>();
  const lock = (yield* Semaphore.make(1)).withPermits(1);
  const phase = yield* Ref.make<Phase>("off");
  const set = (value: Phase) => Ref.set(phase, value).pipe(Effect.asVoid);
  const updateIngress = yield* makeIngressClient();
  let backendSecret: string | undefined;
  let localUrl = "";
  let saved: SavedTunnel | undefined;

  const encryptionAvailable = canEncrypt(safe);
  const makeAttempt = Effect.fnUntraced(function* (
    config: SavedTunnel,
    checkLease?: Effect.Effect<void>,
  ) {
    const managed = checkLease !== undefined;
    const secret = backendSecret;
    let wasOnline = false;
    let retryAfter = 0;
    let needsClose = false;
    const admission = Effect.fnUntraced(function* (hostname: string | null) {
      if (!secret) return !managed;
      // An interrupted open may have reached the server. Close it even without an acknowledgement.
      if (hostname !== null) needsClose = true;
      const result = yield* updateIngress(config.localUrl, secret, hostname, managed);
      if (hostname === null) needsClose = false;
      if (result === true) return true;
      retryAfter = Math.max(retryAfter, result.retryAfter);
      return false;
    });
    const closeIngress = Effect.suspend(() =>
      needsClose ? admission(null).pipe(Effect.asVoid) : Effect.void,
    );
    // A WSL primary can be addressed by distro IP while cloudflared uses Windows loopback.
    const backend = new URL(config.localUrl);
    const connectorOrigin =
      managed && platform === "win32" && backend.protocol === "http:"
        ? new URL("http://127.0.0.1:" + backend.port).origin
        : config.localUrl;
    let wrongBackend = false;
    const beforeSpawn = Effect.gen(function* () {
      if (!(yield* admission(null))) return false;
      if (connectorOrigin === config.localUrl) return true;
      const identity = yield* compareEnvironments(config.localUrl, connectorOrigin).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );
      wrongBackend = identity === "wrong-server";
      return identity === "online";
    });
    const running =
      yield* SubscriptionRef.make<CloudflaredRuntime.ConnectorProcessState>("stopped");
    const makeRuntime = CloudflaredRuntime.make({
      beforeSpawn,
      requestRecovery: () => checkLease ?? Effect.void,
      restartMode: managed ? "owner" : "runtime",
      onProcessChange: (state) =>
        SubscriptionRef.set(running, state).pipe(
          Effect.andThen(state !== "running" && !managed ? closeIngress : Effect.void),
        ),
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.provideService(RelayClient.RelayClient, binaries),
    );
    type Runtime = Effect.Success<typeof makeRuntime>;
    let runtime: Runtime | undefined;
    const probe = Effect.fnUntraced(function* (active: Runtime) {
      yield* set("starting");
      let admitted = false;
      let failingSince: number | null = null;
      const deadline =
        (yield* Clock.currentTimeMillis) +
        Duration.toMillis(CloudflaredRuntime.CONNECTOR_REGISTRATION_TIMEOUT);
      while (true) {
        if (managed) {
          const info = yield* active.inspectConnector;
          if (
            (info?.hostname && info.hostname !== config.domain) ||
            (info?.origin && info.origin !== connectorOrigin)
          )
            return "wrong-server" as const;
          if (
            !info?.readyConnections ||
            info.readyConnections < 1 ||
            !info.hostname ||
            !info.origin ||
            !info.exclusiveIngress
          ) {
            if (admitted || (yield* Clock.currentTimeMillis) >= deadline) {
              yield* checkLease;
              return "process-error" as const;
            }
            if (info?.readyConnections === 0) yield* checkLease;
            yield* Effect.sleep("2 seconds");
            continue;
          }
        }
        if (!admitted) {
          if (!(yield* admission(config.domain))) return "process-error" as const;
          admitted = true;
        }
        const result = yield* probeMobileEndpoint(
          config.localUrl,
          config.domain,
          failingSince === null ? undefined : "10 seconds",
        ).pipe(Effect.provideService(HttpClient.HttpClient, client));
        if (result === "wrong-server") return result;
        if (managed && result === "offline") {
          const now = yield* Clock.currentTimeMillis;
          if (failingSince === null) {
            failingSince = now;
            yield* checkLease;
          } else if (now - failingSince >= PUBLIC_PROBE_OUTAGE_LIMIT) return result;
          yield* Effect.sleep("2 seconds");
          continue;
        }
        failingSince = null;
        if (result === "online") wasOnline = true;
        yield* set(result);
        yield* Effect.sleep(result === "online" ? "30 seconds" : "5 seconds");
      }
    });
    const attempt = Effect.gen(function* () {
      if (!(yield* encryptionAvailable)) return "storage-error" as const;
      const token = yield* safe.decryptString(
        yield* Effect.fromResult(Base64.decode(config.encryptedToken)),
      );
      const binary = yield* binaries.resolve;
      if (binary.status === "unsupported") return "install-error" as const;
      if (binary.status === "missing") {
        yield* set("installing");
        if (!(yield* binaries.install.pipe(Effect.orElseSucceed(() => null)))) {
          return "install-error" as const;
        }
      }
      wrongBackend = false;
      yield* set("starting");
      const active = (runtime ??= yield* makeRuntime);
      const connector = { providerKind: "cloudflare_tunnel" as const, connectorToken: token };
      const started = yield* active.applyConfig(connector);
      if (started.status !== "running") {
        return wrongBackend ? ("wrong-server" as const) : ("process-error" as const);
      }
      const changes = SubscriptionRef.changes(running);
      if (managed) {
        const exited = changes.pipe(
          Stream.filter((state) => state !== "running"),
          Stream.runHead,
          Effect.map((state) =>
            Option.contains(state, "srv-failed")
              ? ("srv-failed" as const)
              : ("process-error" as const),
          ),
        );
        const result = yield* Effect.raceFirst(probe(active), exited);
        if (result !== "srv-failed") return result;

        yield* active.applyConfig(null);
        const edges = yield* resolveFreeTunnelEdges;
        // With a single static address cloudflared can retry a refused connection without backoff.
        if (edges.length < 2) return "process-error" as const;
        const retry = yield* active.applyConfig(connector, edges);
        if (retry.status !== "running")
          return wrongBackend ? ("wrong-server" as const) : ("process-error" as const);
        return yield* Effect.raceFirst(
          probe(active),
          exited.pipe(Effect.as("process-error" as const)),
        );
      }
      const exit = yield* changes.pipe(
        Stream.switchMap((state) =>
          state === "running"
            ? Stream.fromEffect(probe(active))
            : Stream.fromEffectDrain(set("process-error")),
        ),
        Stream.runHead,
      );
      return Option.getOrElse(exit, () => "process-error" as const);
    }).pipe(
      Effect.orElseSucceed(() => "storage-error" as const),
      Effect.ensuring(
        closeIngress.pipe(Effect.andThen(() => runtime?.applyConfig(null) ?? Effect.void)),
      ),
    );

    return Effect.gen(function* () {
      retryAfter = 0;
      wasOnline = false;
      yield* set(yield* attempt);
      return { retryAfter, reset: wasOnline };
    });
  });
  // Read transport events for recovery, but never forward connector output to desktop logs.
  const silent = Effect.provideService(Logger.CurrentLoggers, new Set());
  const run = Effect.fnUntraced(
    function* (config: SavedTunnel, checkLease: Effect.Effect<void>) {
      const attempt = yield* makeAttempt(config, checkLease);
      return yield* supervise(attempt.pipe(Effect.flatMap(Effect.fail)), checkLease);
    },
    silent,
    Effect.scoped,
  );

  const allowed = policy.read.pipe(
    Effect.map((found) => found?.document.limits?.clients?.includes("remote") ?? true),
    Effect.orElseSucceed(() => false),
  );
  const changes = yield* Queue.sliding<void>(1);
  const notify = () => {
    Queue.offerUnsafe(changes, undefined);
  };
  const free = yield* makeLease({ stateDir, packaged: isPackaged, run, set, recheck: notify });
  const onSignOut = Effect.suspend(() => (saved?.enabled ? Effect.void : set("off")));
  const windows = yield* ElectronWindow.ElectronWindow;
  const accountChanged = windows.sendAll(VIBEBOSS_ACCOUNT_CHANGED_CHANNEL).pipe(Effect.ignoreCause);
  const account = yield* makeAccount(
    stateDir,
    platform,
    free,
    changes,
    allowed,
    onSignOut,
    accountChanged,
  );
  const stopManaged = Effect.gen(function* () {
    if (!free.snapshot().enabled) return;
    yield* account.halt;
    yield* free.stop;
    yield* account.run;
  });
  const power = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  yield* power.onSimpleEvent("resume", () => {
    free.wake();
    notify();
  });
  const snapshot = Effect.gen(function* () {
    const lease = free.snapshot();
    const enabled = lease.enabled || !!saved?.enabled;
    const phaseValue = yield* Ref.get(phase);
    const accountView = account.view();
    const useFree = lease.enabled || !saved || saved.preferFree;
    return {
      enabled,
      route: useFree ? ("free" as const) : ("custom" as const),
      account: accountView,
      customDomain: saved?.domain ?? "",
      domain: useFree ? lease.domain : (saved?.domain ?? ""),
      localUrl,
      phase:
        !enabled && lease.pendingRelease && accountView.problem !== "session-expired"
          ? ("pending-release" as const)
          : phaseValue === "pending-release" && !lease.pendingRelease
            ? ("off" as const)
            : phaseValue,
    } satisfies VibeBossMobileAccessState;
  });
  const start = Effect.gen(function* () {
    if (!saved?.enabled || !localUrl) return yield* set("off");
    if (!(yield* allowed)) return yield* set("blocked");
    if (saved.localUrl !== localUrl) return yield* set("port-changed");
    if (publicDomain(saved.domain) !== saved.domain) return yield* set("invalid");
    yield* set("starting");
    yield* FiberHandle.run(
      handle,
      makeAttempt(saved).pipe(Effect.flatten, silent, Effect.scoped, Effect.asVoid),
    );
  });

  const backendChanged = Effect.fn("MobileAccess.backendChanged")(
    function* (url: URL | null, secret?: string) {
      yield* FiberHandle.clear(handle);
      yield* account.halt;
      localUrl = url?.origin ?? "";
      yield* free.load(localUrl, secret);
      backendSecret = secret;
      yield* set(free.snapshot().enabled ? "starting" : "off");
      yield* account.load(localUrl, secret);
      if (!url) return yield* set("off");
      saved = yield* fs.readFileString(filePath).pipe(
        Effect.flatMap(decodeTunnel),
        Effect.catchIf(
          (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
          () => Effect.undefined,
        ),
      );
      if (free.snapshot().enabled) {
        if (!(yield* allowed)) return yield* set("blocked");
        return;
      }
      yield* start;
    },
    Effect.catch(() => set("storage-error")),
    lock,
  );

  const persist = Effect.fnUntraced(function* (next: SavedTunnel) {
    yield* writeFileStringAtomically({
      filePath,
      contents: yield* encodeTunnel(next),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    saved = next;
  });
  const change = Effect.fnUntraced(function* (command: VibeBossMobileAccessCommand) {
    if (command.action === "status") return;
    if (command.action === "cancel-login") return yield* account.cancel;
    if (command.action === "logout") return yield* account.logout;
    if (command.action === "refresh") return yield* account.refresh;
    if (command.action === "forget" || command.action === "disable") {
      if (command.action === "forget" && free.snapshot().enabled) {
        yield* fs.remove(filePath, { force: true });
        saved = undefined;
        return;
      }
      yield* FiberHandle.clear(handle);
      yield* stopManaged;
      yield* set("storage-error");
      if (command.action === "forget") {
        yield* fs.remove(filePath, { force: true });
        saved = undefined;
      } else if (saved) {
        yield* persist({ ...saved, enabled: false });
      }
      return yield* set("off");
    }
    if (!(yield* allowed)) return yield* set("blocked");
    if (command.action === "login") return yield* account.login;
    if (command.action === "trial") return yield* account.startTrial;
    if (command.action === "free") {
      if (!localUrl) return "storage-error" as const;
      const lease = free.snapshot();
      if (lease.enabled) return;
      if (!free.available()) return "unconfigured" as const;
      if (lease.pendingRelease) return "pending-release" as const;
      const view = account.view();
      if (view.otherComputer !== undefined) return "device-mismatch" as const;
      if (!["active", "trial", "expiring"].includes(view.state))
        return "subscription-required" as const;
      yield* FiberHandle.clear(handle);
      if (saved) yield* persist({ ...saved, enabled: false, preferFree: true });
      yield* account.activate;
      return;
    }
    if (command.action !== "enable") return;
    const domain = publicDomain(command.domain);
    const token = command.token?.trim();
    if (!domain || !localUrl || (!token && !saved) || (token && /\s/.test(token)))
      return "invalid" as const;
    if (!(yield* encryptionAvailable)) return "storage-error" as const;
    const encryptedToken = token
      ? Base64.encode(yield* safe.encryptString(token))
      : saved?.encryptedToken;
    if (!encryptedToken) return "invalid" as const;
    yield* stopManaged;
    yield* persist({ enabled: true, domain, localUrl, encryptedToken });
    yield* FiberHandle.clear(handle);
    yield* start;
  });
  const execute = Effect.fn("MobileAccess.execute")(function* (
    command: VibeBossMobileAccessCommand,
  ) {
    const error = yield* change(command).pipe(Effect.orElseSucceed(() => "storage-error" as const));
    const state = yield* snapshot;
    return error ? { ...state, phase: error } : state;
  }, lock);
  return MobileAccess.of({ backendChanged, execute, community: account.community });
});

export const layer = Layer.effect(MobileAccess, make);
