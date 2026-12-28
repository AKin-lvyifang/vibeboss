import { RegistryContext } from "@effect/atom-react";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import type { VibeBossBailianUsageSnapshot } from "@t3tools/contracts/vibebossBailianUsage";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { toastManager } from "../ui/toast";
import { UsageLimitsSection } from "../usage/UsageLimitsPooled";
import type { PlanQuotaRefreshSignal } from "./VibeBossPlanQuotaSection";

const checkedAt = "2026-12-27T08:00:00.000Z";
const storageKey = "vibeboss:bailian-quota-environments:v2";
const legacyStorageKey = "vibeboss:bailian-quota-preferences:v1";
const ok: VibeBossBailianUsageSnapshot = {
  status: "ok",
  checkedAt,
  usedPercent: 0.8643,
  resetsAt: "2027-01-15T09:30:00.000Z",
};
const local = EnvironmentId.make("Local");
const remote = EnvironmentId.make("Remote");
const provider = (driver: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: "1",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
});

function setup(
  ids: readonly EnvironmentId[],
  options: {
    readonly enabled?: readonly EnvironmentId[];
    readonly legacyEnabled?: boolean;
    readonly noRead?: boolean;
    readonly readOnly?: boolean;
    readonly providers?: readonly ServerProvider[];
    readonly instances?: Readonly<Record<string, ProviderInstanceConfig>>;
    readonly qoderServers?: readonly EnvironmentId[];
    readonly arkServers?: readonly EnvironmentId[];
    readonly planServers?: readonly EnvironmentId[];
    readonly denied?: readonly string[];
  } = {},
) {
  const stack = new DisposableStack();
  stack.defer(() => localStorage.removeItem(storageKey));
  stack.defer(() => localStorage.removeItem("vibeboss:ark-quota-environments:v1"));
  stack.defer(() => localStorage.removeItem(legacyStorageKey));
  if (options.enabled) localStorage.setItem(storageKey, JSON.stringify(options.enabled));
  if (options.legacyEnabled !== undefined) {
    localStorage.setItem(legacyStorageKey, JSON.stringify({ enabled: options.legacyEnabled }));
  }
  const previous = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, usageLimitsShowUsed: false });
  const config = {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances:
        options.instances ??
        Object.fromEntries(
          (options.denied ?? []).map((id) => [id, { driver: id, usageAccess: "denied" }]),
        ),
    },
    providers: options.providers ?? [provider("codex")],
  } as ServerConfig;
  const presentations = new Map(
    ids.map((id) => [
      id,
      {
        entry: {
          target: new PrimaryConnectionTarget({
            environmentId: id,
            label: id,
            httpBaseUrl: "http://localhost:12345",
            wsBaseUrl: "ws://localhost:12345/ws",
          }),
          profile: Option.none(),
          enabled: true,
        },
        connection: { phase: "connected" as const, error: null, traceId: null },
        refusedRouteIds: [],
        serverConfig: options.planServers?.includes(id)
          ? {
              ...config,
              vibebossPlanUsage: true,
              vibebossQoderUsage: options.qoderServers?.includes(id) ?? false,
              vibebossArkInstalled: options.arkServers?.includes(id) ?? false,
            }
          : config,
      },
    ]),
  );
  const session = AsyncResult.success<AuthSessionState>({
    authenticated: true,
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "test",
    },
    permissions: [
      ...(options.noRead ? [] : [AuthOrchestrationReadScope]),
      ...(options.readOnly ? [] : [AuthProvidersManageScope]),
    ],
  });
  const registry = stack.adopt(AtomRegistry.make(), (value) => value.dispose());
  stack.adopt(
    vi
      .spyOn(environmentPresentations.presentationsWithProvidersAtom, "read")
      .mockReturnValue(presentations),
    (spy) => spy.mockRestore(),
  );
  for (const id of ids) {
    stack.adopt(
      vi.spyOn(environmentSession.sessionStateAtom(id), "read").mockReturnValue(session),
      (spy) => spy.mockRestore(),
    );
    stack.adopt(
      vi.spyOn(serverEnvironment.configValueAtom(id), "read").mockReturnValue(config),
      (spy) => spy.mockRestore(),
    );
  }
  const answers = new Map<EnvironmentId, VibeBossBailianUsageSnapshot | "error">();
  const query = stack.adopt(
    vi
      .spyOn(vibeBossEnvironment.bailianUsageGet, "run")
      .mockImplementation((_registry, { environmentId }) => {
        const answer = answers.get(environmentId);
        return answer === "error"
          ? (Effect.fail(new VibeBossError({ detail: "old server" })) as never)
          : Effect.succeed(answer ?? ok);
      }),
    (spy) => spy.mockRestore(),
  );
  const save = stack.adopt(
    vi
      .spyOn(serverEnvironment.mutateProviderInstance, "run")
      .mockReturnValue(Effect.succeed(config) as never),
    (spy) => spy.mockRestore(),
  );
  const prompts = ids.map((id) => ({
    environmentId: id,
    environmentLabel: id,
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
  }));
  const tree = (asking = false, refresh?: PlanQuotaRefreshSignal) => (
    <RegistryContext value={registry}>
      <div className="flex h-screen flex-col">
        <UsageLimitsSection
          now={Date.parse(checkedAt)}
          accessPrompts={asking ? prompts : []}
          renderHeader={(actions) => <header>{actions}</header>}
          refresh={refresh}
        />
      </div>
    </RegistryContext>
  );
  return { stack, tree, answers, query, save };
}

it("honors the old opt-in until the first edit and preserves the other computer's access", async () => {
  const { stack, tree, query } = setup([local, remote], { legacyEnabled: true });
  using _stack = stack;
  await using screen = await render(tree());
  expect(query.mock.calls.map(([, input]) => input.environmentId)).toEqual([local, remote]);
  expect(localStorage.getItem(storageKey)).toBeNull();
  await screen.getByRole("button", { name: "Usage permissions" }).click();
  const first = screen.getByRole("switch", { name: "Local Alibaba Cloud Bailian" });
  const second = screen.getByRole("switch", { name: "Remote Alibaba Cloud Bailian" });
  await expect.element(first).toHaveAttribute("aria-checked", "true");
  await expect.element(second).toHaveAttribute("aria-checked", "true");
  await first.click();
  await expect.element(first).toHaveAttribute("aria-checked", "false");
  await expect.element(second).toHaveAttribute("aria-checked", "true");
  expect(localStorage.getItem(storageKey)).toBe(JSON.stringify([remote]));
  await screen.unmount();
  query.mockClear();
  await using reopened = await render(tree());
  await expect.element(reopened.getByRole("progressbar")).toBeVisible();
  expect(query.mock.calls.map(([, input]) => input.environmentId)).toEqual([remote]);
});

it.each([
  ["no saved choice", {}],
  ["old opt-out", { legacyEnabled: false }],
  ["old opt-in without read permission", { legacyEnabled: true, noRead: true }],
  ["per-computer opt-out overriding an old opt-in", { legacyEnabled: true, enabled: [] }],
] as const)("does not query Bailian with %s", async (_, options) => {
  const { stack, tree, query } = setup([local, remote], options);
  using _stack = stack;
  await using screen = await render(tree());
  await expect.element(screen.getByText("Usage access is off")).toBeVisible();
  expect(query).not.toHaveBeenCalled();
});

it("waits for Allow and successful agent saves, then reads only the selected machine even when all agents are off", async () => {
  const { stack, tree, query, save } = setup([local, remote]);
  using _stack = stack;
  await using screen = await render(tree(true));
  const toggle = screen.getByRole("switch", { name: "Remote Alibaba Cloud Bailian" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await screen.getByRole("switch", { name: "Remote Codex" }).click();
  await screen.getByRole("switch", { name: "Local Codex" }).click();
  const allow = screen.getByRole("button", { name: "Allow", exact: true });
  await expect.element(allow).toBeDisabled();
  await toggle.click();
  await expect.element(allow).toBeEnabled();
  expect(query).not.toHaveBeenCalled();
  save.mockReturnValueOnce(Effect.fail(new VibeBossError({ detail: "save failed" })) as never);
  await allow.click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  await expect.element(allow).toBeEnabled();
  expect(query).not.toHaveBeenCalled();
  expect(localStorage.getItem(storageKey)).toBeNull();
  await allow.click();
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  expect(query.mock.calls.map(([, input]) => input)).toEqual([
    { environmentId: remote, input: { fresh: false } },
  ]);
  expect(localStorage.getItem(storageKey)).toBe(JSON.stringify([remote]));
  await expect.element(screen.getByRole("rowheader").getByText("Remote")).toBeVisible();
  await screen.unmount();
  await using reopened = await render(tree());
  await expect.element(reopened.getByText("99.14% left")).toBeVisible();
  expect(query.mock.calls.map(([, input]) => input.environmentId)).toEqual([remote, remote]);
});

it.each(["Allow", "Don't allow"])(
  "leaves Bailian unread after %s without consent",
  async (answer) => {
    const { stack, tree, query, save } = setup([local]);
    using _stack = stack;
    await using screen = await render(tree(true));
    if (answer === "Don't allow") await screen.getByRole("switch", { name: /Bailian/ }).click();
    expect(query).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: answer, exact: true }).click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await expect.element(screen.getByRole("button", { name: answer, exact: true })).toBeEnabled();
    expect(save.mock.calls[0]?.[1].input.providerInstanceMutation).toMatchObject({
      instance: { usageAccess: answer === "Allow" ? "allowed" : "denied" },
    });
    await screen.rerender(tree());
    expect(query).not.toHaveBeenCalled();
    expect(localStorage.getItem(storageKey)).toBe("[]");
  },
);

it("hides denied balances and notices, keeps unanswered balances and disables switches on a read-only connection", async () => {
  const usageLimits = {
    checkedAt,
    windows: [{ id: "weekly", label: "Weekly", kind: "weekly" as const, usedPercent: 35 }],
  };
  const { stack, tree, query } = setup([local], {
    providers: [
      { ...provider("codex"), usageLimits },
      { ...provider("antigravity"), usageLimits },
      {
        ...provider("claudeAgent"),
        displayName: "Hidden agent",
        usageLimits: { checkedAt, windows: [], needsUsageAccess: true },
      },
    ],
    denied: ["codex", "claudeAgent"],
    readOnly: true,
    noRead: true,
    enabled: [local],
  });
  using _stack = stack;
  await using screen = await render(tree());
  await expect.element(screen.getByRole("table", { name: "Antigravity" })).toBeVisible();
  expect(screen.getByRole("table").elements()).toHaveLength(1);
  expect(screen.container.textContent).not.toContain("Hidden agent");
  await screen.getByRole("button", { name: "Usage permissions" }).click();
  await expect.element(screen.getByRole("switch", { name: "Codex" })).toBeDisabled();
  await expect.element(screen.getByRole("switch", { name: /Bailian/ })).toBeDisabled();
  expect(query).not.toHaveBeenCalled();
});

it("isolates failures, preserves precision and follows the top refresh and used/left settings", async () => {
  const ids = ["Ok", "No data", "Missing", "Login", "Timeout", "Failed", "Unavailable"].map((id) =>
    EnvironmentId.make(id),
  );
  const { stack, tree, answers, query } = setup(ids, { enabled: ids });
  using _stack = stack;
  answers.set(ids[1]!, { status: "no_data", checkedAt });
  answers.set(ids[2]!, { status: "not_installed", checkedAt });
  answers.set(ids[3]!, { status: "not_authenticated", checkedAt });
  answers.set(ids[4]!, { status: "timeout", checkedAt });
  answers.set(ids[5]!, { status: "failed", checkedAt, errorCode: "cli_error" });
  answers.set(ids[6]!, "error");
  await using screen = await render(tree());
  await expect.element(screen.getByText("99.14% left")).toBeVisible();
  for (const text of [
    "No quota data yet.",
    "npm install -g bailian-cli",
    "Not signed in to Bailian.",
    "The query timed out.",
    "bl usage token-plan",
    /isn't available from this server/,
  ]) {
    await expect.element(screen.getByText(text)).toBeInTheDocument();
  }
  expect(screen.getByRole("progressbar").elements()).toHaveLength(1);
  expect(screen.container.textContent).not.toContain("0%");
  const pending = Promise.withResolvers<VibeBossBailianUsageSnapshot>();
  query.mockReturnValueOnce(Effect.promise(() => pending.promise));
  await screen.rerender(tree(false, { sequence: 1, fresh: true }));
  await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2 * ids.length));
  expect(query.mock.calls.slice(ids.length).every(([, input]) => input.input.fresh)).toBe(true);
  expect(screen.container.textContent).toContain("99.14% left");
  pending.resolve({ ...ok, usedPercent: 20 });
  await expect.element(screen.getByText("80% left")).toBeVisible();
  await screen.rerender(tree(false, { sequence: 2, fresh: false }));
  await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(3 * ids.length));
  expect(query.mock.calls.slice(2 * ids.length).every(([, input]) => !input.input.fresh)).toBe(
    true,
  );
  await screen.unmount();
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, usageLimitsShowUsed: true });
  await using used = await render(tree());
  await expect.element(used.getByText("0.86% used")).toBeVisible();
});

it("can opt in and back out from the empty state at phone width", async () => {
  await page.viewport(360, 800);
  const { stack, tree, query, save } = setup([local]);
  using _stack = stack;
  await using screen = await render(tree());
  await screen.getByRole("button", { name: "Usage permissions" }).last().click();
  save.mockReturnValueOnce(Effect.fail(new VibeBossError({ detail: "save failed" })) as never);
  const codex = screen.getByRole("switch", { name: "Codex" });
  await codex.click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  await expect.element(codex).toBeEnabled();
  await expect.element(codex).toHaveAttribute("aria-checked", "false");
  const toggle = screen.getByRole("switch", { name: /Bailian/ });
  await toggle.click();
  await screen.getByRole("button", { name: "Back to limits" }).click();
  await expect.element(screen.getByText("99.14% left")).toBeVisible();
  await screen.getByRole("button", { name: "Usage permissions" }).click();
  await toggle.click();
  await screen.getByRole("button", { name: "Back to limits" }).click();
  await expect.element(screen.getByText("Usage access is off")).toBeVisible();
  expect(query).toHaveBeenCalledOnce();
  expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth + 1);
});

it("keeps subscription access opt-in and never calls the new RPC on an older computer", async () => {
  const driver = ProviderDriverKind.make("acpRegistry");
  const instanceId = ProviderInstanceId.make("work");
  const { stack, tree, query, save } = setup([local, remote], {
    providers: [{ ...provider("acpRegistry"), instanceId, displayName: "Work" }],
    instances: { [instanceId]: { driver, config: { agentId: "kimi-code" } } },
    planServers: [local],
  });
  using _stack = stack;
  using plans = vi.spyOn(vibeBossEnvironment.planUsageGet, "run");
  await using screen = await render(tree());
  const current = screen.getByRole("switch", { name: "Local Work" });
  await expect.element(current).toHaveAttribute("aria-checked", "false");
  await expect.element(screen.getByRole("switch", { name: "Remote Work" })).toBeDisabled();
  await expect.element(screen.getByText(/Update VibeBoss on this computer/)).toBeVisible();
  await current.click();
  expect(plans).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Allow", exact: true }).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0]?.[1]).toMatchObject({
    environmentId: local,
    input: { providerInstanceMutation: { instanceId, instance: { usageAccess: "allowed" } } },
  });
  expect(query).not.toHaveBeenCalled();
  expect(plans).not.toHaveBeenCalled();
});

it("keeps an older machine's Bailian meter alongside an upgrade notice without probing its agent", async () => {
  const instanceId = ProviderInstanceId.make("remoteQwen");
  const { stack, tree, query } = setup([remote], {
    enabled: [remote],
    providers: [{ ...provider("acpRegistry"), instanceId, displayName: "My Qwen" }],
    instances: {
      [instanceId]: {
        driver: ProviderDriverKind.make("acpRegistry"),
        config: { agentId: "qwen-code" },
      },
    },
  });
  using _stack = stack;
  using plans = vi.spyOn(vibeBossEnvironment.planUsageGet, "run");
  await using screen = await render(tree());
  await expect.element(screen.getByText("99.14% left")).toBeVisible();
  await expect.element(screen.getByText(/Update VibeBoss on this computer/)).toBeVisible();
  expect(query).toHaveBeenCalledTimes(1);
  expect(plans).not.toHaveBeenCalled();
});

it.each([false, true])(
  "shows unasked subscriptions beside Codex without querying them (read-only: %s)",
  async (readOnly) => {
    const driver = ProviderDriverKind.make("acpRegistry");
    const kimi = ProviderInstanceId.make("kimi-personal");
    const qwen = ProviderInstanceId.make("qwen-work");
    const denied = ProviderInstanceId.make("kimi-denied");
    const { stack, tree, save } = setup([local], {
      readOnly,
      planServers: [local],
      providers: [
        {
          ...provider("codex"),
          usageLimits: {
            checkedAt,
            windows: [{ id: "primary", kind: "session", label: "5 hours", usedPercent: 14 }],
          },
        },
        { ...provider("acpRegistry"), instanceId: kimi, displayName: "Personal" },
        { ...provider("acpRegistry"), instanceId: qwen, displayName: "Work" },
        { ...provider("acpRegistry"), instanceId: denied, displayName: "Hidden" },
      ],
      instances: {
        [kimi]: { driver, config: { agentId: "kimi-code" } },
        [qwen]: { driver, config: { agentId: "qwen-code" } },
        [denied]: { driver, config: { agentId: "kimi-code" }, usageAccess: "denied" },
      },
    });
    using _stack = stack;
    using plans = vi.spyOn(vibeBossEnvironment.planUsageGet, "run");
    await using screen = await render(tree());
    await expect.element(screen.getByRole("table", { name: "Codex" })).toBeVisible();
    await expect
      .element(screen.getByText("Read Kimi Code sign-in and subscription limits"))
      .toBeVisible();
    await expect
      .element(screen.getByText("Read Qwen subscription sign-in and weekly credits"))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Hidden");
    expect(plans).not.toHaveBeenCalled();
    const allow = screen.getByRole("button", { name: "Allow", exact: true });
    if (readOnly) {
      expect(allow.elements()).toHaveLength(0);
      return;
    }
    const button = screen
      .getByRole("table", { name: "Kimi Code" })
      .getByRole("button", { name: "Allow" });
    using toast = vi.spyOn(toastManager, "add");
    save.mockReturnValueOnce(Effect.fail(new VibeBossError({ detail: "save failed" })) as never);
    await button.click();
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Could not save usage access" }),
      ),
    );
    await expect.element(button).toBeEnabled();
    expect(plans).not.toHaveBeenCalled();
    await button.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]?.[1]).toMatchObject({
      environmentId: local,
      input: {
        providerInstanceMutation: { instanceId: kimi, instance: { usageAccess: "allowed" } },
      },
    });
    expect(plans).not.toHaveBeenCalled();
  },
);

it("only offers Ark where installed, waits for consent, keeps the meter while refreshing and stops on revocation", async () => {
  const { stack, tree, query } = setup([local, remote], {
    planServers: [local, remote],
    arkServers: [remote],
  });
  using _stack = stack;
  const result = {
    status: "ok" as const,
    checkedAt,
    windows: [{ id: "ark_weekly", label: "weekly", kind: "weekly" as const, usedPercent: 19 }],
  };
  using plans = vi
    .spyOn(vibeBossEnvironment.planUsageGet, "run")
    .mockReturnValue(Effect.succeed(result));
  await using screen = await render(tree(true));
  expect(screen.getByRole("switch", { name: "Local Volcengine Ark" }).elements()).toHaveLength(0);
  const toggle = screen.getByRole("switch", { name: "Remote Volcengine Ark" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  expect(plans).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Allow", exact: true }).click();
  await expect.element(screen.getByText("81% left")).toBeVisible();
  expect(plans.mock.calls.map(([, args]) => args)).toEqual([
    { environmentId: remote, input: { source: "ark", fresh: false } },
  ]);
  const pending = Promise.withResolvers<typeof result>();
  plans.mockReturnValueOnce(Effect.promise(() => pending.promise));
  await screen.rerender(tree(false, { sequence: 1, fresh: true }));
  await vi.waitFor(() => expect(plans).toHaveBeenCalledTimes(2));
  expect(screen.container.textContent).toContain("81% left");
  pending.resolve(result);
  await screen.getByRole("button", { name: "Usage permissions" }).click();
  await screen.getByRole("switch", { name: "Remote Volcengine Ark" }).click();
  await screen.rerender(tree(false, { sequence: 2, fresh: true }));
  expect(plans).toHaveBeenCalledTimes(2);
  expect(query).not.toHaveBeenCalled();
});

it("shows both Qoder editions as distinct opt-ins and never probes a previous server", async () => {
  const driver = ProviderDriverKind.make("acpRegistry");
  const cn = ProviderInstanceId.make("cn");
  const global = ProviderInstanceId.make("intl");
  const { stack, tree, save } = setup([local, remote], {
    planServers: [local, remote],
    qoderServers: [local],
    providers: [
      { ...provider("acpRegistry"), instanceId: cn, displayName: "China" },
      { ...provider("acpRegistry"), instanceId: global, displayName: "International" },
    ],
    instances: {
      [global]: { driver, config: { source: "registry", agentId: "qoder" } },
      [cn]: { driver, config: { source: "local", commandPath: "qodercn", commandArgs: ["--acp"] } },
    },
  });
  using _stack = stack;
  using plans = vi.spyOn(vibeBossEnvironment.planUsageGet, "run");
  await using screen = await render(tree());
  const china = screen.getByRole("switch", { name: "Local China" });
  await expect.element(china).toHaveAttribute("aria-checked", "false");
  await expect
    .element(screen.getByRole("switch", { name: "Local International" }))
    .toHaveAttribute("aria-checked", "false");
  await expect.element(screen.getByRole("switch", { name: "Remote China" })).toBeDisabled();
  await china.click();
  await screen.getByRole("button", { name: "Allow", exact: true }).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalled());
  expect(
    save.mock.calls.some(
      ([, args]) =>
        args.environmentId === local && args.input.providerInstanceMutation?.instanceId === cn,
    ),
  ).toBe(true);
  expect(plans).not.toHaveBeenCalled();
});

it("offers Ark inline until the first browser choice, grants only the chosen machine, and remembers off", async () => {
  const { stack, tree } = setup([local, remote], {
    planServers: [local, remote],
    arkServers: [local, remote],
    legacyEnabled: true,
  });
  using _stack = stack;
  using plans = vi.spyOn(vibeBossEnvironment.planUsageGet, "run").mockReturnValue(
    Effect.succeed({
      status: "ok",
      checkedAt,
      windows: [{ id: "test", label: "monthly", kind: "monthly", usedPercent: 28 }],
    }),
  );
  const arkQueries = () =>
    plans.mock.calls.map(([, args]) => args).filter((args) => args.input.source === "ark");
  await using screen = await render(tree());
  const allow = screen.getByRole("button", { name: "Allow", exact: true });
  expect(allow.elements()).toHaveLength(2);
  expect(arkQueries()).toEqual([]);
  await allow.nth(1).click();
  await vi.waitFor(() =>
    expect(arkQueries()).toEqual([
      { environmentId: remote, input: { source: "ark", fresh: false } },
    ]),
  );
  expect(allow.elements()).toHaveLength(0);
  await screen.getByRole("button", { name: "Usage permissions" }).click();
  const other = screen.getByRole("switch", { name: "Local Volcengine Ark" });
  await expect.element(other).toHaveAttribute("aria-checked", "false");
  await screen.getByRole("switch", { name: "Remote Volcengine Ark" }).click();
  await screen.unmount();
  await using reopened = await render(tree());
  expect(reopened.getByRole("button", { name: "Allow", exact: true }).elements()).toHaveLength(0);
  expect(reopened.getByRole("table", { name: "Volcengine Ark" }).elements()).toHaveLength(0);
  expect(arkQueries()).toHaveLength(1);
});

it("does not offer inline Ark access during the initial question or again after declining it", async () => {
  const { stack, tree, save } = setup([local], { planServers: [local], arkServers: [local] });
  using _stack = stack;
  using plans = vi.spyOn(vibeBossEnvironment.planUsageGet, "run");
  await using screen = await render(tree(true));
  expect(screen.getByRole("table", { name: "Volcengine Ark" }).elements()).toHaveLength(0);
  await screen.getByRole("button", { name: "Don't allow", exact: true }).click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  await expect
    .element(screen.getByRole("button", { name: "Don't allow", exact: true }))
    .toBeEnabled();
  await screen.rerender(tree());
  await expect.element(screen.getByText("Usage access is off")).toBeVisible();
  expect(plans).not.toHaveBeenCalled();
});
