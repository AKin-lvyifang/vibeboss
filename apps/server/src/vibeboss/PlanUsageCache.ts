import type { VibeBossPlanUsageSnapshot } from "@t3tools/contracts/vibebossPlanUsage";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

type Result = Omit<VibeBossPlanUsageSnapshot, "checkedAt">;

export const makeCachedPlan = Effect.fn("VibeBossPlanUsage.makeCachedPlan")(function* <
  A extends Result,
>(probe: Effect.Effect<A>) {
  const scope = yield* Effect.scope;
  let cache: { snapshot: A & { checkedAt: string }; expiresAt: number } | undefined;
  // A zero TTL shares only the running probe, including across fresh requests.
  const refresh = yield* Effect.gen(function* () {
    const data = yield* probe;
    const now = yield* Clock.currentTimeMillis;
    const snapshot = { ...data, checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now)) };
    cache =
      data.status === "ok" || data.status === "no_data"
        ? { snapshot, expiresAt: now + 5 * 60_000 }
        : undefined;
    return snapshot;
  }).pipe(Effect.cachedWithTTL(0));
  return (fresh = false) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (!fresh && cache && cache.expiresAt > now) return cache.snapshot;
      const query = yield* Effect.forkIn(refresh, scope, { startImmediately: true });
      return yield* Fiber.join(query);
    });
});
