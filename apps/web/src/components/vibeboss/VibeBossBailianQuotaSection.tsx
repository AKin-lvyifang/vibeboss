import {
  type EnvironmentId,
  AuthOrchestrationReadScope,
  type VibeBossBailianUsageSnapshot,
} from "@t3tools/contracts";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { Switch } from "../ui/switch";
import {
  bailianDisplayPercent,
  bailianQuotaWindow,
  formatBailianRemainingPercent,
  formatBailianUsedPercent,
} from "./bailianQuota.logic";
import {
  readBailianQuotaPreferences,
  saveBailianQuotaPreferences,
} from "./bailianQuotaPreferences";

const AUTH_LOGIN_COMMAND = "bl auth login --oauth";
const DIAGNOSE_COMMAND = "bl usage token-plan";

export interface BailianQuotaEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface BailianQuotaRefreshSignal {
  readonly sequence: number;
  readonly fresh: boolean;
}

type CardState =
  | { readonly kind: "loading" }
  | { readonly kind: "snapshot"; readonly snapshot: VibeBossBailianUsageSnapshot }
  | { readonly kind: "unavailable" };

function BailianQuotaStatusMessage({
  snapshot,
}: {
  readonly snapshot: VibeBossBailianUsageSnapshot;
}) {
  const gt = useGT();
  switch (snapshot.status) {
    case "no_data":
      return (
        <p className="text-xs break-words text-muted-foreground">
          {gt`No Token Plan quota data was reported. Check your Token Plan in the Alibaba Cloud Bailian console.`}
        </p>
      );
    case "not_installed":
      return (
        <div className="space-y-1 text-xs break-words text-muted-foreground">
          <p>{gt`The official Alibaba Cloud bailian-cli is not installed on this machine.`}</p>
          <p>
            {gt`Install the official bailian-cli package, then run ${{ command: AUTH_LOGIN_COMMAND }} in a terminal.`}
          </p>
        </div>
      );
    case "not_authenticated":
      return (
        <p className="text-xs break-words text-muted-foreground">
          {gt`Not signed in to Alibaba Cloud Bailian on this machine. Run ${{ command: AUTH_LOGIN_COMMAND }} in a terminal, then refresh.`}
        </p>
      );
    case "timeout":
      return (
        <p className="text-xs break-words text-muted-foreground">
          {gt`The local bl CLI timed out. Try refreshing again.`}
        </p>
      );
    case "failed":
      if (snapshot.errorCode === "network_error") {
        return (
          <p className="text-xs break-words text-muted-foreground">
            {gt`Could not reach the Alibaba Cloud Bailian service. Check your network connection, then refresh.`}
          </p>
        );
      }
      if (snapshot.errorCode === "node_unavailable") {
        return (
          <p className="text-xs break-words text-muted-foreground">
            {gt`The local bl launcher needs Node.js, but no Node executable was found. Check your Node.js installation, then refresh.`}
          </p>
        );
      }
      if (snapshot.errorCode === "unsupported_shim") {
        return (
          <p className="text-xs break-words text-muted-foreground">
            {gt`The installed bl launcher is not a standard npm shim. Reinstall the official bailian-cli package, then refresh.`}
          </p>
        );
      }
      return (
        <div className="space-y-1 text-xs break-words text-muted-foreground">
          <p>{gt`Could not read Token Plan quota.`}</p>
          <p>
            {gt`Check your network connection and the local bl credential file permissions, or run ${{ command: DIAGNOSE_COMMAND }} in a terminal to diagnose.`}
          </p>
        </div>
      );
    case "ok":
      return null;
  }
}

function BailianQuotaEnvironmentCard({
  environmentId,
  label,
  showEnvironmentLabel,
  now,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly showEnvironmentLabel: boolean;
  readonly now: number;
  readonly refresh?: BailianQuotaRefreshSignal | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const requestBailianUsage = useAtomCommand(vibeBossEnvironment.bailianUsageGet, {
    reportFailure: false,
    reportDefect: false,
  });
  const [state, setState] = useState<CardState>({ kind: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const requestSequence = useRef(0);
  const loadedRefreshSequence = useRef<number | undefined>(undefined);
  const refreshSequence = refresh?.sequence ?? 0;
  const refreshFresh = refresh?.fresh === true;

  const requestSnapshot = async (fresh: boolean) => {
    const sequence = requestSequence.current + 1;
    requestSequence.current = sequence;
    const result = await requestBailianUsage({
      environmentId,
      input: { fresh },
    });
    if (requestSequence.current !== sequence) return;
    if (result._tag === "Success") {
      setState({ kind: "snapshot", snapshot: result.value });
    } else {
      setState({ kind: "unavailable" });
    }
  };

  const loadOnRefresh = useEffectEvent((fresh: boolean) => {
    void requestSnapshot(fresh);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the opt-in quota when the card mounts or the usage page refreshes
  useEffect(() => {
    if (refreshSequence < 0) return;
    const initialLoad = loadedRefreshSequence.current === undefined;
    loadedRefreshSequence.current = refreshSequence;
    loadOnRefresh(initialLoad ? false : refreshFresh);
  }, [refreshSequence, refreshFresh]);

  const refreshManual = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await requestSnapshot(true);
    } finally {
      setRefreshing(false);
    }
  };

  const snapshot = state.kind === "snapshot" ? state.snapshot : undefined;
  const okSnapshot =
    snapshot !== undefined && snapshot.status === "ok" && snapshot.usedPercent !== undefined
      ? snapshot
      : undefined;
  const window = okSnapshot === undefined ? undefined : bailianQuotaWindow(okSnapshot);
  const usedPercent = okSnapshot?.usedPercent ?? 0;
  const usedText = formatBailianUsedPercent(usedPercent);
  const remainingText = formatBailianRemainingPercent(usedPercent);
  const progressPercent = Math.max(0, Math.min(100, bailianDisplayPercent(usedPercent, showUsed)));
  const resetsIn = window === undefined ? null : formatResetsIn(window, now, m);
  const formattedResetsAt =
    okSnapshot?.resetsAt === undefined
      ? null
      : formatUpcomingTimestamp(okSnapshot.resetsAt, timestampFormat, now, undefined, m);
  const resetsAt =
    formattedResetsAt !== null && formattedResetsAt.length > 0 ? formattedResetsAt : null;

  return (
    <div
      role="group"
      aria-label={label}
      className="min-w-0 space-y-2 border-t border-border/70 pt-3"
    >
      {showEnvironmentLabel ? <h3 className="text-sm font-medium break-words">{label}</h3> : null}
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1 space-y-1.5">
          {okSnapshot !== undefined ? (
            <>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-sm font-medium">{gt`Monthly quota`}</span>
                <span className="ms-auto shrink-0 text-sm font-medium tabular-nums">
                  {showUsed
                    ? gt`${{ percent: usedText }}% used`
                    : gt`${{ percent: remainingText }}% left`}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={gt`Monthly Token Plan quota`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPercent}
                className="relative h-1 rounded-sm bg-foreground/15"
              >
                <div
                  className="absolute inset-y-0 start-0 rounded-sm bg-foreground/70"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              {resetsAt !== null || resetsIn !== null ? (
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                  {resetsAt !== null ? <span>{gt`Resets ${{ at: resetsAt }}`}</span> : null}
                  {resetsIn !== null ? <span>{resetsIn}</span> : null}
                </div>
              ) : null}
            </>
          ) : state.kind === "loading" ? (
            <p role="status" className="text-xs break-words text-muted-foreground">
              {gt`Checking Token Plan quota…`}
            </p>
          ) : state.kind === "snapshot" ? (
            <BailianQuotaStatusMessage snapshot={state.snapshot} />
          ) : (
            <p className="text-xs break-words text-muted-foreground">
              {gt`Bailian quota isn't available from this server. Update the server or check the connection, then refresh.`}
            </p>
          )}
        </div>
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={gt`Refresh Alibaba Cloud Bailian quota`}
          disabled={refreshing}
          onClick={() => void refreshManual()}
        >
          <RefreshIcon refreshing={refreshing} size="sm" />
        </Button>
      </div>
    </div>
  );
}

function BailianQuotaEnvironmentGate({
  environment,
  showEnvironmentLabel,
  now,
  refresh,
}: {
  readonly environment: BailianQuotaEnvironment;
  readonly showEnvironmentLabel: boolean;
  readonly now: number;
  readonly refresh?: BailianQuotaRefreshSignal | undefined;
}) {
  const canRead = useEnvironmentScope(environment.environmentId, AuthOrchestrationReadScope);
  if (!canRead) return null;
  return (
    <BailianQuotaEnvironmentCard
      environmentId={environment.environmentId}
      label={environment.label}
      showEnvironmentLabel={showEnvironmentLabel}
      now={now}
      refresh={refresh}
    />
  );
}

export function VibeBossBailianQuotaSection({
  now,
  environments,
  refresh,
  onEnabledChange,
}: {
  readonly now: number;
  readonly environments: readonly BailianQuotaEnvironment[];
  readonly refresh?: BailianQuotaRefreshSignal | undefined;
  readonly onEnabledChange?: ((enabled: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [enabled, setEnabled] = useState(() => readBailianQuotaPreferences().enabled);

  const updateEnabled = (next: boolean) => {
    setEnabled(next);
    saveBailianQuotaPreferences({ enabled: next });
    onEnabledChange?.(next);
  };

  return (
    <section aria-label={gt`Alibaba Cloud Bailian Token Plan`} className="min-w-0 space-y-3">
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2 border-t border-border/70 pt-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-base font-semibold break-words">
            {gt`Alibaba Cloud Bailian Token Plan`}
          </h2>
          <p className="text-xs break-words text-muted-foreground">
            {gt`Optional. Shows your Token Plan quota by reading the local bl CLI sign-in without changing it.`}
          </p>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => updateEnabled(Boolean(checked))}
          aria-label={gt`Show Alibaba Cloud Bailian Token Plan quota`}
        />
      </div>
      {enabled ? (
        <div className="min-w-0 space-y-3">
          {environments.map((environment) => (
            <BailianQuotaEnvironmentGate
              key={environment.environmentId}
              environment={environment}
              showEnvironmentLabel={environments.length > 1}
              now={now}
              refresh={refresh}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
