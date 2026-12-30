import type { VibeBossMobileAccessState } from "@t3tools/contracts/vibebossMobileAccess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FiberHandle from "effect/FiberHandle";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { makeClient } from "./FreeTunnelClient.ts";

const Saved = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.Boolean,
    enrolled: Schema.Boolean,
    pendingRelease: Schema.Boolean,
    generation: Schema.Int,
    pendingClaimLease: Schema.optional(Schema.NonEmptyString),
    encryptedDomain: Schema.optionalKey(Schema.String),
    encryptedToken: Schema.optionalKey(Schema.String),
  }),
);
const encode = Schema.encodeEffect(Saved);
const decode = Schema.decodeUnknownEffect(Saved);
type State = typeof Saved.Type;
type Phase = VibeBossMobileAccessState["phase"];

interface Retry {
  readonly retryAfter: number;
  readonly reset?: boolean;
  readonly full?: boolean;
}

// Retry the failed operation, not the steps that already committed a lease or saved a credential.
export const supervise = Effect.fnUntraced(function* <A, R>(
  operation: Effect.Effect<A, Retry, R>,
  beforeRetry: Effect.Effect<void> = Effect.void,
) {
  let backoff = 0;
  while (true) {
    const result = yield* Effect.result(operation);
    if (Result.isSuccess(result)) return result.success;
    const { reset, retryAfter, full } = result.failure;
    if (reset) backoff = 0;
    backoff = Math.min(300, Math.max(60, backoff * 2));
    const jitter = full ? 0 : yield* Random.nextIntBetween(0, backoff * 100);
    yield* Effect.sleep(Math.max(backoff * 1000 + jitter, retryAfter * 1000));
    yield* beforeRetry;
  }
});

export const canEncrypt = Effect.fn("FreeTunnelLease.canEncrypt")(function* (
  safe: ElectronSafeStorage.ElectronSafeStorage["Service"],
) {
  return (
    (yield* safe.isEncryptionAvailable) &&
    Option.getOrNull(yield* safe.selectedStorageBackend) !== "basic_text"
  );
});

export const makeLease = Effect.fnUntraced(function* (options: {
  stateDir: string;
  packaged: boolean;
  recheck?: (reason: "expired" | "binding" | "identity" | "released") => void;
  set: (phase: Phase) => Effect.Effect<void>;
  run: (
    config: { localUrl: string; domain: string; encryptedToken: string; enabled: boolean },
    checkLease: Effect.Effect<void>,
  ) => Effect.Effect<never>;
}) {
  const safe = yield* ElectronSafeStorage.ElectronSafeStorage;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const request = yield* makeClient();
  const work = yield* FiberHandle.make<void>();
  const checks = yield* Queue.sliding<void>(1);
  const production = "https://tunnels.vibeboss.io";
  const issuer = options.packaged
    ? production
    : Option.getOrElse(
        yield* DesktopConfig.trimmedString("VIBEBOSS_TUNNEL_ISSUER").pipe(
          Effect.orElseSucceed(() => Option.none<string>()),
        ),
        () => production,
      );
  const valid =
    issuer === production || (!options.packaged && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(issuer));
  const filePath = path.join(options.stateDir, "vibeboss-free-tunnel.json");
  let state: State = { enabled: false, enrolled: false, pendingRelease: false, generation: 0 };
  let access: { lease: string; until: number } | undefined;
  const deadlines = yield* Queue.sliding<void>(1);
  let domain = "";
  let local = "";
  let key = "";
  const save = Effect.fnUntraced(function* (next: State) {
    yield* writeFileStringAtomically({ filePath, contents: yield* encode(next) }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    state = next;
  }, Effect.uninterruptible);
  const clear = Effect.gen(function* () {
    yield* FiberHandle.clear(work);
    domain = "";
    access = undefined;
  });
  const release = Effect.gen(function* () {
    if (!valid || !local || !key) return;
    let backoff = 5;
    while (state.pendingRelease) {
      const result = yield* request(local, key, issuer, "release", state.generation);
      if (result.status === "released") {
        yield* save({
          ...state,
          pendingRelease: false,
          enrolled: false,
          generation: result.generation,
          pendingClaimLease: undefined,
        });
        if (state.enabled) options.recheck?.("released");
        return;
      }
      // A lost claim response can hide one committed port change. Never follow a replacement lease.
      if (
        result.status === "failed" &&
        result.error === "stale-generation" &&
        state.pendingClaimLease
      ) {
        const current = yield* request(local, key, issuer, "register", state.generation);
        if (
          current.status === "registered" &&
          current.leaseId === state.pendingClaimLease &&
          current.generation === state.generation + 1
        ) {
          yield* save({ ...state, generation: current.generation, pendingClaimLease: undefined });
          continue;
        }
      }
      yield* Effect.sleep(Math.max(backoff, result.status === "failed" ? result.delay : 0) * 1000);
      backoff = Math.min(3600, backoff * 2);
    }
  }).pipe(Effect.ignore);
  const retire = Effect.fnUntraced(function* (enabled: boolean) {
    access = undefined;
    domain = "";
    yield* save({
      enabled,
      enrolled: state.enrolled,
      pendingRelease: state.pendingRelease || state.enrolled,
      generation: state.generation,
      pendingClaimLease: state.pendingClaimLease,
    });
  });
  const stop = Effect.gen(function* () {
    yield* clear;
    yield* retire(false);
    if (state.pendingRelease) yield* FiberHandle.run(work, release);
  });
  const pause = Effect.fnUntraced(function* (phase: Phase) {
    if (!state.enabled) return;
    if (access || (state.enrolled && !state.pendingRelease && phase !== "storage-error")) {
      yield* clear;
      yield* retire(true);
      if (state.pendingRelease) yield* FiberHandle.run(work, release);
    }
    yield* options.set(phase);
  });
  const checkLease = Queue.offer(checks, undefined).pipe(Effect.asVoid);
  const store = <A, E>(operation: Effect.Effect<A, E>) =>
    supervise(
      operation.pipe(
        Effect.tapError(() => options.set("storage-error")),
        Effect.mapError(() => ({ retryAfter: 0 })),
      ),
    );

  const rejection = (error: string) => {
    switch (error) {
      case "access-expired":
        return "expired";
      case "binding-superseded":
        return "binding";
      // The account accepted this computer, but the line belongs to another identity or account.
      case "device-mismatch":
        return "identity";
      case "invalid":
      case "invalid-proof":
      case "invalid-entitlement":
      case "replayed":
        return "invalid";
      default:
        return;
    }
  };
  const send = Effect.fnUntraced(function* (
    action: "renew" | "register" | "claim",
    generation: number,
  ) {
    if (!access || access.until <= (yield* Clock.currentTimeMillis))
      return { status: "failed" as const, error: "access-expired", delay: 0 };
    return yield* request(local, key, issuer, action, generation, access.lease);
  });
  const renew = Effect.fnUntraced(function* (generation: number) {
    const once = Effect.gen(function* () {
      yield* Queue.clear(checks);
      const previous = access;
      const response = yield* send("renew", generation);
      if (previous === access) yield* Queue.clear(checks);
      else if (response.status === "failed" && response.error === "access-expired")
        return "renewed" as const;
      if (response.status === "renewed") return "renewed" as const;
      if (response.status === "failed") {
        const reason = rejection(response.error);
        if (reason) return reason;
        if (response.error === "stale-generation") return "recover" as const;
      }
      return yield* Effect.fail({ retryAfter: response.status === "failed" ? response.delay : 0 });
    });
    let earliest = 0;
    let lastAccess = access;
    while (true) {
      yield* Queue.take(checks).pipe(Effect.timeoutOption("1 hour"));
      const wait = earliest - (yield* Clock.currentTimeMillis);
      if (wait > 0 && access === lastAccess) yield* Effect.sleep(wait);
      lastAccess = access;
      const result = yield* supervise(once);
      if (result !== "renewed") return result;
      earliest = (yield* Clock.currentTimeMillis) + 60_000;
    }
  });

  const requireEncryption = Effect.gen(function* () {
    if (!(yield* canEncrypt(safe))) return yield* Effect.fail("unavailable" as const);
  });
  const encrypt = (value: string) =>
    store(
      requireEncryption.pipe(
        Effect.andThen(() => safe.encryptString(value)),
        Effect.map(Base64.encode),
      ),
    );
  const connect = Effect.gen(function* () {
    yield* store(save(state));
    const claim = Effect.gen(function* () {
      yield* store(requireEncryption);
      const registered = yield* send("register", state.generation);
      if (registered.status === "registered") {
        yield* store(
          save({
            ...state,
            enrolled: true,
            generation: registered.generation,
            pendingClaimLease: registered.leaseId,
          }),
        );
      }
      const result =
        registered.status === "registered"
          ? yield* send("claim", registered.generation)
          : registered;
      if (result.status === "ready") return result;
      if (result.status === "failed") {
        const reason = rejection(result.error);
        if (reason) return reason;
      }
      const full = result.status === "failed" && result.error === "full";
      yield* options.set(full ? "full" : "retrying");
      return yield* Effect.fail({
        full,
        retryAfter: result.status === "failed" ? result.delay : 0,
      });
    });
    while (true) {
      const result = yield* supervise(claim);
      if (typeof result === "string") return result;
      yield* Queue.clear(checks);
      const prepare = Effect.gen(function* () {
        const encryptedToken = yield* encrypt(result.connectorToken);
        const encryptedDomain = yield* encrypt(result.hostname);
        yield* store(
          save({
            ...state,
            generation: result.generation,
            pendingClaimLease: undefined,
            encryptedDomain,
            encryptedToken,
          }),
        );
        domain = result.hostname;
        return yield* options.run(
          { localUrl: local, domain, encryptedToken, enabled: true },
          checkLease,
        );
      });
      // Revocation or a superseded lease must interrupt even a pending keychain or disk retry.
      const exit = yield* Effect.raceFirst(prepare, renew(result.generation));
      if (exit !== "recover") return exit;
      domain = "";
      yield* options.set("starting");
    }
  });
  // A deadline must interrupt even a blocked HTTP call, a keychain retry or a sleeping connector.
  const deadline = Effect.gen(function* () {
    while (access) {
      const left = access.until - (yield* Clock.currentTimeMillis);
      if (left <= 0) break;
      yield* Queue.take(deadlines).pipe(Effect.timeoutOption(left));
    }
    return "expired" as const;
  });
  const superviseAccess = Effect.gen(function* () {
    const reason = yield* Effect.raceFirst(connect, deadline);
    yield* retire(reason === "expired");
    yield* options.set(
      reason === "binding"
        ? "device-mismatch"
        : reason === "expired"
          ? "retrying"
          : "verification-failed",
    );
    if (reason !== "invalid") options.recheck?.(reason);
    if (state.pendingRelease) yield* release;
  }).pipe(Effect.catch(() => options.set("storage-error")));
  const enable = Effect.gen(function* () {
    if (!valid || !local || !key) return yield* options.set("unconfigured");
    yield* save({ ...state, enabled: true });
    yield* options.set(state.pendingRelease ? "pending-release" : "starting");
  });
  const start = Effect.fnUntraced(function* (grant: { lease: string; until: number }) {
    if (!state.enabled || state.pendingRelease || !valid || !key || !local) return;
    if (access) {
      access = grant;
      yield* Queue.offer(deadlines, undefined);
      yield* checkLease;
      return;
    }
    access = grant;
    yield* options.set("starting");
    yield* FiberHandle.run(work, superviseAccess);
  });
  const load = Effect.fnUntraced(function* (origin: string, secret?: string) {
    yield* clear;
    local = origin;
    key = secret ?? "";
    domain = "";
    if (!origin) return;
    if (yield* fs.exists(filePath)) state = yield* decode(yield* fs.readFileString(filePath));
    if (state.pendingRelease) yield* FiberHandle.run(work, release);
  });
  return {
    load,
    pause,
    enable,
    until: () => access?.until,
    wake: () => {
      if (state.enabled) Queue.offerUnsafe(deadlines, undefined);
    },
    resume: () => {
      if (state.enabled) {
        Queue.offerUnsafe(deadlines, undefined);
        Queue.offerUnsafe(checks, undefined);
      }
    },
    stop,
    start,
    available: () => valid && !!local && !!key,
    snapshot: () => ({
      enabled: state.enabled,
      enrolled: state.enrolled,
      pendingRelease: state.pendingRelease,
      domain,
    }),
  };
});
