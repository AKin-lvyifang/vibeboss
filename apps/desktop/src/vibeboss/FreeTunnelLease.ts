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
export const makeLease = Effect.fnUntraced(function* (options: {
  stateDir: string;
  packaged: boolean;
  set: (phase: Phase) => Effect.Effect<void>;
  run: (
    config: { localUrl: string; domain: string; encryptedToken: string; enabled: boolean },
    checkLease: Effect.Effect<void>,
  ) => Effect.Effect<void | { readonly retryAfter: number }>;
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
  const nextRetry = Effect.fnUntraced(function* (previous: number, retryAfter: number) {
    const backoff = Math.min(300, Math.max(60, previous * 2));
    const jitter = yield* Random.nextIntBetween(0, backoff * 100);
    return { backoff, wait: Math.max(backoff * 1000 + jitter, retryAfter * 1000) };
  });
  const renew = Effect.gen(function* () {
    let earliest = 0;
    let backoff = 0;
    while (true) {
      // A signal may wake a healthy lease early, but it must never bypass a failed request's deadline.
      if (!backoff) yield* Queue.take(checks).pipe(Effect.timeoutOption("1 hour"));
      const wait = earliest - (yield* Clock.currentTimeMillis);
      if (wait > 0) yield* Effect.sleep(wait);
      yield* Queue.clear(checks);
      const response = yield* request(local, key, issuer, "renew", state.generation);
      yield* Queue.clear(checks);
      const now = yield* Clock.currentTimeMillis;
      if (response.status === "renewed") {
        backoff = 0;
        earliest = now + 60_000;
      } else if (response.status === "failed" && response.error === "stale-generation") {
        return "recover" as const;
      } else {
        const retry = yield* nextRetry(backoff, response.status === "failed" ? response.delay : 0);
        backoff = retry.backoff;
        earliest = now + retry.wait;
      }
    }
  });
  // Keep the lease renewal live across failed starts. A stale lease must still cancel the wait.
  const runConnector = Effect.fnUntraced(function* (encryptedToken: string) {
    let backoff = 0;
    while (true) {
      const exit = yield* options.run(
        { localUrl: local, domain, encryptedToken, enabled: true },
        checkLease,
      );
      if (!exit) return;
      const retry = yield* nextRetry(backoff, exit.retryAfter);
      backoff = retry.backoff;
      yield* Effect.sleep(retry.wait);
      yield* checkLease;
    }
  });
  const connect = Effect.fnUntraced(
    function* (initialInvite: string | undefined) {
      let invite = initialInvite;
      let backoff = 5;
      while (true) {
        const registered = yield* request(local, key, issuer, "register", state.generation, invite);
        if (registered.status === "registered") {
          invite = undefined;
          yield* save({
            ...state,
            enrolled: true,
            generation: registered.generation,
            pendingClaimLease: registered.leaseId,
          });
        }
        const result =
          registered.status === "registered"
            ? yield* request(local, key, issuer, "claim", registered.generation)
            : registered;
        if (result.status === "ready") {
          domain = result.hostname;
          const encryptedToken = Base64.encode(yield* safe.encryptString(result.connectorToken));
          const encrypted = Base64.encode(yield* safe.encryptString(domain));
          yield* save({
            ...state,
            generation: result.generation,
            pendingClaimLease: undefined,
            encryptedDomain: encrypted,
            encryptedToken,
          });
          yield* Queue.clear(checks);
          const exit = yield* Effect.raceFirst(runConnector(encryptedToken), renew);
          if (exit !== "recover") return;
          domain = "";
          yield* options.set("starting");
          continue;
        }
        if (
          result.status === "failed" &&
          (result.error === "invite-required" || result.error === "invalid")
        ) {
          yield* save({
            ...state,
            enabled: false,
            enrolled: result.error === "invite-required" ? false : state.enrolled,
          });
          return yield* options.set(result.error);
        }
        const full = result.status === "failed" && result.error === "full";
        yield* options.set(full ? "full" : "retrying");
        const retry = Math.max(
          backoff,
          full ? 60 : 0,
          result.status === "failed" ? result.delay : 0,
        );
        yield* Effect.sleep(retry * 1000);
        backoff = Math.min(300, backoff * 2);
      }
    },
    Effect.catch(() => options.set("storage-error")),
  );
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
    yield* save({ ...state, enabled: true });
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
