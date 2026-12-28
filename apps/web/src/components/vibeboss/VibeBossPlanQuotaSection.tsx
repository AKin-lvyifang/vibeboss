import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  planAgentName,
  type VibeBossPlanAgent,
  type VibeBossPlanUsageSnapshot,
} from "@t3tools/contracts/vibebossPlanUsage";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { CheckIcon, CircleAlertIcon, CopyIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import bailianIcon from "~/assets/vibeboss-bailian.png";
import volcengineIcon from "~/assets/vibeboss-volcengine.svg";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useSaveUsageAccess, type UsageAccessPrompt } from "../usage/UsageAccessDialog";
import { UsageLedgerRow, UsageLedgerTable } from "../usage/UsageLimitLedger";
import {
  bailianDisplayPercent,
  bailianQuotaWindow,
  formatBailianRemainingPercent,
  formatBailianUsedPercent,
} from "./bailianQuota.logic";
import {
  AUTH_LOGIN_COMMAND,
  INSTALL_COMMAND,
  useBailianSetup,
  VibeBossBailianSetup,
} from "./VibeBossBailianSetup";

const DIAGNOSE_COMMAND = "bl usage token-plan";
const PLAN = "Token Plan";
const ARK_PLAN = "Coding Plan";

interface CliQuotaEnvironment {
  readonly source?: "ark";
  readonly onAllow?: (() => void) | undefined;
  readonly supported: boolean;
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface PlanQuotaRefreshSignal {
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
  setup,
}: {
  readonly snapshot: VibeBossPlanUsageSnapshot | null;
  readonly machine?: string | undefined;
  readonly setup: ReturnType<typeof useBailianSetup>;
}) {
  const gt = useGT();
  const { canOperate } = setup;
  const reason = snapshot?.errorCode;
  const status = snapshot?.status;
  const message = () => {
    if (snapshot === null)
      return gt`Bailian quota isn't available from this server. Update the server or check the connection, then refresh.`;
    switch (status) {
      case "not_installed":
        return (
          <>
            {!canOperate && <strong>{gt`bl is not installed.`} </strong>}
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
            {!canOperate && <strong>{gt`Not signed in to Bailian.`} </strong>}
            {machine
              ? gt`Run this command in the terminal on ${{ machine }}. Refresh after signing in.`
              : gt`Run this command in this computer’s terminal. Refresh after signing in.`}
            <Command key={status} command={AUTH_LOGIN_COMMAND} />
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
  if (canOperate && (status === "not_installed" || status === "not_authenticated")) {
    return (
      <VibeBossBailianSetup
        triggerRef={setup.trigger}
        disabled={setup.terminal !== null}
        onStart={setup.start}
        install={status === "not_installed"}
      >
        {message()}
      </VibeBossBailianSetup>
    );
  }
  return (
    <div role="status" className="flex min-w-0 gap-1.5 text-xs leading-5 text-muted-foreground">
      <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 [overflow-wrap:anywhere] [&_strong]:font-medium [&_strong]:text-foreground">
        {message()}
      </div>
    </div>
  );
}

function ArkStatus({
  snapshot,
  machine,
  supported,
}: {
  readonly snapshot: Snapshot;
  readonly machine: string | undefined;
  readonly supported: boolean;
}) {
  const gt = useGT();
  if (!supported) return gt`Update VibeBoss on this computer to check subscription limits.`;
  switch (snapshot?.status) {
    case "not_authenticated":
    case "expired":
      return (
        <>
          {snapshot.status === "expired" ? gt`Ark sign-in expired.` : gt`Not signed in to Ark.`}{" "}
          {machine
            ? gt`Run this command in the terminal on ${{ machine }}. Refresh after signing in.`
            : gt`Run this command in this computer’s terminal. Refresh after signing in.`}
          <Command command="arkcli auth login volc-sso" action={gt`Copy sign-in command`} />
        </>
      );
    case "no_data":
      return gt`No active Coding Plan found. Check your subscription in the Ark console, then refresh.`;
    case "timeout":
      return gt`The quota query timed out. Try refreshing later.`;
    case "invalid_data":
      return gt`Could not read the Ark quota response. Try refreshing later.`;
    case "update_cli":
      return gt`This version of arkcli cannot check Coding Plan usage. Update arkcli, then refresh.`;
    default:
      return gt`Could not query Ark. Check your connection and arkcli installation, then refresh.`;
  }
}

interface PlanAgentRow extends UsageAccessPrompt {
  readonly name: string;
  readonly plan: VibeBossPlanAgent;
  readonly supported: boolean;
  readonly allowed: boolean;
  readonly canManage: boolean;
}

type Row = PlanAgentRow | CliQuotaEnvironment;
type Snapshot = VibeBossPlanUsageSnapshot | null;
type Refresh = PlanQuotaRefreshSignal | undefined;
const keyOf = (row: Row) =>
  JSON.stringify([row.environmentId, "instanceId" in row ? row.instanceId : null]);

function PlanStatus({
  snapshot,
  agent,
}: {
  readonly snapshot: Snapshot;
  readonly agent: PlanAgentRow;
}) {
  const gt = useGT();
  const name = planAgentName(agent.plan);
  if (!agent.supported) return gt`Update VibeBoss on this computer to check subscription limits.`;
  switch (snapshot?.status) {
    case "not_installed":
      return gt`Install ${{ name }} in Agent settings, then refresh.`;
    case "update_cli":
      return gt`Update ${{ name }} in Agent settings, then refresh.`;
    case "invalid_token":
      return gt`Check the personal access token for ${{ name }} in Agent settings, then refresh.`;
    case "no_data":
      return gt`No credits found. Check the subscription for this ${{ name }} account, then refresh.`;
    case "denied":
      return gt`Enable access in Usage permissions, then refresh.`;
    case "expired":
      return gt`Sign-in expired. Sign in to ${{ name }} again, then refresh.`;
    case "not_authenticated":
      return gt`Sign in with your subscription in ${{ name }}, then refresh.`;
    case "api_key":
      return agent.plan === "qwen-code"
        ? gt`This connection uses an API key. Sign in with a Qwen subscription or check Token Plan under Bailian.`
        : gt`This connection uses an API key. Sign in with a Kimi Code subscription, then refresh.`;
    case "invalid_data":
      if (agent.plan === "qoder" || agent.plan === "qoder-cn")
        return gt`Could not check credits. Try refreshing later.`;
      return gt`Could not read the quota response. Check your subscription in ${{ name }}, then refresh.`;
    case "timeout":
      return gt`The quota query timed out. Try refreshing later.`;
    default:
      return gt`Could not reach ${{ name }}. Check your connection, then refresh.`;
  }
}

function QuotaCell({
  window,
  label,
  now,
  estimated,
  bailian,
}: {
  readonly window: VibeBossPlanUsageSnapshot["windows"][number] | undefined;
  readonly label: string;
  readonly now: number;
  readonly estimated: boolean;
  readonly bailian: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  if (!window)
    return (
      <div
        role="cell"
        className="hidden text-xs text-muted-foreground @2xl/ledger:block"
      >{gt`Not reported`}</div>
    );
  const reset = formatResetsIn(window, now, m);
  const percent = bailianDisplayPercent(window.usedPercent, showUsed);
  return (
    <div role="cell" className="grid min-w-0 gap-1.5 text-xs tabular-nums">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-muted-foreground @2xl/ledger:hidden">{label}</span>
        <span className="text-sm font-medium">
          {showUsed
            ? gt`${{ used: formatBailianUsedPercent(window.usedPercent) }}% used`
            : gt`${{ remaining: formatBailianRemainingPercent(window.usedPercent) }}% left`}
        </span>
        {window.credits && (
          <span className="ms-auto text-end text-muted-foreground">
            {gt`${{ count: (showUsed ? window.credits.used : window.credits.remaining).toLocaleString(locale) }} credits`}
          </span>
        )}
        {reset && (
          <span className="ms-auto text-end text-muted-foreground">
            {estimated ? gt`Estimated · ${{ reset }}` : reset}
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={bailian && window.kind === "monthly" ? gt`Monthly Token Plan quota` : label}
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
    </div>
  );
}

function PlanAccess({ row }: { readonly row: Row }) {
  const gt = useGT();
  const { save, saving } = useSaveUsageAccess();
  const allow =
    "plan" in row ? (row.canManage ? () => void save([row], () => true) : undefined) : row.onAllow;
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <span>
        {!("plan" in row)
          ? gt`Run arkcli to check sign-in and Coding Plan quota`
          : row.plan === "qoder" || row.plan === "qoder-cn"
            ? gt`Run the installed CLI to check sign-in and credits`
            : row.plan === "kimi-code"
              ? gt`Read Kimi Code sign-in and subscription limits`
              : gt`Read Qwen subscription sign-in and weekly credits`}
      </span>
      {allow && (
        <Button size="sm" variant="outline" disabled={saving} onClick={allow}>
          <T>Allow</T>
        </Button>
      )}
    </div>
  );
}

function QuotaRow({
  row,
  now,
  showMachine,
  refresh,
  columns,
  snapshot,
  report,
}: {
  readonly row: Row;
  readonly now: number;
  readonly showMachine: boolean;
  readonly refresh: Refresh;
  readonly columns: readonly { key: string; label: string }[];
  readonly snapshot: Snapshot | undefined;
  readonly report: (key: string, reading?: Snapshot) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { environmentId, supported } = row;
  const agent = "plan" in row ? row : undefined;
  const ark = "source" in row && row.source === "ark";
  const qoder = agent?.plan === "qoder" || agent?.plan === "qoder-cn";
  const needsConsent = "plan" in row ? supported && !row.allowed : !!row.onAllow;
  const machine = showMachine ? ("plan" in row ? row.environmentLabel : row.label) : undefined;
  const request = useAtomCommand(vibeBossEnvironment.planUsageGet, {
    reportFailure: false,
    reportDefect: false,
  });
  const legacy = useAtomCommand(vibeBossEnvironment.bailianUsageGet, {
    reportFailure: false,
    reportDefect: false,
  });
  const fresh = refresh?.fresh === true;
  // Connecting already mounts each agent row. The provider refresh that follows needs no second probe.
  const sequence = agent && !fresh ? 0 : (refresh?.sequence ?? 0);
  const initialSequence = useRef(sequence);
  const [setupRefresh, setSetupRefresh] = useState(0);
  const lastSetupRefresh = useRef(0);
  const setup = useBailianSetup(agent || ark ? null : environmentId, () =>
    setSetupRefresh((value) => value + 1),
  );
  const load = useEffectEvent(
    async (signal: AbortSignal, force: boolean, available: boolean): Promise<Snapshot> => {
      if (!available) {
        if (agent || ark) return null;
        const old = await legacy({ environmentId, input: { fresh: force } }, { signal });
        if (old._tag !== "Success") return null;
        const window = bailianQuotaWindow(old.value);
        return { ...old.value, windows: window ? [window] : [] };
      }
      const result = await request(
        {
          environmentId,
          input: agent
            ? {
                source: agent.plan,
                instanceId: agent.instanceId,
                ...(qoder ? { fresh: force } : {}),
              }
            : { source: ark ? "ark" : "bailian", fresh: force },
        },
        { signal },
      );
      return result._tag === "Success" ? result.value : null;
    },
  );
  const publish = useEffectEvent((key: string, next?: Snapshot) => {
    if (!agent && !ark && next?.windows.length) setup.quotaLoaded();
    report(key, next);
  });
  const key = keyOf(row);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each mounted opt-in owns one cancellable request and keeps its last reading during refresh
  useEffect(() => {
    if (needsConsent) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      const force =
        setupRefresh !== lastSetupRefresh.current ||
        (sequence !== initialSequence.current && fresh);
      lastSetupRefresh.current = setupRefresh;
      void load(controller.signal, force, supported).then((next) => {
        if (!controller.signal.aborted) publish(key, next);
      });
    });
    return () => controller.abort();
  }, [key, supported, needsConsent, sequence, fresh, setupRefresh]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard this reading when its permission is revoked
  useEffect(() => () => publish(key), [key]);
  return (
    <UsageLedgerRow>
      <div
        role="rowheader"
        className="grid min-w-0 gap-1 text-xs text-muted-foreground [overflow-wrap:anywhere]"
      >
        <span className="text-sm font-medium text-foreground">
          {agent?.name ?? (ark ? ARK_PLAN : PLAN)}
        </span>
        {machine && <bdi>{machine}</bdi>}
        {snapshot?.expiresAt && (
          <span>{gt`Expires ${{ date: new Date(snapshot.expiresAt).toLocaleString(locale, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) }}`}</span>
        )}
      </div>
      {needsConsent ? (
        <div
          role="cell"
          className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere] @2xl/ledger:col-[2/-1]"
        >
          <PlanAccess row={row} />
        </div>
      ) : snapshot?.windows.length ? (
        columns.map(({ key: kind, label }) => (
          <QuotaCell
            key={kind}
            label={label}
            window={snapshot.windows.find((window) => (qoder ? window.id : window.kind) === kind)}
            now={now}
            estimated={snapshot.estimatedReset === true}
            bailian={!agent && !ark}
          />
        ))
      ) : (
        <div
          role="cell"
          className="min-w-0 text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere] @2xl/ledger:col-[2/-1]"
        >
          {snapshot === undefined ? (
            <div role="status" className="flex items-center gap-1.5">
              <Spinner size="sm" aria-hidden />
              {gt`Checking quota…`}
            </div>
          ) : agent ? (
            <div role="status">
              <PlanStatus snapshot={snapshot} agent={agent} />
            </div>
          ) : ark ? (
            <div role="status">
              <ArkStatus snapshot={snapshot} machine={machine} supported={supported} />
            </div>
          ) : (
            <BailianStatus snapshot={snapshot} machine={machine} setup={setup} />
          )}
        </div>
      )}
      {setup.terminal}
    </UsageLedgerRow>
  );
}

interface TableProps {
  readonly now: number;
  readonly showMachine: boolean;
  readonly refresh?: Refresh;
}

function PlanTable({ rows, ...props }: TableProps & { readonly rows: readonly Row[] }) {
  const gt = useGT();
  const [reports, setReports] = useState<ReadonlyMap<string, Snapshot>>(() => new Map());
  const first = rows[0];
  if (!first) return null;
  const agent = "plan" in first ? first : undefined;
  const ark = "source" in first && first.source === "ark";
  const label = !agent
    ? ark
      ? gt`Volcengine Ark`
      : gt`Alibaba Cloud Bailian`
    : planAgentName(agent.plan);
  const qoder = agent?.plan === "qoder" || agent?.plan === "qoder-cn";
  const kinds = new Set<string>(
    rows.flatMap(
      (row) => reports.get(keyOf(row))?.windows.map((w) => (qoder ? w.id : w.kind)) ?? [],
    ),
  );
  const columns = qoder
    ? [
        { key: "userQuota", label: gt`Plan credits` },
        { key: "addOnQuota", label: gt`Add-on credits` },
        { key: "orgResourcePackage", label: gt`Organization credits` },
      ].filter(({ key }) => (kinds.size ? kinds.has(key) : key === "userQuota"))
    : [
        { key: "session", label: gt`5 hours` },
        { key: "weekly", label: gt`Weekly` },
        { key: "monthly", label: gt`Monthly` },
      ].filter(({ key }) =>
        kinds.size
          ? kinds.has(key)
          : ark || agent?.plan === "kimi-code" || key === (agent ? "weekly" : "monthly"),
      );
  const report = (key: string, reading?: Snapshot) =>
    setReports((previous) => {
      const next = new Map(previous);
      if (reading !== undefined) next.set(key, reading);
      else next.delete(key);
      return next;
    });
  return (
    <UsageLedgerTable
      label={label}
      icon={
        agent ? (
          <ProviderInstanceIcon
            driverKind={ProviderDriverKind.make("acpRegistry")}
            displayName={label}
            acpRegistryAgentId={agent.iconKey ?? agent.plan}
            acpRegistryIconUrl={agent.iconUrl}
            className="size-5 shrink-0"
            iconClassName="size-5"
          />
        ) : (
          <img src={ark ? volcengineIcon : bailianIcon} alt="" className="size-5 shrink-0" />
        )
      }
      columns={columns}
    >
      {rows.map((row) => (
        <QuotaRow
          key={keyOf(row)}
          row={row}
          columns={columns}
          snapshot={reports.get(keyOf(row))}
          report={report}
          now={props.now}
          showMachine={props.showMachine}
          refresh={props.refresh}
        />
      ))}
    </UsageLedgerTable>
  );
}

export function VibeBossPlanQuotaSection({
  agents,
  environments,
  ark,
  ...props
}: TableProps & {
  readonly agents: readonly PlanAgentRow[];
  readonly environments: readonly CliQuotaEnvironment[];
  readonly ark: readonly CliQuotaEnvironment[];
}) {
  return (
    <>
      <PlanTable rows={agents.filter((agent) => agent.plan === "kimi-code")} {...props} />
      <PlanTable rows={agents.filter((agent) => agent.plan === "qwen-code")} {...props} />
      <PlanTable rows={agents.filter((agent) => agent.plan === "qoder")} {...props} />
      <PlanTable rows={agents.filter((agent) => agent.plan === "qoder-cn")} {...props} />
      <PlanTable rows={environments} {...props} />
      <PlanTable rows={ark} {...props} />
    </>
  );
}
