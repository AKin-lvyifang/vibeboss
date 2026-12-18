import type { VibeBossMobileAccessState } from "@t3tools/contracts";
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
  const issuer = Option.getOrElse(
    yield* DesktopConfig.trimmedString("VIBEBOSS_TUNNEL_ISSUER").pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    ),
    () => "",
  );
  const valid =
    /^https:\/\/vibeboss-tunnels\.[a-z0-9-]+\.workers\.dev$/.test(issuer) ||
    (!options.packaged && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(issuer));
  const filePath = path.join(options.stateDir, "vibeboss-free-tunnel.json");
  let state: State = { enabled: false, enrolled: false, pendingRelease: false, generation: 0 };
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
  const clear = () => FiberHandle.clear(work);
  const release = Effect.gen(function* () {
    if (!valid || !local || !key) return;
    let backoff = 5;
    while (state.pendingRelease) {
      const result = yield* request(local, key, issuer, "release", state.generation);
      if (result.status === "released") {
        yield* save({
          ...state,
          pendingRelease: false,
          generation: result.generation,
          pendingClaimLease: undefined,
        });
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
  const stop = Effect.gen(function* () {
    yield* clear();
    domain = "";
    if (state.enabled)
      yield* save({
        enabled: false,
        enrolled: state.enrolled,
        pendingRelease: state.enrolled,
        generation: state.generation,
        pendingClaimLease: state.pendingClaimLease,
      });
    if (state.pendingRelease) yield* FiberHandle.run(work, release);
  });
  const checkLease = Queue.offer(checks, undefined).pipe(Effect.asVoid);
  const store = <A, E>(operation: Effect.Effect<A, E>) =>
    supervise(
      operation.pipe(
        Effect.tapError(() => options.set("storage-error")),
        Effect.mapError(() => ({ retryAfter: 0 })),
      ),
    );

  const renew = Effect.fnUntraced(function* (generation: number) {
    const once = Effect.gen(function* () {
      yield* Queue.clear(checks);
      const response = yield* request(local, key, issuer, "renew", generation);
      yield* Queue.clear(checks);
      if (response.status === "renewed") return "renewed" as const;
      if (response.status === "failed") {
        if (response.error === "invite-required") return "revoked" as const;
        if (response.error === "stale-generation") return "recover" as const;
      }
      return yield* Effect.fail({ retryAfter: response.status === "failed" ? response.delay : 0 });
    });
    let earliest = 0;
    while (true) {
      yield* Queue.take(checks).pipe(Effect.timeoutOption("1 hour"));
      const wait = earliest - (yield* Clock.currentTimeMillis);
      if (wait > 0) yield* Effect.sleep(wait);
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
  const connect = Effect.fnUntraced(function* (initialInvite: string | undefined) {
    let invite = initialInvite;
    yield* store(save(state));
    const claim = Effect.gen(function* () {
      yield* store(requireEncryption);
      const registered = yield* request(local, key, issuer, "register", state.generation, invite);
      if (registered.status === "registered") {
        invite = undefined;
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
          ? yield* request(local, key, issuer, "claim", registered.generation)
          : registered;
      if (result.status === "ready") return result;
      if (
        result.status === "failed" &&
        (result.error === "invite-required" || result.error === "invalid")
      ) {
        return result.error;
      }
      const full = result.status === "failed" && result.error === "full";
      yield* options.set(full ? "full" : "retrying");
      return yield* Effect.fail({
        full,
        retryAfter: result.status === "failed" ? result.delay : 0,
      });
    });
    const disable = Effect.fnUntraced(function* (reason: "invite-required" | "invalid") {
      domain = "";
      state = {
        enabled: false,
        enrolled: reason === "invalid" && state.enrolled,
        pendingRelease: false,
        generation: state.generation,
      };
      yield* store(save(state));
      yield* options.set(reason);
    });
    while (true) {
      const result = yield* supervise(claim);
      if (typeof result === "string") return yield* disable(result);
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
      if (exit === "revoked") return yield* disable("invite-required");
      domain = "";
      yield* options.set("starting");
    }
  });
  const start = Effect.fnUntraced(function* (invite?: string) {
    yield* clear();
    if (!valid || !local || !key) return yield* options.set("unconfigured");
    if (!state.enrolled && !invite) {
      if (state.enabled) yield* save({ ...state, enabled: false });
      return yield* options.set("invite-required");
    }
    if (state.pendingRelease) {
      yield* options.set("pending-release");
      yield* FiberHandle.run(work, release);
      return;
    }
    state = { ...state, enabled: true };
    yield* options.set("starting");
    yield* FiberHandle.run(work, connect(invite));
  });
  const load = Effect.fnUntraced(function* (origin: string, secret?: string) {
    yield* clear();
    local = origin;
    key = secret ?? "";
    domain = "";
    if (!origin) return;
    if (yield* fs.exists(filePath)) state = yield* decode(yield* fs.readFileString(filePath));
    if (state.pendingRelease) yield* FiberHandle.run(work, release);
  });
  return {
    load,
    resume: () => {
      if (state.enabled) Queue.offerUnsafe(checks, undefined);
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
