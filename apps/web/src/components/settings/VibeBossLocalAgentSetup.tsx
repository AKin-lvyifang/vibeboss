import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted, settlePromise } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { lazy, Suspense, useId, useRef, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import type { LocalAgentTerminalSession } from "./VibeBossLocalAgentTerminal";
import {
  localAgentInstallCommand,
  localAgentShellExecutable,
  type LocalAgentSetup,
} from "./localAgentSetup";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import {
  nextProviderEnvironmentWithFieldSecret,
  nextProviderEnvironmentWithFieldValue,
} from "./ProviderInstanceCard";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { SettingsRow } from "./settingsLayout";
import { VibeBossProviderSteps } from "../vibeboss/VibeBossProviderSteps";

const LocalAgentTerminal = lazy(() =>
  import("./VibeBossLocalAgentTerminal").then(({ VibeBossLocalAgentTerminal }) => ({
    default: VibeBossLocalAgentTerminal,
  })),
);

interface LocalAgentSetupProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
  readonly setup: LocalAgentSetup;
  readonly executable: string;
  readonly onExecutableChange?: ((path: string) => Promise<boolean>) | undefined;
  readonly onEnable?: (() => void) | undefined;
}

export function VibeBossLocalAgentSetup({
  environmentId,
  environmentLabel,
  instanceId,
  name,
  setup,
  executable,
  onExecutableChange,
  onEnable,
}: LocalAgentSetupProps) {
  const provider = useAtomValue(providersIgnoringCheckedAtAtom(environmentId), (providers) =>
    providers.find((candidate) => candidate.instanceId === instanceId),
  );
  const gt = useGT();
  const platform = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.platform.os,
  );
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canRefresh = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const [terminal, setTerminal] = useState<LocalAgentTerminalSession | null>(null);
  const [terminalError, setTerminalError] = useState(false);
  const [savingExecutable, setSavingExecutable] = useState(false);
  const [executableError, setExecutableError] = useState<string | null>(null);
  const savingExecutableRef = useRef(false);
  const terminalTrigger = useRef<HTMLElement | null>(null);
  const recheckButton = useRef<HTMLButtonElement | null>(null);
  const [checkState, setCheckState] = useState<"idle" | "checking" | "failed">("idle");
  const install = localAgentInstallCommand(setup, platform);
  const executableCommand = localAgentShellExecutable(executable, platform);
  const signIn =
    executableCommand && setup.signInArgs
      ? `${executableCommand} ${setup.signInArgs}`
      : executableCommand;
  const verify =
    setup.kind === "trae" && executableCommand ? `${executableCommand} login status` : null;
  const enabled = provider?.enabled !== false;
  const installed = enabled && provider?.installed === true;
  const signedIn = installed && provider?.auth.status === "authenticated";
  const windowsDeepSeek = platform === "windows" && setup.kind === "deepseek" && enabled;
  const installingStatus =
    checkState === "checking"
      ? gt`Checking installation…`
      : installed
        ? gt`CLI detected`
        : !enabled
          ? gt`Installation not checked`
          : provider?.status === "error"
            ? onExecutableChange
              ? gt`CLI not detected. Check the executable path below.`
              : gt`CLI not detected. Check the executable path in Runtime.`
            : gt`Waiting for installation check…`;
  const signInStatus = signedIn
    ? gt`Signed in`
    : installed && provider?.auth.status === "unauthenticated"
      ? gt`Sign-in required`
      : gt`Sign-in not verified`;

  function openTerminal(command: string, trigger: HTMLElement) {
    if (
      savingExecutableRef.current ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    setTerminalError(config === null);
    if (config === null) return;
    terminalTrigger.current = trigger;
    setTerminal({
      agent: name,
      command,
      ...(platform === "windows" ? { shell: "powershell.exe" as const } : {}),
      cwd: config.cwd,
      environmentId,
      keybindings: config.keybindings,
      providerInstanceId: instanceId,
    });
  }

  function closeTerminal() {
    setTerminal(null);
    const trigger = terminalTrigger.current;
    if (trigger?.isConnected) trigger.focus();
    else recheckButton.current?.focus();
  }

  function refreshAfterInstall() {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
    void refresh({ environmentId, input: { instanceId } });
  }

  async function saveExecutable(path: string) {
    if (!onExecutableChange || savingExecutableRef.current) return;
    const commandPath = path.trim();
    if (!commandPath) {
      setExecutableError(gt`Executable is required.`);
      return;
    }
    if (commandPath === executable) {
      setExecutableError(null);
      return;
    }

    savingExecutableRef.current = true;
    setSavingExecutable(true);
    setExecutableError(null);
    const saved = await settlePromise(() => onExecutableChange(commandPath));
    savingExecutableRef.current = false;
    setSavingExecutable(false);
    if (saved._tag === "Failure" || !saved.value) {
      setExecutableError(gt`Could not save the executable path. Try again.`);
    }
  }

  async function checkAgain() {
    if (
      !enabled ||
      savingExecutableRef.current ||
      checkState === "checking" ||
      !readEnvironmentScope(environmentId, AuthOrchestrationReadScope)
    )
      return;
    setCheckState("checking");
    const result = await refresh({
      environmentId,
      input: { instanceId, fresh: true, refreshModels: true },
    });
    setCheckState(
      result._tag === "Success" || isAtomCommandInterrupted(result) ? "idle" : "failed",
    );
  }

  const installRow = (
    <>
      <SettingsRow
        title={gt`Installation`}
        control={
          <LocalAgentDocs href={setup.installUrl}>
            <T>Installation guide</T>
          </LocalAgentDocs>
        }
        description={
          install === null
            ? gt`The device platform is unavailable. Use the official installation guide.`
            : setup.kind === "deepseek"
              ? gt`Run on ${{ environment: environmentLabel }} with Node.js 24.x (24.22.3 or later) or 26.13.1 or later.`
              : setup.kind === "workbuddy" && platform !== "windows"
                ? gt`Run on ${{ environment: environmentLabel }} with Node.js 18.20 or later.`
                : platform === "windows"
                  ? gt`Run in PowerShell on ${{ environment: environmentLabel }}.`
                  : gt`Run in a terminal on ${{ environment: environmentLabel }}.`
        }
        status={<span role="status">{installingStatus}</span>}
      >
        <div className="grid gap-2 py-2">
          {install ? (
            <LocalAgentCommand
              command={install}
              openLabel={gt`Install in terminal`}
              copyLabel={gt`Copy installation command`}
              canOpen={canOperateTerminal && !installed}
              onOpen={openTerminal}
            />
          ) : null}
          {platform === "windows" &&
          executable !== setup.windowsInstallPath &&
          !onExecutableChange &&
          !installed &&
          provider?.status === "error" ? (
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              <T>
                If you installed to the default location, set the executable in Runtime to{" "}
                <code>
                  <Var>{setup.windowsInstallPath}</Var>
                </code>
                .
              </T>
            </p>
          ) : null}
        </div>
      </SettingsRow>
    </>
  );
  const signInRows = (
    <>
      {onExecutableChange ? (
        <SettingsRow
          title={
            <label htmlFor="local-agent-executable">
              <T>Executable path</T>
            </label>
          }
          description={gt`Use the installed file path or a command on this device's PATH.`}
          status={
            executableError ? (
              <span role="alert" className="text-destructive">
                {executableError}
              </span>
            ) : null
          }
          control={
            <DraftInput
              id="local-agent-executable"
              size="sm"
              value={executable}
              disabled={savingExecutable}
              spellCheck={false}
              onCommit={(path) => void saveExecutable(path)}
              className="w-full @min-[32rem]/settings-row:w-64"
            />
          }
        />
      ) : null}

      {setup.apiKey ? (
        <LocalAgentApiKey
          provider={provider}
          environmentId={environmentId}
          instanceId={instanceId}
          variableName={setup.apiKey.environmentVariable}
          keysUrl={setup.apiKey.url}
        />
      ) : null}

      <SettingsRow
        title={gt`Sign-in`}
        control={
          <LocalAgentDocs href={setup.signInUrl}>
            <T>Sign-in guide</T>
          </LocalAgentDocs>
        }
        description={
          setup.kind === "deepseek"
            ? gt`Or sign in with a DeepSeek account: run this, sign in on the page it opens in a browser on ${{ environment: environmentLabel }}, then close the terminal and recheck.`
            : setup.kind === "workbuddy"
              ? gt`Choose your site in the terminal and authorize in the browser.`
              : gt`Start ${{ name }} and follow its sign-in prompts.`
        }
        status={
          provider?.setup?.canAuthenticate || (signedIn && provider?.auth.canLogout) ? null : (
            <span role="status">{signInStatus}</span>
          )
        }
      >
        <div className="grid gap-2 py-2">
          {signIn ? (
            <LocalAgentCommand
              command={signIn}
              openLabel={gt`Sign in from terminal`}
              copyLabel={gt`Copy sign-in command`}
              canOpen={canOperateTerminal && !savingExecutable}
              onOpen={openTerminal}
            />
          ) : null}
          {windowsDeepSeek && installed && !signedIn && executable === "dsh" ? (
            <p className="text-xs text-muted-foreground">
              {gt`If ${{ command: "dsh web" }} is unavailable with the desktop app, use an API key or sign in directly in the app.`}
            </p>
          ) : null}
          {verify ? (
            <LocalAgentCommand
              command={verify}
              openLabel={gt`Check sign-in in terminal`}
              copyLabel={gt`Copy sign-in status command`}
              canOpen={canOperateTerminal && !savingExecutable}
              onOpen={openTerminal}
            />
          ) : null}
        </div>
      </SettingsRow>

      {provider && (provider.setup?.canAuthenticate || (signedIn && provider.auth.canLogout)) ? (
        <ProviderAuthenticationSection
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          instanceId={instanceId}
          provider={provider}
          readOnly={false}
        />
      ) : null}

      {terminal && canOperateTerminal ? (
        <div className="px-3 pb-3 sm:px-4">
          <Suspense
            fallback={
              <p role="status">
                <T>Preparing command...</T>
              </p>
            }
          >
            <LocalAgentTerminal
              key={terminal.command}
              session={terminal}
              onCommandFinished={terminal.command === install ? refreshAfterInstall : undefined}
              onClose={closeTerminal}
            />
          </Suspense>
        </div>
      ) : null}

      <SettingsRow
        title={gt`Provider check`}
        description={
          !enabled
            ? gt`Enable the provider to check it on this device.`
            : gt`Recheck this device after installing or signing in.`
        }
        status={
          terminalError || checkState === "failed" ? (
            <span role="alert" className="text-destructive">
              {terminalError
                ? gt`Could not open the setup terminal. Reconnect this device and try again.`
                : gt`Could not check the provider. Try again.`}
            </span>
          ) : undefined
        }
        control={
          !enabled && onEnable ? (
            <Button size="sm" variant="outline" onClick={onEnable}>
              <T>Enable provider</T>
            </Button>
          ) : (
            <Button
              ref={recheckButton}
              size="sm"
              variant="outline"
              disabled={!canRefresh || !enabled || savingExecutable || checkState === "checking"}
              onClick={() => void checkAgain()}
            >
              {checkState === "checking" ? gt`Checking…` : gt`Recheck provider`}
            </Button>
          )
        }
      />
    </>
  );

  // Servers that can install this preset get the shared two-step card; others keep the terminal.
  const setupRows =
    provider?.setup?.canInstall === true ? (
      <VibeBossProviderSteps
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={instanceId}
        provider={provider}
        displayName={name}
        enabled={enabled}
        readOnly={false}
        onEnable={onEnable}
        signIn={signInRows}
      />
    ) : (
      <>
        {installRow}
        {signInRows}
      </>
    );
  return (
    <>
      {setupRows}
      {windowsDeepSeek && !installed && provider?.status === "error" ? (
        <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
          {gt`Already installed DeepSeek Harness for desktop? In the provider’s Runtime settings, set the executable to the full path of the bundled ${{ node: "node.exe" }}. Enter the full path of ${{ script: "bin.js" }}, ${{ profile: "--profile" }} and ${{ mode: "acp" }} as separate arguments in that order.`}
        </p>
      ) : null}
    </>
  );
}

function LocalAgentApiKey({
  provider,
  environmentId,
  instanceId,
  variableName,
  keysUrl,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly variableName: string;
  readonly keysUrl: string;
  readonly provider: ServerProvider | undefined;
}) {
  const gt = useGT();
  const inputId = useId();
  const instance = useEnvironmentSettings(
    environmentId,
    (settings) => settings.providerInstances[instanceId],
  );
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const sources = useSecretSources(environmentId);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const field = { name: variableName, label: gt`DeepSeek API key`, sensitive: true };
  const variable = instance?.environment?.find((candidate) => candidate.name === variableName);
  const saved = variable !== undefined;

  async function save(environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>) {
    if (!instance || saving || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) {
      return;
    }
    const { environment: _omit, ...rest } = instance;
    const next: ProviderInstanceConfig = environment.length > 0 ? { ...rest, environment } : rest;
    setSaving(true);
    const result = await persist({ operation: "upsert", instanceId, instance: next });
    setSaving(false);
    setFailed(result._tag !== "Success");
    if (result._tag !== "Success" || environment.length === 0) return;
    // Saving only writes the key; the server checks it against DeepSeek on the next probe.
    setVerifying(true);
    await refresh({ environmentId, input: { instanceId, fresh: true } });
    setVerifying(false);
  }

  const verdict = !saved || !provider?.installed ? null : provider.auth.status;

  return (
    <SettingsRow
      title={
        <label htmlFor={inputId}>
          <T>DeepSeek API key</T>
        </label>
      }
      description={
        <T>
          Saved to this provider as{" "}
          <code>
            <Var>{variableName}</Var>
          </code>
          .{" "}
          <a className="underline" href={keysUrl} target="_blank" rel="noreferrer">
            Get an API key
          </a>
        </T>
      }
      status={
        failed ? (
          <span role="alert" className="text-destructive">
            <T>Could not save the API key. Try again.</T>
          </span>
        ) : verdict === "unauthenticated" && !verifying ? (
          <span role="alert" className="text-destructive">
            <T>DeepSeek rejected this API key. Check it and save again.</T>
          </span>
        ) : (
          <span
            role="status"
            className={verdict === "authenticated" && !verifying ? "text-success-foreground" : ""}
          >
            {verifying
              ? gt`Verifying the API key…`
              : verdict === "authenticated"
                ? gt`API key verified`
                : verdict === "unknown"
                  ? gt`API key saved. Could not verify it right now; check again later.`
                  : saved
                    ? gt`API key saved`
                    : gt`API key not set`}
          </span>
        )
      }
      control={
        <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-64">
          <SecretSourceInput
            id={inputId}
            size="sm"
            className="min-w-0 flex-1"
            value={variable?.valueRedacted ? "" : (variable?.value ?? "")}
            configured={variable?.valueRedacted === true}
            disabled={!instance || !canManage || saving}
            placeholder="sk-…"
            spellCheck={false}
            aria-label={field.label}
            sources={sources}
            environmentId={environmentId}
            onCommit={(value) =>
              void save(nextProviderEnvironmentWithFieldValue(instance?.environment, field, value))
            }
            onSecretChange={(secret) =>
              void save(
                nextProviderEnvironmentWithFieldSecret(instance?.environment, field, secret),
              )
            }
          />
          {saved && canManage ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-destructive"
              disabled={saving}
              onClick={() =>
                void save(
                  (instance?.environment ?? []).filter(
                    (candidate) => candidate.name !== variableName,
                  ),
                )
              }
              aria-label={gt`Clear DeepSeek API key`}
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

function LocalAgentCommand({
  command,
  copyLabel,
  openLabel,
  canOpen,
  onOpen,
}: {
  readonly command: string;
  readonly copyLabel: string;
  readonly openLabel: string;
  readonly canOpen: boolean;
  readonly onOpen: (command: string, trigger: HTMLElement) => void;
}) {
  const gt = useGT();
  const [copyFailed, setCopyFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => setCopyFailed(false),
    onError: () => setCopyFailed(true),
  });

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <code className="block min-w-0 flex-[1_1_14rem] rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-all whitespace-pre-wrap">
          {command}
        </code>
        <div className="flex flex-wrap items-center gap-2">
          {canOpen ? (
            <Button
              size="sm"
              variant="outline"
              onClick={(event) => onOpen(command, event.currentTarget)}
            >
              {openLabel}
            </Button>
          ) : null}
          <Button
            aria-label={copyLabel}
            size="sm"
            variant="ghost-muted"
            onClick={() => copyToClipboard(command)}
          >
            {isCopied ? gt`Copied` : gt`Copy command`}
          </Button>
        </div>
      </div>
      {copyFailed ? (
        <p role="alert" className="text-xs text-destructive">
          <T>Could not copy the command. Select it and copy it manually.</T>
        </p>
      ) : null}
    </>
  );
}

function LocalAgentDocs({
  href,
  children,
}: {
  readonly href: string;
  readonly children: ReactNode;
}) {
  return (
    <div>
      <Button
        size="xs"
        variant="ghost-muted"
        render={<a href={href} target="_blank" rel="noreferrer" />}
      >
        {children}
      </Button>
    </div>
  );
}
