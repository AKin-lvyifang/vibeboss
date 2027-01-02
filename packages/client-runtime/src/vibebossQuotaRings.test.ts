import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { quotaRings } from "./vibebossQuotaRings.ts";

const now = Date.parse("2026-12-23T08:00:00.000Z");
const HOUR = 3_600_000;
const inHours = (hours: number) => DateTime.formatIso(DateTime.makeUnsafe(now + hours * HOUR));

const session = (usedPercent: number) => ({
  id: "five_hour",
  kind: "session" as const,
  label: "Session",
  usedPercent,
  windowDurationMins: 300,
  resetsAt: inHours(1),
});
const weekly = (usedPercent: number, hoursLeft = 24) => ({
  id: "seven_day",
  kind: "weekly" as const,
  label: "Weekly",
  usedPercent,
  windowDurationMins: 10_080,
  resetsAt: inHours(hoursLeft),
});
type Window = ReturnType<typeof session> | ReturnType<typeof weekly>;

const provider = (
  driver: string,
  windows: ReadonlyArray<Window> | null,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated", email: `${driver}@example.com` },
  checkedAt: inHours(0),
  models: [],
  slashCommands: [],
  skills: [],
  ...(windows === null ? {} : { usageLimits: { checkedAt: inHours(0), windows } }),
  ...overrides,
});
const rings = (...providers: ReadonlyArray<ServerProvider>) =>
  quotaRings(
    new Map([
      [
        EnvironmentId.make("home"),
        { entry: { target: { label: "Home" } }, serverConfig: { providers } },
      ],
    ]),
    now,
  );

it("reads the short allowance and the week of one account", () => {
  expect(rings(provider("claudeAgent", [session(28), weekly(54)]))).toMatchObject([
    {
      driver: "claudeAgent",
      session: { percent: 72, warn: false, minutes: 300, resetsAt: now + HOUR },
      long: { kind: "weekly", percent: 46, warn: false },
    },
  ]);
});

it("warns for each allowance on its own, when little is left or it goes too fast", () => {
  expect(rings(provider("claudeAgent", [session(92), weekly(54)]))).toMatchObject([
    { session: { percent: 8, warn: true }, long: { percent: 46, warn: false } },
  ]);
  // Most of the week is still to come, yet over a third is used.
  expect(rings(provider("codex", [weekly(39, 150)]))).toMatchObject([
    { session: null, long: { percent: 61, warn: true } },
  ]);
});

it("counts two accounts of one agent as one ring", () => {
  const second = {
    instanceId: ProviderInstanceId.make("codex_2"),
    auth: { status: "authenticated" as const, email: "second@example.com" },
  };
  expect(
    rings(provider("codex", [weekly(80)]), provider("codex", [weekly(60)], second)),
  ).toMatchObject([{ driver: "codex", long: { percent: 30 } }]);
});

it("keeps a signed in agent that could not be read, and leaves out one that is signed out", () => {
  const failed = { usageLimits: { checkedAt: inHours(0), windows: [] } };
  const drawn = rings(
    provider("claudeAgent", null, failed),
    provider("codex", null, {
      ...failed,
      auth: { status: "unauthenticated" },
    }),
  );
  expect(drawn).toEqual([
    { driver: "claudeAgent", accentColor: undefined, session: null, long: null },
  ]);
});
