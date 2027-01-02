import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { usageLimitRows } from "@t3tools/shared/usageLimitLedger";
import {
  collectLimitAccounts,
  collectLimitPools,
  type LimitPool,
  type LimitPresentations,
  providersWithLimits,
  resetMillis,
} from "@t3tools/shared/usageLimits";

/** What is left of one allowance. */
export interface QuotaReading {
  readonly percent: number;
  /** Nearly used up, or going faster than time does. The usage page says the same. */
  readonly warn: boolean;
  readonly resetsAt: number | null;
  readonly minutes: number | null;
}
export interface QuotaRing {
  readonly driver: ServerProvider["driver"];
  readonly accentColor: string | undefined;
  readonly session: QuotaReading | null;
  readonly long: (QuotaReading & { readonly kind: "weekly" | "monthly" }) | null;
}

const isGeneral = ({ id, modelIds, providerIds }: ServerProviderUsageWindow) =>
  !id.startsWith("seven_day_") && modelIds === undefined && providerIds === undefined;

function ringOf(pool: LimitPool, now: number): QuotaRing {
  const { rows, windows } = usageLimitRows(pool, now);
  const read = (kind: ServerProviderUsageWindow["kind"]): QuotaReading | null => {
    const index = windows.findIndex(
      (window) => window.kind === kind && isGeneral(window.members[0]!.reported),
    );
    const window = windows[index];
    if (window === undefined) return null;
    const minutes = window.members[0]!.reported.windowDurationMins ?? null;
    if (pool.accounts.length === 1) {
      const cell = rows[0]?.cells[index];
      if (!cell || cell.stale) return null;
      return {
        percent: Math.round(cell.remaining),
        warn: cell.low || cell.overPace,
        resetsAt: resetMillis(cell.window),
        minutes,
      };
    }
    // Several accounts share a ring, as their total does on the usage page.
    if (window.currentMembers.length === 0) return null;
    const percent = Math.round(window.remainingPercent);
    return {
      percent,
      warn: percent > 0 && (percent <= 10 || window.pace === "ahead"),
      resetsAt: window.resets[0]?.at ?? null,
      minutes,
    };
  };
  const weekly = read("weekly");
  const monthly = weekly === null ? read("monthly") : null;
  return {
    driver: pool.driver,
    accentColor: pool.accounts.find(({ accentColor }) => accentColor)?.accentColor,
    session: read("session"),
    long:
      weekly !== null
        ? { ...weekly, kind: "weekly" }
        : monthly !== null
          ? { ...monthly, kind: "monthly" }
          : null,
  };
}

/** A ring per agent whose allowance can be read, then the signed in ones that could not be. */
export function quotaRings(
  presentations: LimitPresentations,
  now: number,
): ReadonlyArray<QuotaRing> {
  const rings = collectLimitPools(collectLimitAccounts(presentations), now).map((pool) =>
    ringOf(pool, now),
  );
  const drawn = new Set(rings.map(({ driver }) => driver));
  for (const { serverConfig } of presentations.values()) {
    for (const { driver, auth, usageLimits } of providersWithLimits(
      serverConfig?.providers ?? [],
    )) {
      if (drawn.has(driver) || auth.status !== "authenticated" || usageLimits?.externalUsage) {
        continue;
      }
      drawn.add(driver);
      rings.push({ driver, accentColor: undefined, session: null, long: null });
    }
  }
  return rings;
}
