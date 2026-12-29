import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { VibeBossTodayLogin } from "@t3tools/contracts/vibebossToday";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, DownloadIcon, LaptopIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { ProviderAuthenticationSection } from "../settings/ProviderAuthenticationSection";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { deepSeekInstallHint, installProblemText } from "./VibeBossInstallCopy";
import { DoubaoAccountRow } from "./DoubaoAccountRow";
import { TodayLoginDialog } from "./TodayLoginDialog";

interface ProviderStepsProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider | undefined;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly readOnly: boolean;
  readonly onEnable?: (() => void) | undefined;
  readonly binaryPath?: string | undefined;
  /** Doubao Work installs and signs in through its own QR login, not provider setup. */
  readonly doubao?: boolean;
  readonly deepseek?: boolean;
  /** Replaces step 2, for agents that sign in through their own terminal flow. */
  readonly signIn?: ReactNode;
  readonly signInTitle?: string | undefined;
}

/**
 * Settings › Providers for agents VibeBoss can install: ① install on this computer, ② sign in or
 * add an API key. Sign-in reuses the provider's own section, so every method it offers stays.
 */
export function VibeBossProviderSteps(props: ProviderStepsProps) {
  const gt = useGT();
  const installed = props.provider?.installed === true;
  return (
    <section
      aria-label={gt`${{ name: props.displayName }} setup`}
      className="divide-y divide-border/50 text-xs"
    >
      <div className="flex items-center justify-between gap-3 px-3 py-2.5 sm:px-4">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <LaptopIcon className="size-3.5 shrink-0" />
          <span className="truncate">{props.environmentLabel}</span>
        </span>
        {!props.enabled && !props.readOnly && props.onEnable ? (
          <Button size="sm" variant="outline" onClick={props.onEnable}>
            {gt`Enable ${{ name: props.displayName }}`}
          </Button>
        ) : null}
      </div>
      <SetupStep
        index={0}
        done={installed}
        title={gt`Install on this computer`}
        body={
          props.doubao ? (
            <DoubaoInstall {...props} installed={installed} />
          ) : (
            <VibeBossInstallControl {...props} installed={installed} />
          )
        }
      />
      <SetupStep
        index={1}
        done={installed && props.provider?.auth.status === "authenticated"}
        locked={!installed}
        title={props.signInTitle ?? gt`Sign in or add an API key`}
        body={
          !installed || props.provider === undefined ? (
            <p className="px-3 text-muted-foreground sm:px-4">
              <T>Install it first, then sign in here.</T>
            </p>
          ) : props.signIn ? (
            props.signIn
          ) : props.doubao ? (
            <DoubaoAccountRow
              environmentId={props.environmentId}
              environmentLabel={props.environmentLabel}
            />
          ) : (
            <ProviderAuthenticationSection
              environmentId={props.environmentId}
              environmentLabel={props.environmentLabel}
              instanceId={props.instanceId}
              provider={props.provider}
              readOnly={props.readOnly}
            />
          )
        }
      />
    </section>
  );
}

function SetupStep(props: {
  readonly index: number;
  readonly done: boolean;
  readonly locked?: boolean;
  readonly title: string;
  readonly body: ReactNode;
}) {
  return (
    <div className={cn("flex gap-3 px-3 py-3 sm:px-4", props.locked && "opacity-60")}>
      <span
        className={cn(
          "mt-px flex size-5 shrink-0 items-center justify-center rounded-full border text-2xs tabular-nums",
          props.done ? "border-success bg-success text-white" : "text-muted-foreground",
        )}
      >
        {props.done ? <CheckIcon className="size-3" /> : props.index + 1}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <h4 className="text-sm font-medium text-foreground">{props.title}</h4>
        {/* Nested sign-in rows bring their own padding; the step owns the spacing. */}
        <div className="-mx-3 sm:-mx-4">{props.body}</div>
      </div>
    </div>
  );
}

type InstallFailureReason = NonNullable<ProviderInstallState["failureReason"]>;

function installFailureText(
  reason: InstallFailureReason | undefined,
  message: string | null,
  gt: ReturnType<typeof useGT>,
) {
  switch (reason) {
    case "network_timeout":
      return gt`The download timed out. Check the network or proxy, then try again.`;
    case "missing_node_or_npm":
      return gt`This computer needs Node.js (with npm) first. Install Node.js, then try again.`;
    case "permission_denied":
      return gt`The installer was not allowed to write its files. Check the folder permissions, then try again.`;
    case "other":
      return gt`The installation did not finish. Try again, or open the log below.`;
    default:
      return message ?? gt`The installation did not finish.`;
  }
}

/**
 * Install, progress, cancel and retry for any provider that reports `setup.canInstall`.
 * `autoStart` starts it once as soon as the server can install, for the guide's one-click install.
 */
function VibeBossInstallControl(
  props: Pick<
    ProviderStepsProps,
    | "environmentId"
    | "environmentLabel"
    | "instanceId"
    | "provider"
    | "displayName"
    | "readOnly"
    | "deepseek"
  > & {
    readonly installed: boolean;
    readonly binaryPath?: string | undefined;
    readonly autoStart?: boolean;
    readonly onAutoStarted?: () => void;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const name = props.displayName;
  const target = { environmentId: props.environmentId, input: { instanceId: props.instanceId } };
  const installQuery = useEnvironmentQuery(serverEnvironment.providerInstallState(target), m);
  const installation = installQuery.data;
  const commandOptions = { reportFailure: false, reportDefect: false };
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, commandOptions);
  const cancelInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, commandOptions);
  const removeInstall = useAtomCommand(
    serverEnvironment.removeProviderInstallation,
    commandOptions,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active =
    installation?.phase === "downloading" ||
    installation?.phase === "extracting" ||
    installation?.phase === "verifying";
  const failed = installation?.phase === "failed" || installation?.phase === "cancelled";
  const autoStartRef = useRef(false);
  const customBinary = Boolean(props.binaryPath?.trim());
  const canInstall = props.provider?.setup?.canInstall === true && !customBinary;
  const version = props.provider?.installedVersion ?? props.provider?.version ?? null;

  const run = async (request: () => ReturnType<typeof startInstall>) => {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await request();
    setPending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (installProblemText(failure, gt) ?? thrownErrorMessage(failure, m) ?? failure.message)
          : gt`Provider setup failed. Try again.`,
      );
    }
  };

  const canAutoStart =
    props.autoStart === true &&
    !props.installed &&
    !props.readOnly &&
    canInstall &&
    installation !== undefined &&
    !active;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server reports canInstall only after it probes the new instance; start once it does
  useEffect(() => {
    if (!canAutoStart || autoStartRef.current) return;
    autoStartRef.current = true;
    props.onAutoStarted?.();
    void run(() => startInstall(target));
  });

  const removeRuntime = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Remove the downloaded ${{ name }} runtime from ${{ environment: props.environmentLabel }}? Sign-in and thread history are kept.`,
    );
    if (confirmed) await run(() => removeInstall(target));
  };

  if (props.installed) {
    return (
      <div className="flex items-center justify-between gap-3 px-3 sm:px-4">
        <p className="text-success-foreground">
          {version ? gt`${{ name }} ${{ version }} is installed.` : gt`${{ name }} is installed.`}
        </p>
        {installation?.canRemove && !props.readOnly ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Remove downloaded runtime`}
            disabled={pending}
            onClick={() => void removeRuntime()}
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        ) : null}
      </div>
    );
  }

  const status = props.readOnly
    ? gt`This connection cannot install agents. Ask the computer's owner, or install it there.`
    : props.provider?.setup === undefined
      ? gt`Update this environment to manage ${{ name }}.`
      : customBinary
        ? gt`The configured ${{ name }} binary is unavailable.`
        : !canInstall
          ? gt`Automatic installation unavailable. Set a binary path or use another environment.`
          : active
            ? installation.phase === "downloading"
              ? props.deepseek
                ? deepSeekInstallHint(gt)
                : gt`Downloading ${{ name }}…`
              : installation.phase === "extracting"
                ? gt`Extracting ${{ name }}…`
                : gt`Checking ${{ name }}…`
            : installation?.phase === "cancelled"
              ? gt`Installation cancelled.`
              : failed
                ? (installProblemText(installation, gt) ??
                  installFailureText(installation.failureReason, installation.message, gt))
                : gt`VibeBoss downloads and installs ${{ name }} for you.`;

  return (
    <div className="space-y-2 px-3 sm:px-4">
      <p
        role="status"
        className={cn(
          "[overflow-wrap:anywhere]",
          failed ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {active ? <Spinner className="me-1.5 inline size-3" /> : null}
        {status}
      </p>
      {active &&
      installation.phase === "downloading" &&
      installation.totalBytes !== null &&
      installation.totalBytes > 0 ? (
        <progress
          aria-label={gt`${{ name }} download`}
          className="block h-1 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
          value={installation.downloadedBytes}
          max={installation.totalBytes}
        />
      ) : null}
      {installation?.phase === "failed" && installation.logTail ? (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer select-none">
            <T>Show installer log</T>
          </summary>
          <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-2xs whitespace-pre-wrap [overflow-wrap:anywhere]">
            {installation.logTail}
          </pre>
        </details>
      ) : null}
      {/* A start that raced a running install is moot while the progress shows. */}
      {error && !active ? (
        <p role="alert" className="text-destructive [overflow-wrap:anywhere]">
          {error}
        </p>
      ) : null}
      {props.readOnly || !canInstall ? null : active && installation.operationId ? (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            const operationId = installation.operationId;
            if (operationId) {
              void run(() =>
                cancelInstall({
                  environmentId: props.environmentId,
                  input: { instanceId: props.instanceId, operationId },
                }),
              );
            }
          }}
        >
          <T>Cancel installation</T>
        </Button>
      ) : active ? null : (
        <Button
          size="sm"
          disabled={pending || installation === undefined}
          onClick={() => void run(() => startInstall(target))}
        >
          {failed ? <RotateCcwIcon /> : <DownloadIcon />}
          {failed ? gt`Retry installation` : gt`Install ${{ name }}`}
        </Button>
      )}
    </div>
  );
}

/** Doubao Work installs without npm: its QR sign-in downloads it first, then shows the code. */
function DoubaoInstall(props: ProviderStepsProps & { readonly installed: boolean }) {
  const gt = useGT();
  const start = useAtomCommand(vibeBossEnvironment.startTodayLogin);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [login, setLogin] = useState<VibeBossTodayLogin | null>(null);
  const [pending, setPending] = useState(false);
  const name = props.displayName;
  if (props.installed) {
    return <p className="px-3 text-success-foreground sm:px-4">{gt`${{ name }} is installed.`}</p>;
  }
  return (
    <div className="space-y-2 px-3 sm:px-4">
      <p className="text-muted-foreground">
        {props.readOnly
          ? gt`This connection cannot install agents. Ask the computer's owner, or install it there.`
          : gt`VibeBoss installs it for you, about 50 MB. The sign-in code shows up next.`}
      </p>
      {props.readOnly ? null : (
        <Button
          size="sm"
          disabled={pending}
          onClick={async () => {
            setPending(true);
            const result = await start({
              environmentId: props.environmentId,
              input: { install: true },
            });
            setPending(false);
            if (result._tag === "Success") setLogin(result.value);
          }}
        >
          <DownloadIcon />
          {gt`Install ${{ name }}`}
        </Button>
      )}
      {login !== null ? (
        <TodayLoginDialog
          environmentId={props.environmentId}
          initial={login}
          onClose={() => {
            setLogin(null);
            void refreshProviders({
              environmentId: props.environmentId,
              input: { instanceId: props.instanceId },
            });
          }}
          onSignedIn={() => undefined}
        />
      ) : null}
    </div>
  );
}
