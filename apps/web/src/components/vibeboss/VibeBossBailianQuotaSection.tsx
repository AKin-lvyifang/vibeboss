import type { EnvironmentId, VibeBossBailianUsageSnapshot } from "@t3tools/contracts";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, CircleAlertIcon, CopyIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import bailianIcon from "~/assets/vibeboss-bailian.png";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { UsageLedgerRow, UsageLedgerTable } from "../usage/UsageLimitLedger";
import {
  bailianDisplayPercent,
  bailianQuotaWindow,
  formatBailianRemainingPercent,
  formatBailianUsedPercent,
} from "./bailianQuota.logic";

const AUTH_LOGIN_COMMAND = "bl auth login --oauth";
const DIAGNOSE_COMMAND = "bl usage token-plan";
const INSTALL_COMMAND = "npm install -g bailian-cli";
const PLAN = "Token Plan";

export interface BailianQuotaEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface BailianQuotaRefreshSignal {
  readonly sequence: number;
  readonly fresh: boolean;
}

function Command({
  command,
  step,
  action,
}: {
  readonly command: string;
  readonly step?: string;
  readonly action?: string;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Please copy manually` }),
  });
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2",
        step && "@max-[26rem]/ledger:flex-nowrap",
      )}
    >
      {step && <span className="shrink-0">{step}</span>}
      <code dir="ltr" className="min-w-0 select-text text-foreground [overflow-wrap:anywhere]">
        {command}
      </code>
      <div className={cn(step && "@max-[26rem]/ledger:ms-auto")}>
        <Button
          variant="ghost-muted"
          size="sm"
          aria-label={isCopied ? gt`Copied` : action}
          onClick={() => copyToClipboard(command)}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
          <span className={cn(step && "@max-[26rem]/ledger:sr-only")}>
            {isCopied ? gt`Copied` : gt`Copy command`}
          </span>
        </Button>
      </div>
    </div>
  );
}

function BailianStatus({
  snapshot,
  machine,
}: {
  readonly snapshot: VibeBossBailianUsageSnapshot | null;
  readonly machine?: string | undefined;
}) {
  const gt = useGT();
  const reason = snapshot?.errorCode;
  const status = snapshot?.status;
  const message = () => {
    if (snapshot === null)
      return gt`Bailian quota isn't available from this server. Update the server or check the connection, then refresh.`;
    switch (status) {
      case "not_installed":
        return (
          <>
            <strong>{gt`bl is not installed.`}</strong>{" "}
            {machine
              ? gt`Run these commands in order in the terminal on ${{ machine }}, then refresh.`
              : gt`Run these commands in order in this computer’s terminal, then refresh.`}
            <Command
              step={gt`1. Install`}
              command={INSTALL_COMMAND}
              action={gt`Copy install command`}
            />
            <Command
              step={gt`2. Sign in`}
              command={AUTH_LOGIN_COMMAND}
              action={gt`Copy sign-in command`}
            />
          </>
        );
      case "not_authenticated":
        return (
          <>
            <strong>{gt`Not signed in to Bailian.`}</strong>{" "}
            {machine
              ? gt`Run this command in the terminal on ${{ machine }}. Refresh after signing in.`
              : gt`Run this command in this computer’s terminal. Refresh after signing in.`}
            <Command command={AUTH_LOGIN_COMMAND} />
          </>
        );
      case "timeout":
        return (
          <>
            <strong>{gt`The query timed out.`}</strong> {gt`Try refreshing later.`}
          </>
        );
      case "failed":
        if (reason === "network_error")
          return gt`Could not reach the Alibaba Cloud Bailian service. Check your network connection, then refresh.`;
        if (reason === "node_unavailable")
          return gt`The local bl launcher needs Node.js, but no Node executable was found. Check your Node.js installation, then refresh.`;
        if (reason === "unsupported_shim")
          return gt`The installed bl launcher is not a standard npm shim. Reinstall the official bailian-cli package, then refresh.`;
        return (
          <>
            <strong>{gt`Could not read quota.`}</strong>{" "}
            {gt`Check your network and bl credential file permissions, or run this command in a terminal to diagnose the issue.`}
            <Command command={DIAGNOSE_COMMAND} />
          </>
        );
      default:
        return (
          <>
            <strong>{gt`No quota data yet.`}</strong>{" "}
            {gt`Check that Token Plan is active in the Alibaba Cloud Bailian console.`}
          </>
        );
    }
  };
  return (
    <div role="status" className="flex min-w-0 gap-1.5 text-xs leading-5 text-muted-foreground">
      <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 [overflow-wrap:anywhere] [&_strong]:font-medium [&_strong]:text-foreground">
        {message()}
      </div>
    </div>
  );
}

function BailianQuotaRow({
  environmentId,
  machine,
  now,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine?: string | undefined;
  readonly now: number;
  readonly refresh?: BailianQuotaRefreshSignal | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const request = useAtomCommand(vibeBossEnvironment.bailianUsageGet, {
    reportFailure: false,
    reportDefect: false,
  });
  const [result, setResult] = useState<{
    readonly sequence: number;
    readonly snapshot: VibeBossBailianUsageSnapshot | null;
  }>();
  const sequence = refresh?.sequence ?? 0;
  const initialSequence = useRef(sequence);
  const fresh = refresh?.fresh === true;
  const load = useEffectEvent(request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- query the local CLI only on mount and top-bar refresh, cancel on opt-out
  useEffect(() => {
    const controller = new AbortController();
    void load(
      { environmentId, input: { fresh: sequence !== initialSequence.current && fresh } },
      { signal: controller.signal },
    ).then((response) => {
      if (!controller.signal.aborted)
        setResult({ sequence, snapshot: response._tag === "Success" ? response.value : null });
    });
    return () => controller.abort();
  }, [environmentId, sequence, fresh]);

  const snapshot = result?.sequence === sequence ? result.snapshot : undefined;
  const window = snapshot ? bailianQuotaWindow(snapshot) : undefined;
  const reset = window && formatResetsIn(window, now, m);
  const percent = window && bailianDisplayPercent(window.usedPercent, showUsed);
  return (
    <UsageLedgerRow>
      <div
        role="rowheader"
        className="grid min-w-0 gap-1 text-xs text-muted-foreground [overflow-wrap:anywhere]"
      >
        <span className="text-sm font-medium text-foreground">{PLAN}</span>
        {machine && <bdi>{machine}</bdi>}
      </div>
      <div role="cell" className="grid min-w-0 gap-1.5 text-xs tabular-nums">
        {window ? (
          <>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-muted-foreground @2xl/ledger:hidden">{gt`Monthly`}</span>
              <span className="text-sm font-medium">
                {showUsed
                  ? gt`${{ used: formatBailianUsedPercent(window.usedPercent) }}% used`
                  : gt`${{ remaining: formatBailianRemainingPercent(window.usedPercent) }}% left`}
              </span>
              {reset && <span className="ms-auto text-end text-muted-foreground">{reset}</span>}
            </div>
            <div
              role="progressbar"
              aria-label={gt`Monthly Token Plan quota`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="relative h-1 rounded-sm bg-foreground/15"
            >
              <div
                className="absolute inset-y-0 start-0 rounded-sm bg-foreground/70"
                style={{ width: `${percent}%` }}
              />
            </div>
          </>
        ) : snapshot === undefined ? (
          <div role="status" className="flex items-center gap-1.5 text-muted-foreground">
            <Spinner size="sm" aria-hidden />
            {gt`Checking quota…`}
          </div>
        ) : (
          <BailianStatus snapshot={snapshot} machine={machine} />
        )}
      </div>
    </UsageLedgerRow>
  );
}

export function VibeBossBailianQuotaSection({
  now,
  environments,
  refresh,
  showMachine,
}: {
  readonly now: number;
  readonly environments: readonly BailianQuotaEnvironment[];
  readonly showMachine: boolean;
  readonly refresh?: BailianQuotaRefreshSignal | undefined;
}) {
  const gt = useGT();
  if (environments.length === 0) return null;
  return (
    <UsageLedgerTable
      label={gt`Alibaba Cloud Bailian`}
      icon={<img src={bailianIcon} alt="" className="size-5 shrink-0" />}
      columns={[{ key: "monthly", label: gt`Monthly` }]}
    >
      {environments.map(({ environmentId, label }) => (
        <BailianQuotaRow
          key={environmentId}
          environmentId={environmentId}
          machine={showMachine ? label : undefined}
          now={now}
          refresh={refresh}
        />
      ))}
    </UsageLedgerTable>
  );
}
