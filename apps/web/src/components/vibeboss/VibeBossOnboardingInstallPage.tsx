/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { UserRoundIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Success, TaskSheet, type ActionPageProps } from "./VibeBossOnboardingActions";
import {
  AgentMark,
  agentProvider,
  instanceName,
  isAgentInstalled,
  ONBOARDING_AGENTS,
  useAgentName,
  useOnboardingProviders,
  type OnboardingAgent,
  type OnboardingAgentKey,
} from "./VibeBossOnboardingAgents";
import { deepSeekInstallHint, installProblemText } from "./VibeBossInstallCopy";
import { installStageLabel } from "./VibeBossOnboardingInstallDock";
import {
  summarizeInstalls,
  useInstallProgress,
  watchOnboardingInstalls,
} from "./VibeBossOnboardingInstalls";
import {
  updateOnboardingDrafts,
  useOnboardingStore,
  type OnboardingInstall,
} from "./VibeBossOnboardingStore";
import { useEnsureAcpPresetInstance } from "./useVibeBossAcpPresetInstance";

const QUIET = { reportFailure: false, reportDefect: false } as const;
const DEFAULT_PICKS: ReadonlyArray<OnboardingAgentKey> = [
  "claudeAgent",
  "codex",
  "antigravity",
  "deepseek",
];
// A preset added a moment ago installs once the server has probed it.
const PRESET_READY_TIMEOUT_MS = 20_000;

function waitForInstallable(environmentId: EnvironmentId, instanceId: ProviderInstanceId) {
  return new Promise<boolean>((resolve) => {
    let done = false;
    let unsubscribe: (() => void) | undefined;
    const finish = (ready: boolean) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      unsubscribe?.();
      resolve(ready);
    };
    const timer = window.setTimeout(() => finish(false), PRESET_READY_TIMEOUT_MS);
    unsubscribe = appAtomRegistry.subscribe(
      serverEnvironment.providersValueAtom(environmentId),
      (providers) => {
        const provider = providers?.find((item) => item.instanceId === instanceId);
        if (provider?.setup?.canInstall === true) finish(true);
      },
      { immediate: true },
    );
    if (done) unsubscribe();
  });
}

async function installedOnDisk(environmentId: EnvironmentId, fresh: boolean) {
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.refreshProviders,
    { environmentId, input: { acpPresetsOnly: true, agentScanGroup: "others", fresh } },
    fresh ? { reportFailure: true } : QUIET,
  );
  if (result._tag !== "Success") return null;
  return new Set([
    ...(result.value.acpPresets?.filter((item) => item.installed).map((item) => item.id) ?? []),
    ...(result.value.installedAgents?.map((item) => item.id) ?? []),
  ]);
}

/** Chapter 1: pick agents and install them in the background; signing in waits for Settings. */
export function InstallAgentsPage(props: ActionPageProps) {
  const gt = useGT();
  const nameOf = useAgentName();
  const { environmentId } = props;
  const { providers, instances, discovery } = useOnboardingProviders(environmentId);
  const [onDisk, setOnDisk] = useState<ReadonlySet<string> | null>(null);
  const [checking, setChecking] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the host can have CLIs even when their provider is off or has been removed
  useEffect(() => {
    let current = true;
    void installedOnDisk(environmentId, false).then((found) => {
      if (current && found) setOnDisk((previous) => previous ?? found);
    });
    return () => {
      current = false;
    };
  }, [environmentId]);
  const installs = useOnboardingStore((state) => state.installs);
  const progress = useInstallProgress();
  const summary = summarizeInstalls(installs, progress);
  const canInstall = useAtomValue(
    serverEnvironment.startProviderInstall.permissionAtom(environmentId),
  );
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, QUIET);
  const cancelInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, QUIET);
  const startDoubao = useAtomCommand(vibeBossEnvironment.startTodayLogin, QUIET);
  const ensurePreset = useEnsureAcpPresetInstance(environmentId);
  const storedPicked = useOnboardingStore((state) => state.drafts.installPicked);
  const addingMore = useOnboardingStore((state) => state.drafts.installAddingMore);
  const picked: ReadonlySet<OnboardingAgentKey> = new Set(
    (storedPicked ??
      DEFAULT_PICKS.filter(
        (key) => !Object.hasOwn(discovery, key),
      )) as ReadonlyArray<OnboardingAgentKey>,
  );

  const providerOf = (agent: OnboardingAgent) => agentProvider(agent, providers, instances);
  const installed = (agent: OnboardingAgent) =>
    (agent.key !== "deepseek" && onDisk?.has(agent.key)) ||
    isAgentInstalled(providerOf(agent)) ||
    summary.succeeded.some((install) => install.key === agent.key);
  const remaining = ONBOARDING_AGENTS.filter((agent) => picked.has(agent.key) && !installed(agent));
  const hasLead = ONBOARDING_AGENTS.some(
    (agent) => agent.canLead && (picked.has(agent.key) || installed(agent)),
  );
  const anyInstalled = ONBOARDING_AGENTS.some(installed);
  const active = summary.active;
  const complete =
    !active && !addingMore && installs.length > 0 && summary.succeeded.length === installs.length;
  const cancelled = !active && summary.cancelled;
  const failed = active || addingMore ? [] : summary.failed;

  const startOne = async (
    agent: OnboardingAgent,
  ): Promise<OnboardingInstall | { message: string } | null> => {
    const { key } = agent;
    if (agent.preset?.id === "doubao") {
      const instanceId = await ensurePreset(agent.preset);
      if (instanceId === null) return null;
      const result = await startDoubao({
        environmentId,
        input: { install: true, installOnly: true },
      });
      return result._tag === "Success" ? { instanceId, key, doubao: true } : null;
    }
    let instanceId = providerOf(agent)?.instanceId ?? null;
    if (agent.preset) {
      instanceId = await ensurePreset(agent.preset);
      if (instanceId === null || !(await waitForInstallable(environmentId, instanceId)))
        return null;
    }
    if (instanceId === null) return null;
    const result = await startInstall({ environmentId, input: { instanceId } });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      return error instanceof Error ? { message: error.message } : null;
    }
    return { instanceId, key, doubao: false, operationId: result.value.operationId };
  };

  const begin = async () => {
    if (remaining.length === 0 || active || checking) return;
    setChecking(true);
    const found = await installedOnDisk(environmentId, true);
    setChecking(false);
    if (!found || useOnboardingStore.getState().environmentId !== environmentId) return;
    setOnDisk(found);
    const latest = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    if (!latest) return;
    const missing = remaining.filter(
      (agent) =>
        (agent.key === "deepseek" || !found.has(agent.key)) &&
        !isAgentInstalled(
          agentProvider(agent, latest.providers, latest.settings.providerInstances),
        ),
    );
    if (missing.length === 0) return;
    updateOnboardingDrafts({ installAddingMore: false });
    watchOnboardingInstalls(
      environmentId,
      missing.map((agent) => ({
        instanceId: (providerOf(agent)?.instanceId ?? agent.key) as ProviderInstanceId,
        key: agent.key,
        doubao: agent.key === "doubao",
      })),
      (index) => startOne(missing[index]!),
    );
  };

  const cancel = () => {
    for (const install of installs) {
      const operationId = progress[install.instanceId]?.operationId;
      if (operationId) {
        void cancelInstall({
          environmentId,
          input: { instanceId: install.instanceId, operationId },
        });
      }
    }
  };

  const toggle = (key: OnboardingAgentKey, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(key);
    else next.delete(key);
    updateOnboardingDrafts({ installPicked: [...next] });
  };

  const agentTitle = (agent: OnboardingAgent) => (
    <>
      <strong>{nameOf(agent.key)}</strong>
      {agent.canLead ? (
        <span className="small">
          <T>Can lead</T>
        </span>
      ) : null}
    </>
  );

  const heading = active
    ? gt`Installing in the background`
    : complete
      ? gt`Installation complete`
      : gt`Choose the agents to install`;
  const sub = active
    ? gt`You can go on to the next chapter without waiting. Sign in later under Settings → Providers.`
    : complete
      ? gt`Sign in later under Settings → Providers.`
      : gt`We suggest at least one lead. Sign in later under Settings → Providers.`;

  const installingKeys = new Set(installs.map((install) => install.key));
  const list = active
    ? ONBOARDING_AGENTS.filter((agent) => installingKeys.has(agent.key))
    : complete
      ? ONBOARDING_AGENTS.filter(installed)
      : ONBOARDING_AGENTS;

  const rows = list.map((agent) => {
    const install = installs.find((item) => item.key === agent.key);
    const current = install && progress[install.instanceId];
    const problem = current?.problem && installProblemText(current.problem, gt);
    const failedHere = failed.some((item) => item.key === agent.key);
    if (installed(agent) || active) {
      const pending = active && !installed(agent);
      const hint =
        pending &&
        (problem ??
          (agent.key === "deepseek" &&
          current?.phase === "running" &&
          current.downloadPercent === undefined
            ? deepSeekInstallHint(gt)
            : null));
      return (
        <div key={agent.key} className="row">
          <span className="brand" aria-hidden="true">
            <agent.Icon />
          </span>
          <div className="grow">
            {agentTitle(agent)}
            {hint ? <div className="mut wrap-anywhere">{hint}</div> : null}
          </div>
          {hint ? null : pending ? (
            <span className="mut">
              {(agent.key === "deepseek" ||
                (summary.indeterminate && agent.key === "antigravity")) &&
              current?.downloadPercent !== undefined ? (
                `${current.downloadPercent}%`
              ) : (
                <T>Installing</T>
              )}
            </span>
          ) : (
            <Success>
              <T>Installed</T>
            </Success>
          )}
        </div>
      );
    }
    return (
      <label key={agent.key} className="row">
        <span className="brand" aria-hidden="true">
          <agent.Icon />
        </span>
        <div className="grow">
          {agentTitle(agent)}
          {failedHere ? (
            <div className="mut wrap-anywhere">
              {problem ?? <T>Installation did not finish. Check the network and try again.</T>}
            </div>
          ) : null}
        </div>
        <input
          type="checkbox"
          name="agents"
          aria-label={nameOf(agent.key)}
          checked={picked.has(agent.key)}
          hidden={!canInstall}
          disabled={checking}
          onChange={(event) => toggle(agent.key, event.target.checked)}
        />
      </label>
    );
  });

  if (!active) {
    for (const [key, id] of Object.entries(discovery)) {
      if (!id || ONBOARDING_AGENTS.some((agent) => agent.key === key)) continue;
      const provider = providers.find((item) => item.instanceId === id);
      if (!provider || !(onDisk?.has(key) || provider.installed)) continue;
      rows.push(
        <div key={id} className="row">
          <AgentMark instanceId={id} providers={providers} instances={instances} />
          <div className="grow">
            <strong>{instanceName(id, providers)}</strong>
          </div>
          <Success>
            <T>Installed</T>
          </Success>
        </div>,
      );
    }
  }

  let extra = null;
  let cta = null;
  if (active || complete) {
    cta = {
      label: gt({ context: "onboarding action" })`Next chapter`,
      onClick: props.onSkipInstall,
    };
    if (complete && ONBOARDING_AGENTS.some((agent) => !installed(agent)) && canInstall) {
      extra = (
        <button
          type="button"
          className="textbtn"
          onClick={() => {
            updateOnboardingDrafts({ installPicked: [], installAddingMore: true });
          }}
        >
          <T>Add more</T>
        </button>
      );
    }
  } else {
    const count = remaining.length;
    if (canInstall) {
      const again = cancelled || failed.length > 0;
      cta = {
        label:
          count === 0
            ? again
              ? gt`Install again`
              : gt`Start installing`
            : again
              ? gt`Install again (${{ count }})`
              : gt`Start installing (${{ count }})`,
        disabled: checking || count === 0 || !hasLead,
        onClick: begin,
      };
    }
    extra = (
      <button type="button" className="textbtn strong" onClick={props.onSkipInstall}>
        {anyInstalled ? <T>Next chapter</T> : <T>Skip install</T>}
      </button>
    );
  }

  return (
    <TaskSheet
      chapter={1}
      heading={heading}
      sub={sub}
      onBack={props.onBack}
      extra={extra}
      cta={cta}
    >
      <div className="summary">{rows}</div>
      {active ? (
        <div className="progressline">
          {!summary.indeterminate ? (
            <>
              <span>{`${installStageLabel(summary.percent, gt)} · ${summary.percent}%`}</span>
              <div className="track">
                <i style={{ width: `${summary.percent}%` }} />
              </div>
            </>
          ) : null}
          {canInstall && installs.some((install) => progress[install.instanceId]?.operationId) ? (
            <button type="button" className="textbtn" onClick={cancel}>
              <T>Cancel installation</T>
            </button>
          ) : null}
        </div>
      ) : null}
      {cancelled ? (
        <span className="mut">
          <T>Installation cancelled. Choose again to install.</T>
        </span>
      ) : null}
      {!active && !complete && canInstall && !hasLead ? (
        <span className="stepnote">
          <UserRoundIcon aria-hidden="true" />
          <T>Choose at least one agent that can lead.</T>
        </span>
      ) : null}
      {canInstall ? null : (
        <span className="stepnote">
          <T>This connection cannot install agents. Install them on the computer itself.</T>
        </span>
      )}
    </TaskSheet>
  );
}
