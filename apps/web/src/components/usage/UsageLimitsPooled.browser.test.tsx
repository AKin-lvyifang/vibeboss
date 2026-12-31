import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type LimitAccount,
  collectLimitAccounts,
  collectLimitPools,
} from "@t3tools/shared/usageLimits";
import { expect, it } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { UsageLimitLedger } from "./UsageLimitLedger";

const checkedAt = "2026-10-25T16:00:00.000Z";

it("shows only whole Codex credits and drops the column below one credit", async () => {
  const now = Date.parse(checkedAt);
  const account = (key: string, creditBalance: number): LimitAccount => ({
    key,
    driver: ProviderDriverKind.make("codex"),
    displayName: key,
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: null,
    redeem: null,
    limits: {
      checkedAt,
      creditBalance,
      windows: [{ id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 100 }],
    },
  });
  const small = account("Small", 0.4);
  const [mixed] = collectLimitPools([account("Pro", 30089.9), small], now);
  await using screen = await render(
    <UsageLimitLedger pool={mixed!} now={now} showMachine={false} />,
  );
  await expect.element(screen.getByText("30,089 left", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("row", { name: /Small/ })).not.toHaveTextContent("Credits");

  const [onlySmall] = collectLimitPools([small], now);
  await screen.rerender(<UsageLimitLedger pool={onlySmall!} now={now} showMachine={false} />);
  await expect.element(screen.getByRole("table")).not.toHaveTextContent("Credits");
});

it("shows Antigravity account limits in the usage panel", async () => {
  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make("antigravity_personal"),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    enabled: true,
    installed: true,
    version: "1.5.22",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [
        { id: "gemini-weekly", label: "Gemini Models · Weekly", kind: "weekly", usedPercent: 35 },
      ],
    },
  };
  const presentations = new Map([
    [
      EnvironmentId.make("desk"),
      {
        entry: { target: { label: "Desk" } },
        serverConfig: { providers: [provider] },
      },
    ],
  ]);
  const now = Date.parse(checkedAt);
  const [pool] = collectLimitPools(collectLimitAccounts(presentations), now);
  expect(pool).toBeDefined();
  await using screen = await render(
    <UsageLimitLedger pool={pool!} now={now} showMachine={false} />,
  );
  await expect
    .element(
      screen
        .getByRole("table", { name: "Antigravity" })
        .getByRole("cell", { name: /Gemini Models · Weekly 65% left/ }),
    )
    .toBeVisible();
});
