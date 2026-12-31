import type { DesktopCommunityCommand, CommunityReply } from "@t3tools/contracts/vibebossCommunity";
import type { VibeBossAccountView } from "@t3tools/contracts/vibebossMobileAccess";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FiberHandle from "effect/FiberHandle";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DailyActivity from "./DailyActivity.ts";
import { canEncrypt, type makeLease } from "./FreeTunnelLease.ts";
import { makeClient, type AccountStatus } from "./VibeBossAccountClient.ts";

const hour = 3600000;
type Lease = Effect.Success<ReturnType<typeof makeLease>>;
const different = (info: AccountStatus) => !!info.binding.deviceId && !info.binding.isCurrentDevice;

export const makeAccount = Effect.fnUntraced(function* (
  stateDir: string,
  platform: string,
  free: Lease,
  changes: Queue.Queue<void>,
  allowed: Effect.Effect<boolean>,
  onSignOut: Effect.Effect<void>,
  accountChanged: Effect.Effect<void>,
) {
  const activity = yield* DailyActivity.DailyActivity;
  const safe = yield* ElectronSafeStorage.ElectronSafeStorage;
  const random = yield* SecureRandom.SecureRandom;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, "vibeboss-account.enc");
  const client = yield* makeClient(platform);
  const work = yield* FiberHandle.make<void>();
  const signOut = yield* FiberHandle.make<void>();
  const clock = yield* Clock.Clock;
  let session: string | undefined;
  let current: AccountStatus | undefined;
  let profile: AccountStatus["profile"];
  let pending: Effect.Success<typeof client.login> | undefined;
  let problem: VibeBossAccountView["problem"];
  let checking = false;
  let offset = 0;
  let bind = false;
  let trial: { requestId: string; version: number } | undefined;
  let issue: { requestId: string; version: number; bind: boolean } | undefined;
  let renewedAt = 0;
  let lastEnd: number | null | undefined;
  let lastVersion = 0;
  let retryAt = 0;
  const now = () => clock.currentTimeMillisUnsafe();
  const view = (): VibeBossAccountView => {
    const extra = {
      refreshing: checking,
      ...(problem ? { problem } : {}),
      ...(profile ? { profile } : {}),
    };
    if (pending)
      return {
        ...extra,
        state: "pending",
        code: pending.userCode,
        authorizationUrl: pending.authorizationUrl,
      };
    if (!session) return { ...extra, state: "signed-out" };
    if (!current) return { ...extra, state: "unknown" };
    const { endsAt, nextStartsAt, kind, trial, binding } = current;
    const remaining = endsAt === null ? Infinity : endsAt - (now() + offset);
    const state =
      current.state !== "active"
        ? current.state
        : remaining <= 0 || !kind
          ? "unknown"
          : kind === "trial"
            ? "trial"
            : remaining <= 72 * hour
              ? "expiring"
              : "active";
    return {
      ...extra,
      state,
      email: current.email,
      tickets: trial.accountRemaining,
      canStart: trial.canStart && !different(current),
      ...(different(current) ? { otherComputer: binding.name ?? "" } : {}),
      ...(endsAt !== null ? { endsAt } : {}),
      ...(nextStartsAt !== null ? { nextStartsAt } : {}),
      ...(state === "trial" && Number.isFinite(remaining)
        ? { remainingMinutes: Math.ceil(remaining / 60000) }
        : {}),
    };
  };
  const reset = () => {
    session = undefined;
    activity.sessionChanged(undefined);
    current = undefined;
    profile = undefined;
    pending = undefined;
    problem = undefined;
    trial = undefined;
    issue = undefined;
    checking = false;
    bind = false;
    retryAt = 0;
    renewedAt = 0;
  };
  const forget = Effect.fnUntraced(function* (reason?: "session-expired") {
    const old = session;
    reset();
    problem = reason;
    yield* accountChanged;
    const stopped = yield* Effect.result(free.snapshot().enabled ? free.stop : Effect.void);
    yield* onSignOut;
    yield* fs.remove(filePath, { force: true });
    if (old) yield* FiberHandle.run(signOut, client.logout(old));
    if (Result.isFailure(stopped)) return yield* stopped.failure;
  });
  const update = (info: AccountStatus, previous: AccountStatus["profile"]) => {
    offset = info.serverTimeAt - now();
    current = info;
    // A status request started before a save must not replace the newly displayed profile.
    if (profile === previous) profile = info.profile;
    problem = undefined;
  };
  const query = Effect.gen(function* () {
    if (!session) return hour;
    const trialRequest = trial;
    trial = undefined;
    const previous = profile;
    const info = yield* client.status(session);
    update(info, previous);
    if (trialRequest && info.trial.canStart && info.binding.version === trialRequest.version) {
      const request = trialRequest;
      const beforeTrial = profile;
      const started = yield* Effect.result(
        client.trial(session, request.version, request.requestId),
      );
      if (Result.isFailure(started)) {
        problem = "trial";
        retryAt = now() + started.failure.delay * 1000;
        return Math.max(5000, started.failure.delay * 1000);
      }
      update(started.success, beforeTrial);
    }
    const status = current ?? info;
    const remaining = status.endsAt === null ? Infinity : status.endsAt - status.serverTimeAt;
    const next =
      status.nextStartsAt === null
        ? hour
        : Math.max(1000, status.nextStartsAt - status.serverTimeAt);
    if (!free.snapshot().enabled) return Math.min(hour, next, remaining > 0 ? remaining : hour);
    if (!(yield* allowed)) {
      yield* free.pause("blocked");
      return hour;
    }
    if (different(status)) {
      bind = false;
      yield* free.pause("device-mismatch");
      return hour;
    }
    if (
      status.state !== "active" ||
      !status.kind ||
      remaining <= 0 ||
      (!status.binding.version && !bind)
    ) {
      bind = false;
      yield* free.pause("subscription-required");
      return Math.min(next, hour);
    }
    if (free.snapshot().pendingRelease) return 60000;
    const until = free.until();
    if (
      until &&
      until > now() &&
      lastVersion === status.binding.version &&
      lastEnd === status.endsAt &&
      now() < renewedAt
    ) {
      free.resume();
      return Math.min(renewedAt - now(), until - now());
    }
    if (!issue || issue.version !== status.binding.version || issue.bind !== bind)
      issue = { requestId: yield* random.uuidV4(), version: status.binding.version, bind };
    const requestedAt = now();
    const result = yield* client.issue(session, issue.version, issue.bind, issue.requestId);
    issue = undefined;
    bind = false;
    const ttl =
      Math.min(
        6 * hour,
        (status.endsAt ?? Infinity) - result.serverTimeAt,
        result.expiresAt - result.serverTimeAt,
      ) -
      (now() - requestedAt);
    if (ttl <= 0) {
      yield* free.pause("retrying");
      return 60000;
    }
    lastVersion = result.bindingVersion;
    lastEnd = status.endsAt;
    const coversEnd =
      status.endsAt !== null && result.expiresAt >= Math.floor(status.endsAt / 1000) * 1000;
    const delay = coversEnd ? ttl : Math.min(3 * hour, ttl);
    renewedAt = now() + delay;
    yield* free.start({ lease: result.lease, until: now() + ttl });
    return delay;
  });
  const check = Effect.gen(function* () {
    const result = yield* Effect.result(query);
    if (Result.isSuccess(result)) return result.success;
    const error = result.failure;
    if (error._tag !== "AccountError") {
      problem = "storage";
      return 60000;
    }
    if (error.code === "AUTH_REQUIRED" || error.code === "ACCOUNT_DISABLED") {
      yield* forget("session-expired");
      return hour;
    }
    if (
      error.code === "DEVICE_MISMATCH" ||
      error.code === "BINDING_CHANGED" ||
      error.code === "SUBSCRIPTION_REQUIRED" ||
      error.code === "SUBSCRIPTION_EXPIRED"
    ) {
      issue = undefined;
      bind = false;
      yield* free.pause(
        error.code.startsWith("SUBSCRIPTION") ? "subscription-required" : "device-mismatch",
      );
      return 5000;
    }
    if (error.code === "REQUEST_CONFLICT") issue = undefined;
    if (error.code === "PROOF_INVALID") {
      issue = undefined;
      yield* free.pause("verification-failed");
      return hour;
    }
    problem = "offline";
    if (!free.until()) yield* free.pause("retrying");
    else free.resume();
    retryAt = now() + error.delay * 1000;
    return Math.max(60000, error.delay * 1000);
  });
  const monitor = Effect.gen(function* () {
    while (session) {
      yield* Queue.clear(changes);
      const wait = retryAt - now();
      if (wait > 0) yield* Effect.sleep(wait);
      checking = true;
      const before = profile;
      const delay = yield* check;
      checking = false;
      if (!session) break;
      if (
        profile?.nickname !== before?.nickname ||
        profile?.avatarUrl !== before?.avatarUrl ||
        profile?.color !== before?.color
      )
        yield* accountChanged;
      yield* Queue.take(changes).pipe(Effect.timeoutOption(Math.max(1000, delay)));
    }
  });
  const failed = Effect.sync(() => {
    checking = false;
    pending = undefined;
    problem = "storage";
  });
  const run = Effect.gen(function* () {
    if (!session) return;
    checking = true;
    yield* FiberHandle.run(work, monitor.pipe(Effect.catch(() => failed)));
  });
  const halt = Effect.gen(function* () {
    yield* FiberHandle.clear(work);
    checking = false;
    bind = false;
    issue = undefined;
    trial = undefined;
    pending = undefined;
  });
  const load = Effect.fnUntraced(function* (url: string, key?: string) {
    const hadProfile = !!profile;
    reset();
    if (hadProfile) yield* accountChanged;
    client.attach(url, key);
    if (!url) return;
    if (!(yield* fs.exists(filePath))) {
      if (free.snapshot().enabled) yield* free.stop;
      return;
    }
    checking = true;
    const restore = Effect.gen(function* () {
      if (!(yield* canEncrypt(safe))) return yield* Effect.fail("locked");
      const encrypted = yield* Effect.fromResult(Base64.decode(yield* fs.readFileString(filePath)));
      session = yield* safe.decryptString(encrypted);
      activity.sessionChanged(session);
    });
    yield* FiberHandle.run(
      work,
      Effect.gen(function* () {
        while (!session) {
          if (yield* Effect.isSuccess(restore)) break;
          yield* failed;
          if (free.snapshot().enabled) yield* free.pause("storage-error");
          yield* Effect.sleep("1 minute");
        }
        yield* monitor;
      }).pipe(Effect.catch(() => failed)),
    );
  });
  const poll = Effect.fnUntraced(function* (login: Effect.Success<typeof client.login>) {
    let delay = login.intervalSeconds;
    while (now() < login.expiresAt) {
      yield* Effect.sleep(Math.min(login.expiresAt - now(), Math.max(5, delay) * 1000));
      if (now() >= login.expiresAt) break;
      const reply = yield* Effect.result(client.exchange(login.requestId, login.codeVerifier));
      if (Result.isFailure(reply)) {
        if (reply.failure.code !== "RATE_LIMITED" && reply.failure.code !== "UNAVAILABLE") break;
        delay = reply.failure.delay;
        continue;
      }
      if ("intervalSeconds" in reply.success) {
        delay = reply.success.intervalSeconds;
        continue;
      }
      const value = reply.success.session;
      if (!(yield* canEncrypt(safe))) return yield* failed;
      const contents = Base64.encode(yield* safe.encryptString(value));
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          yield* writeFileStringAtomically({ filePath, contents }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          );
          session = value;
          activity.sessionChanged(session);
          pending = undefined;
        }),
      );
      return yield* monitor;
    }
    pending = undefined;
    problem = "authorization";
  });
  const login = Effect.gen(function* () {
    if (session || pending) return;
    if (!(yield* canEncrypt(safe))) return yield* failed;
    const result = yield* Effect.result(client.login);
    if (Result.isFailure(result)) {
      problem = "authorization";
      return;
    }
    problem = undefined;
    pending = result.success;
    yield* FiberHandle.run(work, poll(pending).pipe(Effect.catch(() => failed)));
  });
  const refresh = Effect.sync(() => {
    if (!session) return;
    checking = true;
    Queue.offerUnsafe(changes, undefined);
  });
  const startTrial = Effect.gen(function* () {
    if (!current?.trial.canStart || trial || checking || different(current)) return;
    trial = { requestId: yield* random.uuidV4(), version: current.binding.version };
    yield* refresh;
  });
  const activate = Effect.gen(function* () {
    yield* free.enable;
    bind = true;
    yield* refresh;
  });
  return {
    community: Effect.fn("Account.submitCommunity")(function* (
      command: DesktopCommunityCommand,
    ): Effect.fn.Return<CommunityReply> {
      const currentSession = session;
      if (!currentSession) return { type: "error", reason: "login" };
      const reply = yield* client.community(currentSession, command);
      if (session === currentSession && reply.type === "profile") {
        profile = reply.profile;
        yield* accountChanged;
      }
      return session === currentSession ? reply : { type: "error", reason: "login" };
    }),
    load,
    halt,
    run,
    view,
    refresh,
    login,
    startTrial,
    activate,
    cancel: Effect.suspend(() => (pending ? halt : Effect.void)),
    logout: halt.pipe(Effect.andThen(forget())),
  };
});
