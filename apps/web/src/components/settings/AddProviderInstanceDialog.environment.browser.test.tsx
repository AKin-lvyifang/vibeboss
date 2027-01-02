import type { AcpRegistrySearchAgent } from "@t3tools/contracts/acpRegistry";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import { serverEnvironment } from "../../state/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { ACP_LOCAL_PRESETS } from "./acpLocalPresets";

const actions = vi.hoisted(() => ({
  toast: vi.fn(),
  onOpenChange: vi.fn(),
  canManageProviders: true,
  remoteWindows: false,
}));
const settingsHooks = vi.hoisted(() => ({
  read: vi.fn(() => ({ providerInstances: {} })),
  mutate: vi.fn(),
  useMutation: vi.fn(),
}));
const preparedAgent = vi.hoisted((): AcpRegistrySearchAgent => ({
  id: "kilo",
  name: "Kilo Code",
  version: "4.2.0",
  description: "Kilo ACP agent",
  authors: ["Kilo"],
  license: "Apache-2.0",
  website: null,
  repository: null,
  icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
  distribution: "binary",
  integrity: "sha256",
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  squashAtomCommandFailure: () => new Error("The settings update failed."),
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: settingsHooks.read as never,
  usePersistEnvironmentProviderInstanceMutation: settingsHooks.useMutation as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const hasScope = (environmentId: EnvironmentId, scope: string) =>
    environmentId === "remote-device" &&
    (scope === "terminal:operate" || (scope === "providers:manage" && actions.canManageProviders));
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const windowsConfig = Atom.make({
    environment: { platform: { os: "windows" } },
    cwd: "C:/Users/remote",
    keybindings: [],
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: ((environmentId: EnvironmentId) =>
        environmentId === "remote-device" && actions.remoteWindows
          ? windowsConfig
          : actual.serverEnvironment.configValueAtom(
              environmentId,
            )) as typeof actual.serverEnvironment.configValueAtom,
    },
  };
});
vi.mock(import("./VibeBossLocalAgentTerminal"), () => ({
  VibeBossLocalAgentTerminal: ({ session }) => (
    <p role="status">
      {session.environmentId}: {session.command}
    </p>
  ),
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: actions.toast } };
});
vi.mock(import("./AcpRegistrySearchStep"), async (original) => ({
  ...(await original()),
  AcpRegistrySearchStep: ((props: {
    onPrepared: (agent: AcpRegistrySearchAgent) => void;
    onManualConfiguration: () => void;
    onLocalConfiguration: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => props.onPrepared(preparedAgent)}>
        Use Kilo Code
      </button>
      <button type="button" onClick={props.onManualConfiguration}>
        Enter registry agent
      </button>
      <button type="button" onClick={props.onLocalConfiguration}>
        Use local command
      </button>
    </div>
  )) as never,
}));
vi.mock(import("./ProviderWizardAuthenticationStep"), async (original) => ({
  ...(await original()),
  ProviderWizardAuthenticationStep: (props: {
    environmentId: string;
    instanceId: string;
    onFinish: () => void;
  }) => (
    <section aria-label="Sign-in step">
      {props.environmentId}/{props.instanceId}
      <button type="button" onClick={props.onFinish}>
        Finish sign-in
      </button>
    </section>
  ),
}));

const remoteEnvironmentId = EnvironmentId.make("remote-device");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const dialog = () => (
  <AddProviderInstanceDialog
    open
    environmentId={remoteEnvironmentId}
    environmentLabel="Remote device"
    onOpenChange={actions.onOpenChange}
  />
);
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(found, `button ${label}`).toBeDefined();
  return found!;
}
const click = (label: string) => act(async () => button(label).click());
const input = (selector: string) => {
  const found = document.querySelector<HTMLInputElement>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
async function type(selector: string, value: string) {
  await userEvent.fill(input(selector), value);
  await act(async () => input(selector).blur());
}
const choose = (provider: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="radio"]')]
      .find((tile) => tile.textContent?.startsWith(provider))!
      .click(),
  );
const signInStep = () => document.querySelector('[aria-label="Sign-in step"]');

function setup() {
  actions.canManageProviders = true;
  actions.remoteWindows = false;
  actions.toast.mockReset();
  actions.onOpenChange.mockReset();
  settingsHooks.read.mockReset().mockReturnValue({ providerInstances: {} });
  settingsHooks.mutate.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  settingsHooks.useMutation.mockReset().mockReturnValue(settingsHooks.mutate);
}

describe("AddProviderInstanceDialog environment routing", () => {
  it("preserves the selected card and adds a detected registry agent from the remote path", async () => {
    setup();
    const detected = deferred<void>();
    const config = {
      source: "registry",
      agentId: "gemini",
      distribution: "auto",
      commandPath: "/remote/bin/gemini",
    };
    using scan = vi.spyOn(serverEnvironment.refreshProviders, "run").mockImplementation(() =>
      Effect.promise(() => detected.promise).pipe(
        Effect.as({
          providers: [],
          installedAgents: [
            {
              id: "gemini",
              driver: ProviderDriverKind.make("acpRegistry"),
              name: "Gemini CLI",
              config,
              added: false,
            },
            {
              id: "opencode",
              driver: ProviderDriverKind.make("opencode"),
              name: "OpenCode",
              config: { binaryPath: "/remote/bin/opencode" },
              added: true,
            },
          ],
        }),
      ),
    );
    await using screen = await render(dialog());
    await choose("Claude");
    await act(async () => detected.resolve(undefined));
    await expect
      .element(screen.getByRole("radio", { name: /Gemini CLI.*Installed/ }))
      .toBeVisible();
    expect(scan).toHaveBeenCalledWith(expect.anything(), {
      environmentId: remoteEnvironmentId,
      input: { acpPresetsOnly: true, agentScanGroup: "others" },
    });
    expect(settingsHooks.mutate).not.toHaveBeenCalled();
    await expect
      .element(screen.getByRole("radio", { name: /Claude/ }))
      .toHaveAttribute("aria-checked", "true");
    await expect.element(screen.getByRole("radio", { name: /OpenCode.*Added/ })).toBeVisible();
    await choose("Gemini CLI");
    await click("Next");
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "create",
        instance: expect.objectContaining({ driver: "acpRegistry", config }),
      }),
    );
  });

  it("chooses an unused identity for another account without replacing configured instances", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: { codex_2: { driver: "codex", enabled: false } },
    });
    await using _screen = await render(dialog());
    await choose("Codex");
    await click("Next");
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_3",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex 3",
        config: { setupMode: "existing", shadowHomePath: "~/.codex-t3/codex_3" },
      },
    });
  });

  // regression: #2813 the wizard advanced past an invalid instance id
  it("opens Advanced on an invalid ID, then keeps a failed save open with its reason", async () => {
    setup();
    settingsHooks.mutate.mockResolvedValueOnce({ _tag: "Failure" });
    await using _screen = await render(dialog());
    await choose("Claude");
    await click("Next");
    await click("Advanced");
    await type("#add-provider-instance-id", "1 bad id");
    await click("Advanced");
    await click("Add provider");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();
    expect(button("Advanced").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input("#add-provider-instance-id"));

    await type("#add-provider-instance-id", "claude_work");
    await userEvent.fill(input("#add-provider-claudeAgent-binaryPath"), "/opt/claude");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("The settings update failed."),
    );
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "claude_work",
      instance: {
        driver: "claudeAgent",
        enabled: true,
        displayName: "Claude 2",
        config: { binaryPath: "/opt/claude" },
      },
    });
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(actions.toast).not.toHaveBeenCalled();

    await click("Back");
    await click("Next");
    expect(input("#add-provider-instance-id").value).toBe("claude_work");
  });

  it("awaits an atomic create before closing and retains prepared ACP metadata", async () => {
    setup();
    const mutation = deferred<{ readonly _tag: "Success"; readonly value: unknown }>();
    settingsHooks.mutate.mockReturnValueOnce(mutation.promise);
    await using _screen = await render(dialog());
    await click("Use Kilo Code");

    expect(document.body.textContent).toContain("Version 4.2.0");
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_kilo_code",
      instance: {
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        displayName: "Kilo Code",
        config: {
          agentId: "kilo",
          distribution: "auto",
          registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
        },
      },
    });
    expect(signInStep()).toBeNull();

    await act(async () => mutation.resolve({ _tag: "Success", value: {} }));
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(signInStep()?.textContent).toContain("remote-device/acpRegistry_kilo_code");
    expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    await click("Finish sign-in");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("creates a local command in the selected environment without a sign-in step", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Use local command");
    await type("#add-provider-label", "Deepseek Harness");
    await click("Add provider");
    expect(document.body.textContent).toContain("Enter the command that starts the agent.");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();

    await type("#add-provider-command-commandPath", "dsh");
    const commandArgs = ["--profile", "acp", " literal $(value) ; ", ""];
    for (const [index, argument] of commandArgs.entries()) {
      await click("Add argument");
      if (argument) await type(`input[aria-label="Argument ${index + 1}"]`, argument);
    }
    await click("Advanced");
    await click("Add variable");
    await type('input[aria-label="Environment variable name 1"]', "DSH_PROFILE");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Mark environment variable DSH_PROFILE as sensitive"]',
        )!
        .click(),
    );
    await type('input[aria-label="Environment variable value 1"]', "work");
    await click("Add provider");

    expect(settingsHooks.useMutation).toHaveBeenCalledWith(remoteEnvironmentId);
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_deepseek_harness",
      instance: {
        driver: "acpRegistry",
        enabled: true,
        displayName: "Deepseek Harness",
        config: { source: "local", commandPath: "dsh", commandArgs },
        environment: [
          expect.objectContaining({ name: "DSH_PROFILE", value: "work", sensitive: false }),
        ],
      },
    });
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
    expect(actions.toast).toHaveBeenCalledWith({
      type: "success",
      title: "Deepseek Harness added",
    });
    expect(signInStep()).toBeNull();
  });

  it("opens on a local preset ready to add", async () => {
    setup();
    const preset = ACP_LOCAL_PRESETS[0]!;
    await using _screen = await render(
      <AddProviderInstanceDialog
        open
        environmentId={remoteEnvironmentId}
        environmentLabel="Remote device"
        preset={preset}
        onOpenChange={actions.onOpenChange}
      />,
    );
    await click("Add instance");

    expect(settingsHooks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "create",
        instance: expect.objectContaining({
          driver: "acpRegistry",
          displayName: preset.name,
          config: {
            source: "local",
            commandPath: preset.commandPath,
            commandArgs: [...preset.commandArgs],
          },
        }),
      }),
    );
  });

  it("guides a remote Windows WorkBuddy install using the native executable", async () => {
    setup();
    actions.remoteWindows = true;
    const preset = ACP_LOCAL_PRESETS.find(({ id }) => id === "workbuddy")!;
    await using screen = await render(
      <AddProviderInstanceDialog
        open
        environmentId={remoteEnvironmentId}
        environmentLabel="Remote device"
        preset={preset}
        signInAfterAdding={false}
        onOpenChange={actions.onOpenChange}
      />,
    );
    await click("Add and set up");
    await expect.element(screen.getByRole("heading", { name: "Set up WorkBuddy" })).toBeVisible();

    expect(settingsHooks.useMutation).toHaveBeenCalledWith(remoteEnvironmentId);
    expect(settingsHooks.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "create",
        instance: expect.objectContaining({
          config: {
            source: "local",
            commandPath: "~/AppData/Local/codebuddy/bin/codebuddy.exe",
            commandArgs: ["--acp"],
          },
        }),
      }),
    );
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Sign-in not verified");
    await click("Install in terminal");
    await expect
      .element(
        screen.getByText("remote-device: irm https://www.codebuddy.cn/cli/install.ps1 | iex"),
      )
      .toBeVisible();

    await click("Sign in from terminal");
    await expect
      .element(
        screen.getByText(
          "remote-device: & (Join-Path $HOME 'AppData/Local/codebuddy/bin/codebuddy.exe')",
        ),
      )
      .toBeVisible();

    const customized = "C:/Tools With Spaces/codebuddy.exe";
    await type("#local-agent-executable", customized);
    expect(settingsHooks.mutate).toHaveBeenLastCalledWith({
      operation: "upsert",
      instanceId: "acpRegistry_workbuddy",
      instance: expect.objectContaining({
        config: { source: "local", commandPath: customized, commandArgs: ["--acp"] },
      }),
    });
    await click("Sign in from terminal");
    await expect
      .element(screen.getByText("remote-device: & 'C:/Tools With Spaces/codebuddy.exe'"))
      .toBeVisible();
  });
});
