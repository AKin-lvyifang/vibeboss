import { useAtomValue } from "@effect/atom-react";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  isManagedDriverAllowed,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  DownloadIcon,
  KeyRoundIcon,
  PlusIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { completeOnboarding } from "../../onboarding/firstRun";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getProviderSummary } from "../settings/providerStatus";
import { ACP_LOCAL_PRESETS } from "../settings/acpLocalPresets";
import { T3AppIcon } from "../T3AppIcon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";
import {
  buildSetupGuide,
  findSetupGuideEntry,
  isAvailableUnconfirmed,
  setupGuideStep,
  type SetupGuideEntry,
} from "./VibeBossSetupGuide.logic";
import { useEnsureAcpPresetInstance } from "./useVibeBossAcpPresetInstance";
import { VibeBossInstallControl } from "./VibeBossProviderSteps";
import {
  clearSetupGuideAutoInstall,
  closeSetupGuide,
  finishRecheck,
  focusSetupGuide,
  leaveSetupGuideForSettings,
  openSetupGuide,
  returnFromSettings,
  useSetupGuideStore,
} from "./VibeBossSetupGuideStore";
import { useVibeBossStartChat } from "./useVibeBossStartChat";

const GUIDE_PRESETS = ACP_LOCAL_PRESETS.map((preset) => ({ id: preset.id, name: preset.name }));

/**
 * Which preset CLIs the computer has, from the server's preset-only check; null before it answers.
 * An older server leaves acpPresets out, so its presets keep the terminal setup in Settings.
 */
type PresetScan = {
  readonly supported: boolean;
  readonly installed: ReadonlyMap<string, boolean>;
} | null;

const presetScanOf = (
  presets: ReadonlyArray<{ readonly id: string; readonly installed: boolean }> | undefined,
): PresetScan => ({
  supported: presets !== undefined,
  installed: new Map((presets ?? []).map((item) => [item.id, item.installed])),
});

function useSetupGuideData(environmentId: EnvironmentId, presetScan: PresetScan = null) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return {
    providers,
    serverConfig,
    ...buildSetupGuide({
      providers,
      settings: serverConfig?.settings,
      nameOf: agentName,
      isAllowed: (provider) => isManagedDriverAllowed(serverConfig?.managedPolicy, provider.driver),
      presets: GUIDE_PRESETS,
      presetInstalled: (id) => presetScan?.installed.get(id),
    }),
  };
}

const isSettingsPath = (pathname: string) => pathname.startsWith("/settings");
const isWelcomePath = (pathname: string) => /^\/welcome\/?$/.test(pathname);

/**
 * Mounted once above the routes. Opens the guide when no agent is ready at startup, hides it while
 * Settings is open from it, and brings it back to the same agent when Settings closes.
 */
export function VibeBossSetupGuideHost({ enabled }: { readonly enabled: boolean }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { open, awaitingSettings, environmentId } = useSetupGuideStore();
  const target = environmentId ?? primaryEnvironmentId;
  const onSettings = isSettingsPath(pathname);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the router owns Settings; leaving it in any way (close, Esc, back) returns to the guide
  useEffect(() => {
    if (awaitingSettings && !onSettings) returnFromSettings();
  }, [awaitingSettings, onSettings]);

  return (
    <>
      {enabled && primaryEnvironmentId !== null ? (
        <StartupCheck environmentId={primaryEnvironmentId} />
      ) : null}
      {open && !awaitingSettings && !onSettings && !isWelcomePath(pathname) && target !== null ? (
        <SetupGuideDialog environmentId={target} />
      ) : null}
    </>
  );
}

/**
 * Once per app session: asks the computer to re-check its agents, then opens the guide if none is
 * ready. A cached or failed check proves nothing, so it waits for a successful fresh one.
 */
function StartupCheck({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshed, setRefreshed] = useState(false);
  const decidedRef = useRef(false);
  const { providers, checking, readyCount } = useSetupGuideData(environmentId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one fresh provider check per session before deciding to open the guide
  useEffect(() => {
    let cancelled = false;
    void refreshProviders({ environmentId, input: {} }).then((result) => {
      if (!cancelled && result._tag === "Success") setRefreshed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, refreshProviders]);

  const settled = refreshed && providers !== null && !checking;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the session-wide guide store once the fresh check has settled
  useEffect(() => {
    if (!settled || decidedRef.current) return;
    decidedRef.current = true;
    const pathname = window.location.pathname;
    if (readyCount === 0 && !isSettingsPath(pathname) && !isWelcomePath(pathname)) {
      openSetupGuide({ environmentId });
    }
  }, [environmentId, readyCount, settled]);
  return null;
}

function stateLabel(entry: SetupGuideEntry, gt: ReturnType<typeof useGT>) {
  switch (entry.state) {
    case "ready":
      return isAvailableUnconfirmed(entry)
        ? gt({ context: "agent status" })`Available`
        : gt({ context: "agent status" })`Ready`;
    case "signIn":
      return gt`Not signed in`;
    case "install":
      return gt`Not installed`;
    case "add":
      return gt`On this computer, not added yet`;
    case "disabled":
      return gt({ context: "agent status" })`Turned off`;
    case "checking":
      return gt`Checking…`;
    default:
      return gt`Needs attention`;
  }
}

function EntryIcon({ entry, className }: { entry: SetupGuideEntry; className: string }) {
  if (entry.kind === "preset") {
    const Icon = ACP_LOCAL_PRESETS.find((item) => item.id === entry.presetId)?.Icon;
    return Icon ? <Icon className={className} /> : null;
  }
  return (
    <ProviderInstanceIcon
      driverKind={entry.provider.driver}
      displayName={agentName(entry.provider)}
      acpRegistryAgentId={entry.icon?.acpRegistryAgentId}
      acpRegistryIconUrl={entry.icon?.acpRegistryIconUrl}
      iconClassName={className}
    />
  );
}

const entryName = (entry: SetupGuideEntry) =>
  entry.kind === "preset" ? entry.name : agentName(entry.provider);

function SetupGuideDialog({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { focusKey, pendingRecheck, firstRun, autoInstall } = useSetupGuideStore();
  const [presetScan, setPresetScan] = useState<PresetScan>(null);
  const data = useSetupGuideData(environmentId, presetScan);
  const { environments } = useEnvironments();
  const isPrimary = usePrimaryEnvironmentId() === environmentId;
  const environmentLabel =
    environments.find((environment) => environment.environmentId === environmentId)?.label ?? null;
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const startChat = useVibeBossStartChat(environmentId);
  const ensurePresetInstance = useEnsureAcpPresetInstance(environmentId);
  const [presetError, setPresetError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [starting, setStarting] = useState(false);
  const entries = [...data.installed, ...data.notInstalled];
  const focused = focusKey === null ? undefined : findSetupGuideEntry(entries, focusKey);

  const scanPresets = () =>
    refreshProviders({ environmentId, input: { acpPresetsOnly: true } }).then((result) => {
      if (result._tag === "Success") setPresetScan(presetScanOf(result.value.acpPresets));
    });

  const recheck = async () => {
    setRefreshing(true);
    await Promise.all([refreshProviders({ environmentId, input: {} }), scanPresets()]);
    setRefreshing(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the computer which preset CLIs it has each time the guide mounts, including its return from Settings
  useEffect(() => {
    let cancelled = false;
    void refreshProviders({ environmentId, input: { acpPresetsOnly: true } }).then((result) => {
      if (!cancelled && result._tag === "Success") {
        setPresetScan(presetScanOf(result.value.acpPresets));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, refreshProviders]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each return from Settings re-checks the agent the user just set up
  useEffect(() => {
    if (!pendingRecheck) return;
    const key = useSetupGuideStore.getState().focusKey;
    const input =
      key !== null && !key.startsWith("preset:")
        ? { instanceId: ProviderInstanceId.make(key) }
        : {};
    void refreshProviders({ environmentId, input }).then(finishRecheck);
  }, [environmentId, pendingRecheck, refreshProviders]);

  const finish = () => {
    if (firstRun) void completeOnboarding().catch(() => undefined);
    closeSetupGuide();
  };

  const openSettings = (entry: SetupGuideEntry) => {
    leaveSetupGuideForSettings(environmentId, entry.key);
    void navigate({
      to: "/settings/providers",
      search:
        entry.kind === "preset"
          ? { environmentId, add: entry.presetId }
          : { environmentId, instanceId: entry.provider.instanceId },
    });
  };

  /** Installs inside the guide when the server can; otherwise Settings keeps the old setup. */
  const installInGuide = (entry: SetupGuideEntry) =>
    entry.kind === "instance"
      ? entry.provider.setup?.canInstall === true && !entry.provider.installed
      : presetScan?.supported === true && presetScan.installed.has(entry.presetId);

  const addPreset = async (entry: SetupGuideEntry, install: boolean) => {
    const preset = ACP_LOCAL_PRESETS.find((item) => item.id === entry.presetId);
    if (entry.kind !== "preset" || !preset) return;
    setPresetError(null);
    focusSetupGuide(entry.key, { autoInstall: install });
    const instanceId = await ensurePresetInstance(preset);
    if (instanceId === null) {
      clearSetupGuideAutoInstall();
      setPresetError(
        gt`Could not add ${{ agent: preset.name }}. Try again, or set it up in Settings.`,
      );
    }
  };

  const chat = async (entry: SetupGuideEntry) => {
    if (entry.kind !== "instance" || starting) return;
    setStarting(true);
    const started = await startChat(entry.provider, data.providers ?? []);
    setStarting(false);
    if (started) finish();
  };

  const actionFor = (entry: SetupGuideEntry, primary: boolean, inFocus = false) => {
    const name = entryName(entry);
    if (entry.state === "ready") {
      return (
        <Button
          size="sm"
          variant={primary ? "default" : "outline"}
          disabled={starting}
          aria-label={gt`Start chatting: ${{ agent: name }}`}
          onClick={() => void chat(entry)}
        >
          <T>Start chatting</T>
          <ArrowRightIcon />
        </Button>
      );
    }
    if (entry.state === "checking") return null;
    if (!canManage) {
      // The overview says this once above the lists; repeating it per row crowds out the names.
      return inFocus ? (
        <span className="text-xs text-muted-foreground">
          <T>This connection cannot manage agents.</T>
        </span>
      ) : null;
    }
    if (entry.state === "add") {
      return (
        <Button
          size="sm"
          variant={inFocus ? "default" : "outline"}
          aria-label={gt`Add: ${{ agent: name }}`}
          onClick={() => void addPreset(entry, false)}
        >
          <PlusIcon />
          {gt({ context: "setup guide action, adds an installed agent" })`Add`}
        </Button>
      );
    }
    if (entry.state === "install" && installInGuide(entry)) {
      if (inFocus) {
        // The install control in the focused view owns the button; Settings stays one click away.
        return (
          <Button size="sm" variant="outline" onClick={() => openSettings(entry)}>
            <T>Open in Settings</T>
            <ChevronRightIcon />
          </Button>
        );
      }
      return (
        <Button
          size="sm"
          variant="outline"
          aria-label={gt`Install: ${{ agent: name }}`}
          onClick={() =>
            entry.kind === "preset"
              ? void addPreset(entry, true)
              : focusSetupGuide(entry.key, { autoInstall: true })
          }
        >
          <DownloadIcon />
          {gt({ context: "setup guide action, installs an agent" })`Install`}
        </Button>
      );
    }
    const label =
      entry.state === "install"
        ? gt({ context: "setup guide action, installs an agent" })`Install`
        : entry.state === "signIn"
          ? gt({ context: "setup guide action, opens sign-in" })`Sign in`
          : gt({ context: "setup guide action, opens the agent in Settings" })`Details`;
    return (
      <Button
        size="sm"
        variant={inFocus ? "default" : "outline"}
        aria-label={gt`${{ action: label }}: ${{ agent: name }}`}
        onClick={() => openSettings(entry)}
      >
        {entry.state === "install" ? <DownloadIcon /> : null}
        {label}
        {entry.state === "install" ? null : <ChevronRightIcon />}
      </Button>
    );
  };

  const header = (title: ReactNode, description: ReactNode, icon: ReactNode) => (
    <DialogHeader>
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1 space-y-2">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
          {!isPrimary && environmentLabel ? (
            <p className="text-xs text-muted-foreground">
              <T>
                On <Var>{environmentLabel}</Var>
              </T>
            </p>
          ) : null}
        </div>
        {icon}
      </div>
    </DialogHeader>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish();
      }}
    >
      <DialogPopup className="sm:max-w-xl" showCloseButton={false}>
        {focused ? (
          <FocusView
            entry={focused}
            refreshing={refreshing || pendingRecheck}
            header={header}
            action={actionFor(focused, true, true)}
            onBack={() => {
              setPresetError(null);
              focusSetupGuide(null);
            }}
            onLater={finish}
            preparing={focused.kind === "preset" && autoInstall === focusKey}
            error={presetError}
            install={
              focused.kind === "instance" && installInGuide(focused) && canManage ? (
                <VibeBossInstallControl
                  environmentId={environmentId}
                  environmentLabel={environmentLabel ?? ""}
                  instanceId={focused.provider.instanceId}
                  provider={focused.provider}
                  displayName={entryName(focused)}
                  readOnly={false}
                  installed={false}
                  autoStart={autoInstall !== null && autoInstall === focusKey}
                  onAutoStarted={clearSetupGuideAutoInstall}
                />
              ) : null
            }
          />
        ) : (
          <>
            {header(
              <T>Welcome to VibeBoss</T>,
              data.checking || data.providers === null ? (
                <span className="inline-flex items-center gap-2">
                  <Spinner className="size-3.5" />
                  <T>Checking the agents on this computer…</T>
                </span>
              ) : data.installed.length === 0 ? (
                <T>No agents on this computer yet. Pick one to install.</T>
              ) : (
                <T>Connect one agent and you can start chatting.</T>
              ),
              <T3AppIcon className="size-16 shrink-0 rounded-2xl" />,
            )}
            <DialogPanel>
              <div className="space-y-6">
                {canManage ? null : (
                  <p className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
                    <CircleAlertIcon className="size-3.5 shrink-0" />
                    <T>This connection cannot manage agents.</T>
                  </p>
                )}
                {data.installed.length > 0 ? (
                  <GuideSection
                    title={gt`Installed on this computer`}
                    count={data.installed.length}
                  >
                    <div className="divide-y divide-border/60 rounded-xl border">
                      {data.installed.map((entry, index) => (
                        <GuideRow
                          key={entry.key}
                          entry={entry}
                          status={stateLabel(entry, gt)}
                          action={actionFor(entry, index === 0)}
                        />
                      ))}
                    </div>
                  </GuideSection>
                ) : null}
                {data.notInstalled.length > 0 ? (
                  <GuideSection
                    title={
                      data.installed.length > 0
                        ? gt`Not installed`
                        : gt`Choose an agent you have an account for`
                    }
                    count={data.notInstalled.length}
                  >
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {data.notInstalled.map((entry) => (
                        <GuideTile key={entry.key} entry={entry} action={actionFor(entry, false)} />
                      ))}
                    </div>
                  </GuideSection>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter className="sm:justify-between">
              <Button
                size="sm"
                variant="ghost"
                disabled={refreshing}
                onClick={() => void recheck()}
              >
                <RefreshIcon refreshing={refreshing} />
                {refreshing ? gt`Checking…` : gt`Check again`}
              </Button>
              <Button size="sm" variant="outline" onClick={finish}>
                <T>Maybe later</T>
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function GuideSection(props: {
  readonly title: string;
  readonly count: number;
  readonly children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {props.title}
        <span className="tabular-nums">{props.count}</span>
      </h3>
      {props.children}
    </section>
  );
}

function GuideRow(props: {
  readonly entry: SetupGuideEntry;
  readonly status: string;
  readonly action: ReactNode;
}) {
  const ready = props.entry.state === "ready";
  const confirmed = ready && !isAvailableUnconfirmed(props.entry);
  return (
    <div className="flex min-h-14 items-center gap-3 px-3 py-2">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
        <EntryIcon entry={props.entry} className="size-[18px]" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{entryName(props.entry)}</div>
        <div
          className={cn(
            "inline-flex items-center gap-1 text-xs",
            confirmed ? "text-success-foreground" : "text-muted-foreground",
          )}
        >
          {ready ? (
            <CircleCheckIcon className="size-3" />
          ) : props.entry.state === "signIn" ? (
            <KeyRoundIcon className="size-3" />
          ) : (
            <CircleAlertIcon className="size-3" />
          )}
          {props.status}
        </div>
      </div>
      <div className="shrink-0">{props.action}</div>
    </div>
  );
}

function GuideTile(props: { readonly entry: SetupGuideEntry; readonly action: ReactNode }) {
  const m = useMessages();
  const gt = useGT();
  const detail =
    props.entry.kind === "instance" && props.entry.state === "attention"
      ? (props.entry.provider.message ?? getProviderSummary(props.entry.provider, m).headline)
      : props.entry.state === "checking"
        ? gt`Checking…`
        : null;
  return (
    <div className="flex min-h-14 items-center gap-3 rounded-xl border px-3 py-2">
      <EntryIcon entry={props.entry} className="size-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{entryName(props.entry)}</div>
        {detail ? <div className="line-clamp-1 text-xs text-muted-foreground">{detail}</div> : null}
      </div>
      <div className="shrink-0">{props.action}</div>
    </div>
  );
}

function FocusView(props: {
  readonly entry: SetupGuideEntry;
  readonly refreshing: boolean;
  readonly header: (title: ReactNode, description: ReactNode, icon: ReactNode) => ReactNode;
  readonly action: ReactNode;
  readonly onBack: () => void;
  readonly onLater: () => void;
  /** The guide is adding the preset's instance before installing it. */
  readonly preparing: boolean;
  readonly error: string | null;
  readonly install: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const name = entryName(props.entry);
  const step = setupGuideStep(props.entry.state);
  const steps = [
    gt({ context: "setup step" })`Install`,
    gt({ context: "setup step" })`Sign in`,
    gt({ context: "setup step" })`Start chatting`,
  ];
  const attentionDetail =
    props.entry.kind === "instance"
      ? (props.entry.provider.message ?? getProviderSummary(props.entry.provider, m).headline)
      : null;
  const [title, description, tone] = props.preparing
    ? [gt`Preparing ${{ agent: name }}…`, gt`Adding it to VibeBoss before installing.`, "checking"]
    : props.refreshing
      ? [gt`Checking ${{ agent: name }}…`, gt`Looking for what changed in Settings.`, "checking"]
      : props.entry.state === "ready"
        ? isAvailableUnconfirmed(props.entry)
          ? [gt`${{ agent: name }} is available`, gt`You can start a conversation now.`, "neutral"]
          : [gt`${{ agent: name }} is ready`, gt`You can start a conversation now.`, "ok"]
        : props.entry.state === "signIn"
          ? [
              gt`${{ agent: name }} is installed`,
              gt`Sign in or add an API key, then you can start chatting.`,
              "ok",
            ]
          : props.entry.state === "add"
            ? [
                gt`${{ agent: name }} is on this computer`,
                gt`Add it to VibeBoss, then sign in.`,
                "ok",
              ]
            : props.entry.state === "install" || props.entry.state === "checking"
              ? [
                  gt`${{ agent: name }} isn't installed yet`,
                  props.install
                    ? gt`VibeBoss installs it on this computer for you.`
                    : gt`Open Settings and install it there.`,
                  "idle",
                ]
              : props.entry.state === "disabled"
                ? [gt`${{ agent: name }} is turned off`, gt`Turn it on in Settings.`, "attention"]
                : [gt`${{ agent: name }} needs a look`, attentionDetail ?? "", "attention"];
  return (
    <>
      <div className="flex items-center justify-between px-4 pt-4">
        <Button size="sm" variant="ghost" onClick={props.onBack}>
          <ChevronLeftIcon />
          <T>All agents</T>
        </Button>
        <Button size="sm" variant="ghost" onClick={props.onLater}>
          <T>Maybe later</T>
        </Button>
      </div>
      {props.header(
        <span className="inline-flex items-center gap-3">
          <EntryIcon entry={props.entry} className="size-6" />
          {name}
        </span>,
        null,
        null,
      )}
      <DialogPanel>
        <div className="space-y-5">
          <ol className="flex items-center gap-2 text-xs">
            {steps.map((label, index) => (
              <li
                key={label}
                aria-current={index === step ? "step" : undefined}
                className={cn(
                  "flex items-center gap-2",
                  index > 0 && "before:h-px before:w-6 before:bg-border",
                  index <= step ? "text-foreground" : "text-muted-foreground",
                )}
              >
                <span
                  className={cn(
                    "flex size-5 items-center justify-center rounded-full border text-2xs tabular-nums",
                    index < step && "border-success bg-success text-white",
                    index === step && "border-primary text-primary",
                  )}
                >
                  {index < step ? <CheckIcon className="size-3" /> : index + 1}
                </span>
                {label}
              </li>
            ))}
          </ol>
          <div
            aria-live="polite"
            className={cn(
              "flex items-start gap-3 rounded-xl border p-4",
              tone === "ok" && "border-success/30 bg-success/5",
              tone === "attention" && "border-warning/30 bg-warning/5",
            )}
          >
            {tone === "checking" ? (
              <Spinner className="mt-0.5 size-4" />
            ) : tone === "attention" ? (
              <CircleAlertIcon className="mt-0.5 size-4 text-warning-foreground" />
            ) : tone === "ok" ? (
              <CircleCheckIcon className="mt-0.5 size-4 text-success-foreground" />
            ) : tone === "neutral" ? (
              <CircleCheckIcon className="mt-0.5 size-4 text-muted-foreground" />
            ) : (
              <DownloadIcon className="mt-0.5 size-4 text-muted-foreground" />
            )}
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium">{title}</p>
              {description ? (
                <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {description}
                </p>
              ) : null}
            </div>
          </div>
          {props.error ? (
            <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
              {props.error}
            </p>
          ) : null}
          {props.install && !props.refreshing ? (
            <div className="-mx-3 text-xs sm:-mx-4">{props.install}</div>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter className="sm:justify-between">
        <Button size="sm" variant="ghost" onClick={props.onBack}>
          {step === 2 ? <PlusIcon /> : null}
          {step === 2 ? gt`Add another agent` : gt`Skip this agent`}
        </Button>
        {props.refreshing ? (
          <Button size="sm" disabled>
            <T>Checking…</T>
          </Button>
        ) : (
          props.action
        )}
      </DialogFooter>
    </>
  );
}
