import type { RelayManagedEndpointRuntimeConfig } from "@t3tools/contracts/relay";
import { RotatingFileSink, RotatingFileSinkError } from "@t3tools/shared/logging";
import * as CloudflaredRuntime from "@t3tools/shared/VibeBossCloudflaredRuntime";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as RelayClientLedger from "./RelayClientLedger.ts";

export type CloudManagedEndpointRuntimeStatus = CloudflaredRuntime.RuntimeStatus;
export type ConnectorFacts = CloudflaredRuntime.ConnectorFacts;
export const isRejectedRelayClientTunnelOutput =
  CloudflaredRuntime.isRejectedRelayClientTunnelOutput;

export interface CloudManagedEndpointRecoveryRequest {
  readonly config: RelayManagedEndpointRuntimeConfig;
  /** The edge rejected the tunnel itself, so recovery can replace it instead of retrying a local failure. */
  readonly tunnelRejected: boolean;
  /** Public DNS lost the tunnel's hostname, so the relay must not trust its stored record. */
  readonly dnsMissing: boolean;
  /** Nothing else asked, so the connector is up and a failed repair can wait for the next request. */
  readonly dnsOnly: boolean;
  /** Wakes a long cooldown if the edge rejects the tunnel while this request is waiting. */
  readonly nextRejection: Effect.Effect<void>;
}

export class CloudManagedEndpointRuntime extends Context.Service<
  CloudManagedEndpointRuntime,
  {
    readonly applyConfig: (
      config: RelayManagedEndpointRuntimeConfig | null,
    ) => Effect.Effect<CloudManagedEndpointRuntimeStatus>;
    /** `null` when no connector is running. */
    readonly inspectConnector: Effect.Effect<ConnectorFacts | null>;
    /** Emits when a connector registers a connection or its readiness changes. */
    readonly readinessChanged: Stream.Stream<void>;
    readonly recoveryRequests: Stream.Stream<CloudManagedEndpointRecoveryRequest>;
    readonly requestRecovery: (
      config: RelayManagedEndpointRuntimeConfig,
      reason?: { readonly dnsMissing: boolean },
    ) => Effect.Effect<void>;
    /**
     * Restarts the connector if it still runs as `pid` and `stillDead` holds once it has
     * the lock. Returns whether it sent the restart.
     */
    readonly restartConnector: (
      pid: number,
      stillDead: Effect.Effect<boolean>,
    ) => Effect.Effect<boolean>;
    readonly tunnelConnected: Stream.Stream<void>;
    /** Whether T3 Connect serves this machine, even while its connector is down; current first. */
    readonly tunnelWanted: Stream.Stream<boolean>;
    readonly withLinkStateLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/cloud/ManagedEndpointRuntime/CloudManagedEndpointRuntime") {}

const isRotatingFileSinkError = Schema.is(RotatingFileSinkError);
export const RELAY_CLIENT_LOG_FILE = "relay-client.ndjson";

export function isRetryableManagedEndpointRuntimeStatus(status: unknown): boolean {
  if (typeof status !== "object" || status === null || !("status" in status)) {
    return false;
  }
  if (status.status !== "failed" || !("failure" in status)) {
    return false;
  }
  return status.failure === "not-installed" || status.failure === "spawn-failed";
}

/** @public */
export const make = Effect.gen(function* () {
  const relayClientLedger = yield* RelayClientLedger.RelayClientLedger;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const connectAllowed = ManagedLimits.allowsConnect(yield* ManagedPolicy.ManagedPolicy);
  const recoveryRequests = yield* Queue.sliding<CloudManagedEndpointRecoveryRequest>(1);
  let nextRejection = yield* Deferred.make<void>();
  let pending: CloudManagedEndpointRecoveryRequest | undefined;
  const offerRecovery = (
    config: RelayManagedEndpointRuntimeConfig,
    { rejected = false, dnsMissing = false } = {},
  ) =>
    Effect.sync(() => {
      if (rejected) {
        Deferred.doneUnsafe(nextRejection, Effect.void);
        nextRejection = Deferred.makeUnsafe<void>();
      }
      // An exit or watchdog can replace the queued request before the consumer catches up.
      const replaced =
        pending &&
        CloudflaredRuntime.runtimeConfigKey(pending.config) ===
          CloudflaredRuntime.runtimeConfigKey(config)
          ? pending
          : undefined;
      pending = {
        config,
        tunnelRejected: rejected || replaced?.tunnelRejected === true,
        dnsMissing: dnsMissing || replaced?.dnsMissing === true,
        dnsOnly: dnsMissing && replaced?.dnsOnly !== false,
        nextRejection: Deferred.await(nextRejection),
      };
      Queue.offerUnsafe(recoveryRequests, pending);
    });
  const linkStateSemaphore = yield* Semaphore.make(1);
  // Except on Linux, the relay client shares the server's process group, so it exits on these signals before the finalizer runs.
  let shutdownSignalReceived = false;
  const onShutdownSignal = () => {
    shutdownSignalReceived = true;
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      process.on("SIGINT", onShutdownSignal);
      process.on("SIGTERM", onShutdownSignal);
    }),
    () =>
      Effect.sync(() => {
        process.off("SIGINT", onShutdownSignal);
        process.off("SIGTERM", onShutdownSignal);
      }),
  );
  const { logsDir } = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const relayClientLogPath = path.join(logsDir, RELAY_CLIENT_LOG_FILE);
  // Synchronous appends avoid a flush timer for this low-volume log.
  const fallbackLoggers = yield* Effect.service(Logger.CurrentLoggers);
  let writeFailureReported = false;
  const relayClientLog = yield* Effect.try({
    try: () =>
      new RotatingFileSink({
        filePath: relayClientLogPath,
        maxBytes: 1024 * 1024,
        maxFiles: 2,
        throwOnError: true,
      }),
    catch: (cause) =>
      isRotatingFileSinkError(cause)
        ? cause
        : new RotatingFileSinkError({
            operation: "initialize",
            filePath: relayClientLogPath,
            cause,
          }),
  }).pipe(
    Effect.map((sink) =>
      Logger.make((options) => {
        try {
          const entry = Logger.formatJson.log(options);
          const bytes = Buffer.byteLength(entry) + 1;
          sink.write(
            bytes <= 1024 * 1024
              ? `${entry}\n`
              : `${JSON.stringify({
                  timestamp: options.date.toISOString(),
                  level: options.logLevel.toUpperCase(),
                  message: ["Relay client log entry omitted: exceeds 1 MiB", { bytes }],
                })}\n`,
          );
        } catch {
          if (!writeFailureReported) {
            writeFailureReported = true;
            for (const logger of fallbackLoggers) {
              logger.log({
                ...options,
                logLevel: "Warn",
                message: ["Relay client log unavailable", { filePath: relayClientLogPath }],
              });
            }
          }
        }
      }),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Relay client log unavailable", {
        filePath: relayClientLogPath,
        cause: error,
      }).pipe(Effect.as(undefined)),
    ),
  );
  const runtime = yield* CloudflaredRuntime.make({
    track: relayClientLedger.track,
    fallbackStore: secrets,
    shuttingDown: () => shutdownSignalReceived,
    requestRecovery: (config, rejected = false) => offerRecovery(config, { rejected }),
    logger: relayClientLog,
  });
  return CloudManagedEndpointRuntime.of({
    ...runtime,
    applyConfig: Effect.fn("CloudManagedEndpointRuntime.applyConfig")(
      (config: RelayManagedEndpointRuntimeConfig | null) =>
        runtime.applyConfig(connectAllowed ? config : null),
    ),
    recoveryRequests: Stream.fromQueue(recoveryRequests).pipe(
      Stream.tap((request) =>
        Effect.sync(() => {
          if (pending === request) pending = undefined;
        }),
      ),
    ),
    requestRecovery: Effect.fn("CloudManagedEndpointRuntime.requestRecovery")(
      function (config, reason) {
        return offerRecovery(config, reason);
      },
    ),
    withLinkStateLock: linkStateSemaphore.withPermits(1),
  });
});

export const layer = Layer.effect(CloudManagedEndpointRuntime, make);
