import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { collectLimitAccounts, collectLimitPools } from "@t3tools/shared/usageLimits";
import { UsageLimitLedger } from "./UsageLimitLedger";

const checkedAt = "2026-10-25T16:00:00.000Z";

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
