import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type AuthSessionState,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  EnvironmentId as EnvironmentIdSchema,
  VibeBossError,
  type VibeBossBailianUsageSnapshot,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render, type Screen } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { primaryServerSettingsAtom } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { vibeBossEnvironment } from "../../state/vibeboss";
import {
  readBailianQuotaPreferences,
  saveBailianQuotaPreferences,
} from "./bailianQuotaPreferences";
import {
  type BailianQuotaEnvironment,
  type BailianQuotaRefreshSignal,
  VibeBossBailianQuotaSection,
} from "./VibeBossBailianQuotaSection";

const NOW = Date.parse("2026-12-27T08:00:00.000Z");
const CHECKED_AT = "2026-12-27T08:00:00.000Z";
const RESETS_AT = "2027-01-15T09:30:00.000Z";

interface QuotaRequest {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly fresh?: boolean };
}

const environment = (id: string, label: string): BailianQuotaEnvironment => ({
  environmentId: EnvironmentIdSchema.make(id),
  label,
});

const okSnapshot: VibeBossBailianUsageSnapshot = {
  status: "ok",
  checkedAt: CHECKED_AT,
  usedPercent: 0.8643,
  resetsAt: RESETS_AT,
};

const snapshotFor = (status: Exclude<VibeBossBailianUsageSnapshot["status"], "ok">) => {
  switch (status) {
    case "no_data":
      return { status, checkedAt: CHECKED_AT } satisfies VibeBossBailianUsageSnapshot;
    case "not_installed":
      return { status, checkedAt: CHECKED_AT } satisfies VibeBossBailianUsageSnapshot;
    case "not_authenticated":
      return { status, checkedAt: CHECKED_AT } satisfies VibeBossBailianUsageSnapshot;
    case "timeout":
      return {
        status,
        checkedAt: CHECKED_AT,
        errorCode: "timeout",
      } satisfies VibeBossBailianUsageSnapshot;
    case "failed":
      return {
        status,
        checkedAt: CHECKED_AT,
        errorCode: "cli_error",
      } satisfies VibeBossBailianUsageSnapshot;
  }
};

const sessionState = (canRead: boolean) =>
  AsyncResult.success<AuthSessionState>({
    authenticated: true,
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "test",
    },
    permissions: canRead ? [AuthOrchestrationReadScope] : [],
  });

const makeRegistry = (
  entries: ReadonlyArray<{
    readonly environment: BailianQuotaEnvironment;
    readonly canRead: boolean;
  }>,
) =>
  AtomRegistry.make({
    initialValues: [
      Atom.initialValue(primaryServerSettingsAtom, DEFAULT_SERVER_SETTINGS, {
        skipInitialRun: true,
      }),
      ...entries.map(({ environment: target, canRead }) =>
        Atom.initialValue(
          environmentSession.sessionStateAtom(target.environmentId),
          sessionState(canRead),
          { skipInitialRun: true },
        ),
      ),
    ],
  });

const section = (props: {
  readonly environments: readonly BailianQuotaEnvironment[];
  readonly refresh?: BailianQuotaRefreshSignal | undefined;
  readonly onEnabledChange?: ((enabled: boolean) => void) | undefined;
}) => (
  <VibeBossBailianQuotaSection
    now={NOW}
    environments={props.environments}
    refresh={props.refresh}
    onEnabledChange={props.onEnabledChange}
  />
);

const group = (screen: Screen, label: string) => screen.getByRole("group", { name: label });

function setup(
  entries: ReadonlyArray<{
    readonly environment: BailianQuotaEnvironment;
    readonly canRead: boolean;
  }>,
) {
  const stack = new DisposableStack();
  stack.defer(() => localStorage.clear());
  localStorage.clear();
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, usageLimitsShowUsed: false });
  const registry = stack.adopt(makeRegistry(entries), (value) => value.dispose());
  const calls: QuotaRequest[] = [];
  const answers = new Map<EnvironmentId, VibeBossBailianUsageSnapshot | "error">();
  const spy = vi
    .spyOn(vibeBossEnvironment.bailianUsageGet, "run")
    .mockImplementation((_registry, request) => {
      const target = request as QuotaRequest;
      calls.push(target);
      const answer = answers.get(target.environmentId);
      if (answer === "error") {
        return Effect.fail(new VibeBossError({ detail: "old server" })) as never;
      }
      return Effect.succeed(
        answer ?? { status: "failed", checkedAt: CHECKED_AT, errorCode: "unknown" },
      ) as never;
    });
  stack.adopt(spy, (value) => value.mockRestore());
  return { stack, registry, calls, answers };
}

it("stays off by default, persists opt-in and loads quota once", async () => {
  const local = environment("env-local", "Local");
  const { stack, registry, calls, answers } = setup([{ environment: local, canRead: true }]);
  using _stack = stack;
  answers.set(local.environmentId, okSnapshot);
  expect(
    sessionHasScope(
      registry.get(environmentSession.sessionStateAtom(local.environmentId)),
      AuthOrchestrationReadScope,
    ),
  ).toBe(true);
  const onEnabledChange = vi.fn();
  await using screen = await render(
    <RegistryContext value={registry}>
      {section({ environments: [local], onEnabledChange })}
    </RegistryContext>,
  );

  expect(calls).toHaveLength(0);
  expect(screen.getByRole("progressbar").elements()).toHaveLength(0);
  expect(readBailianQuotaPreferences().enabled).toBe(false);

  const toggle = screen.getByRole("switch", {
    name: "Show Alibaba Cloud Bailian Token Plan quota",
  });
  expect(toggle.element().getAttribute("aria-checked")).toBe("false");
  await userEvent.click(toggle);
  await expect
    .element(screen.getByRole("switch", { name: /Bailian Token Plan quota/ }))
    .toHaveAttribute("aria-checked", "true");
  await expect.element(screen.getByRole("group", { name: "Local" })).toBeVisible();

  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toEqual({
    environmentId: local.environmentId,
    input: { fresh: false },
  });
  expect(onEnabledChange).toHaveBeenCalledWith(true);
  expect(readBailianQuotaPreferences().enabled).toBe(true);
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  await expect.element(screen.getByText("99.14% left")).toBeVisible();
  await expect.element(screen.getByText(/Resets/)).toBeVisible();
  await expect.element(screen.getByText(/resets in/)).toBeVisible();
});

it("does not request quota without orchestration read scope", async () => {
  const local = environment("env-local", "Local");
  const { stack, registry, calls } = setup([{ environment: local, canRead: false }]);
  using _stack = stack;
  saveBailianQuotaPreferences({ enabled: true });
  await using screen = await render(
    <RegistryContext value={registry}>{section({ environments: [local] })}</RegistryContext>,
  );

  await expect
    .element(screen.getByRole("switch", { name: /Bailian Token Plan quota/ }))
    .toHaveAttribute("aria-checked", "true");
  expect(calls).toHaveLength(0);
  expect(screen.getByRole("progressbar").elements()).toHaveLength(0);
  expect(screen.getByRole("group", { name: "Local" }).elements()).toHaveLength(0);
});

it("renders all six states, never shows a bar or 0% outside ok, and switches used/left", async () => {
  const entries: ReadonlyArray<BailianQuotaEnvironment> = [
    environment("env-ok", "Ok"),
    environment("env-no-data", "No data"),
    environment("env-missing", "Not installed"),
    environment("env-auth", "Not signed in"),
    environment("env-timeout", "Timed out"),
    environment("env-failed", "Failed"),
  ];
  const { stack, registry, calls, answers } = setup(
    entries.map((entry) => ({ environment: entry, canRead: true })),
  );
  using _stack = stack;
  saveBailianQuotaPreferences({ enabled: true });
  answers.set(entries[0]!.environmentId, okSnapshot);
  answers.set(entries[1]!.environmentId, snapshotFor("no_data"));
  answers.set(entries[2]!.environmentId, snapshotFor("not_installed"));
  answers.set(entries[3]!.environmentId, snapshotFor("not_authenticated"));
  answers.set(entries[4]!.environmentId, snapshotFor("timeout"));
  answers.set(entries[5]!.environmentId, snapshotFor("failed"));
  await using screen = await render(
    <RegistryContext value={registry}>{section({ environments: entries })}</RegistryContext>,
  );

  await vi.waitFor(() => expect(calls).toHaveLength(entries.length));
  const okCard = group(screen, "Ok");
  await expect.element(okCard.getByRole("progressbar")).toBeVisible();
  await expect.element(okCard.getByText("99.14% left")).toBeVisible();

  const expectedText: ReadonlyArray<readonly [string, string]> = [
    ["No data", "No Token Plan quota data"],
    ["Not installed", "official Alibaba Cloud bailian-cli"],
    ["Not signed in", "bl auth login --oauth"],
    ["Timed out", "local bl CLI timed out"],
    ["Failed", "bl usage token-plan"],
  ];
  for (const [label, message] of expectedText) {
    const card = group(screen, label);
    await expect
      .element(card.getByText(new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")))
      .toBeVisible();
    expect(card.getByRole("progressbar").elements()).toHaveLength(0);
    expect(card.element().textContent).not.toContain("0%");
  }
  expect(group(screen, "Not installed").element().textContent).toContain("bl auth login --oauth");

  await screen.unmount();
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, usageLimitsShowUsed: true });
  await using usedScreen = await render(
    <RegistryContext value={registry}>{section({ environments: entries })}</RegistryContext>,
  );
  const usedOkCard = group(usedScreen, "Ok");
  await expect.element(usedOkCard.getByRole("progressbar")).toBeVisible();
  await expect.element(usedOkCard.getByText("0.86% used")).toBeVisible();
});

it("keeps failures isolated, refreshes one card independently and follows top refresh signals", async () => {
  const failedEnv = environment("env-failed", "Broken");
  const okEnv = environment("env-ok", "Healthy");
  const { stack, registry, calls, answers } = setup([
    { environment: failedEnv, canRead: true },
    { environment: okEnv, canRead: true },
  ]);
  using _stack = stack;
  saveBailianQuotaPreferences({ enabled: true });
  answers.set(failedEnv.environmentId, "error");
  answers.set(okEnv.environmentId, okSnapshot);
  const tree = (refresh?: BailianQuotaRefreshSignal) => (
    <RegistryContext value={registry}>
      {section({ environments: [failedEnv, okEnv], refresh })}
    </RegistryContext>
  );
  await using screen = await render(tree({ sequence: 0, fresh: false }));

  await vi.waitFor(() => expect(calls).toHaveLength(2));
  const failedCard = group(screen, "Broken");
  const okCard = group(screen, "Healthy");
  await expect.element(failedCard.getByText(/isn't available from this server/)).toBeVisible();
  await expect.element(okCard.getByRole("progressbar")).toBeVisible();
  expect(failedCard.getByRole("progressbar").elements()).toHaveLength(0);
  expect(failedCard.element().textContent).not.toContain("0%");

  const healthyCallsBefore = calls.filter(
    (target) => target.environmentId === okEnv.environmentId,
  ).length;
  await userEvent.click(
    failedCard.getByRole("button", { name: "Refresh Alibaba Cloud Bailian quota" }),
  );
  await vi.waitFor(() =>
    expect(calls).toContainEqual({
      environmentId: failedEnv.environmentId,
      input: { fresh: true },
    }),
  );
  expect(calls.filter((target) => target.environmentId === okEnv.environmentId).length).toBe(
    healthyCallsBefore,
  );
  await expect.element(okCard.getByRole("progressbar")).toBeVisible();

  await screen.rerender(tree({ sequence: 1, fresh: true }));
  await vi.waitFor(() =>
    expect(
      calls.filter(
        (target) => target.environmentId === okEnv.environmentId && target.input.fresh === true,
      ).length,
    ).toBe(1),
  );
  await screen.rerender(tree({ sequence: 2, fresh: false }));
  await vi.waitFor(() =>
    expect(
      calls.filter(
        (target) => target.environmentId === okEnv.environmentId && target.input.fresh === false,
      ).length,
    ).toBeGreaterThanOrEqual(2),
  );
});

it("renders without horizontal overflow at 360px phone width", async () => {
  await page.viewport(360, 800);
  const okEnv = environment("env-ok", "Local");
  const failedEnv = environment("env-failed", "Remote machine with a longer name");
  const { stack, registry, answers } = setup([
    { environment: okEnv, canRead: true },
    { environment: failedEnv, canRead: true },
  ]);
  using _stack = stack;
  saveBailianQuotaPreferences({ enabled: true });
  answers.set(okEnv.environmentId, okSnapshot);
  answers.set(failedEnv.environmentId, snapshotFor("failed"));
  await using screen = await render(
    <RegistryContext value={registry}>
      {section({ environments: [failedEnv, okEnv] })}
    </RegistryContext>,
  );
  await expect.element(group(screen, "Local").getByRole("progressbar")).toBeVisible();
  await expect.element(group(screen, "Local").getByText("99.14% left")).toBeVisible();
  const refreshButton = group(screen, "Local").getByRole("button", {
    name: "Refresh Alibaba Cloud Bailian quota",
  });
  await expect.element(refreshButton).toBeVisible();

  const containerElement = screen.container;
  expect(containerElement.scrollWidth).toBeLessThanOrEqual(containerElement.clientWidth + 1);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 1);
});
