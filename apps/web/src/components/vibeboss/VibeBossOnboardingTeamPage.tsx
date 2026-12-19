/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import type {
  ProviderInstanceId,
  VibeBossApplyOnboardingTeamResult,
  VibeBossOnboardingRole,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ScrollIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { TaskSheet, useBusy, type ActionPageProps } from "./VibeBossOnboardingActions";
import {
  AgentMark,
  instanceName,
  ONBOARDING_AGENTS,
  useAgentName,
  useOnboardingProviders,
  type OnboardingAgentKey,
} from "./VibeBossOnboardingAgents";
import { summarizeInstalls, useInstallProgress } from "./VibeBossOnboardingInstalls";
import {
  clearPendingOnboardingTeamAction,
  onboardingTeamAtom,
  scheduleOnboardingTeamAction,
} from "./VibeBossOnboardingTeam";
import {
  setOnboardingTeamSyncIssue,
  settleOnboardingTeam,
  setViewingTeamTask,
  updateOnboardingDrafts,
  useOnboardingStore,
} from "./VibeBossOnboardingStore";

const ROLES: ReadonlyArray<VibeBossOnboardingRole> = ["代码", "设计", "调研", "文本", "前端"];

const LEAD_PRIORITY: ReadonlyArray<string> = ["claudeAgent", "codex", "antigravity"];

function defaultRoleForAgentKey(key: string): VibeBossOnboardingRole {
  switch (key) {
    case "codex":
      return "代码";
    case "antigravity":
      return "设计";
    case "claudeAgent":
      return "前端";
    case "doubao":
      return "文本";
    default:
      return "调研";
  }
}

type Outcome =
  | { readonly kind: "conflict" | "needsLead" }
  | {
      readonly kind: "syncFailed" | "partial";
      readonly version: string;
      readonly files: ReadonlyArray<string>;
    };

function useRoleLabel() {
  const gt = useGT();
  return (role: VibeBossOnboardingRole) => {
    switch (role) {
      case "代码":
        return gt({ context: "team role" })`Code`;
      case "设计":
        return gt({ context: "team role" })`Design`;
      case "调研":
        return gt({ context: "team role" })`Research`;
      case "文本":
        return gt({ context: "team role" })`Writing`;
      case "前端":
        return gt({ context: "team role" })`Frontend`;
    }
  };
}

/** Chapter 2: the recommended lead and member roles, confirmed into the rule files at once. */
export function TeamPage(props: ActionPageProps) {
  const gt = useGT();
  const roleLabel = useRoleLabel();
  const agentName = useAgentName();
  const { environmentId } = props;
  const { providers, instances } = useOnboardingProviders(environmentId);
  const installedIds = useOnboardingStore((state) => state.installedIds);
  const installs = useOnboardingStore((state) => state.installs);
  const storedSyncIssue = useOnboardingStore((state) => state.teamSyncIssue);
  const leadChoice = useOnboardingStore((state) => state.drafts.teamLeadChoice);
  const roleChoices = useOnboardingStore((state) => state.drafts.teamRoleChoices);
  const progress = useInstallProgress();
  const installing = summarizeInstalls(installs, progress).active;
  const query = useEnvironmentQuery(onboardingTeamAtom(environmentId, installedIds));
  const team = query.data;
  const canApply = useAtomValue(
    vibeBossEnvironment.applyOnboardingTeam.permissionAtom(environmentId),
  );
  const apply = useAtomCommand(vibeBossEnvironment.applyOnboardingTeam);
  const { busy, run } = useBusy();
  const [localOutcome, setLocalOutcome] = useState<Outcome | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- suppresses the floating sync dock while chapter 2 displays the same error inline
  useEffect(() => {
    setViewingTeamTask(true);
    return () => setViewingTeamTask(false);
  }, []);

  const syncIssue =
    storedSyncIssue !== null && storedSyncIssue.environmentId === environmentId
      ? storedSyncIssue
      : null;
  const outcome: Outcome | null =
    localOutcome ??
    (syncIssue === null
      ? null
      : { kind: syncIssue.kind, version: syncIssue.version, files: syncIssue.files });

  // Include agents still installing in the background so chapter 2 reflects the user's picks,
  // matching the approved demo instead of flickering to the sample or a partial roster.
  const baseProviders = team?.providers ?? [];
  const pendingProviders = installing
    ? installs
        .filter((install) => {
          const phase = progress[install.instanceId]?.phase;
          return (
            (phase === "running" || phase === "succeeded") &&
            !baseProviders.some((provider) => provider.instanceId === install.instanceId)
          );
        })
        .map((install) => {
          const agent = ONBOARDING_AGENTS.find((item) => item.key === install.key);
          return {
            instanceId: install.instanceId,
            canLead: agent?.canLead ?? false,
            role: defaultRoleForAgentKey(install.key),
            agentKey: agent?.key,
          };
        })
    : [];
  const rosterProviders = [
    ...baseProviders.map((provider) => ({
      instanceId: provider.instanceId,
      canLead: provider.canLead,
      role: provider.role,
      agentKey: ONBOARDING_AGENTS.find((item) => item.driver === provider.instanceId)?.key,
    })),
    ...pendingProviders,
  ];
  const leads = rosterProviders.filter((provider) => provider.canLead);
  const recommendedLead =
    LEAD_PRIORITY.map((id) => leads.find((provider) => provider.instanceId === id)).find(Boolean)
      ?.instanceId ??
    team?.leadInstanceId ??
    leads[0]?.instanceId ??
    null;
  const lead =
    leadChoice !== null && leads.some((provider) => provider.instanceId === leadChoice)
      ? leadChoice
      : recommendedLead;
  const members = rosterProviders.filter((provider) => provider.instanceId !== lead);
  const roleOf = (instanceId: string) =>
    roleChoices[instanceId] ??
    rosterProviders.find((provider) => provider.instanceId === instanceId)?.role ??
    "代码";

  const labelFor = (instanceId: string, agentKey?: OnboardingAgentKey) => {
    const resolved = instanceName(instanceId, providers);
    if (resolved !== instanceId) return resolved;
    return agentKey ? agentName(agentKey) : resolved;
  };

  const handle = (result: VibeBossApplyOnboardingTeamResult): string | null => {
    appAtomRegistry.refresh(vibeBossEnvironment.state({ environmentId, input: {} }));
    switch (result.status) {
      case "unchanged":
        clearPendingOnboardingTeamAction();
        settleOnboardingTeam();
        setOnboardingTeamSyncIssue(null);
        setLocalOutcome(null);
        query.refresh();
        return null;
      case "success":
        clearPendingOnboardingTeamAction();
        settleOnboardingTeam();
        setOnboardingTeamSyncIssue(null);
        setLocalOutcome(null);
        return gt`The team is now in effect.`;
      case "conflict":
        query.refresh();
        setLocalOutcome({ kind: "conflict" });
        return null;
      case "needsLead":
        query.refresh();
        setOnboardingTeamSyncIssue(null);
        setLocalOutcome({ kind: "needsLead" });
        return null;
      default:
        clearPendingOnboardingTeamAction();
        settleOnboardingTeam();
        setOnboardingTeamSyncIssue({
          environmentId,
          kind: result.status,
          version: result.configVersion,
          files: result.pendingFiles,
        });
        setLocalOutcome({
          kind: result.status,
          version: result.configVersion,
          files: result.pendingFiles,
        });
        return null;
    }
  };

  const confirm = () => {
    if (lead === null) return;
    if (installing) {
      scheduleOnboardingTeamAction(environmentId, {
        mode: "confirm",
        leadInstanceId: lead,
        roleChoices,
      });
      props.onDone();
      return;
    }
    if (team === null) return;
    clearPendingOnboardingTeamAction();
    void run(
      gt`Turning on the team…`,
      async () => {
        const result = await apply({
          environmentId,
          input: {
            mode: "confirm",
            expectedVersion: team.configVersion,
            installedInstanceIds: [...installedIds],
            leadInstanceId: lead as ProviderInstanceId,
            members: members.map((member) => ({
              instanceId: member.instanceId,
              role: roleOf(member.instanceId),
            })),
          },
        });
        return result._tag === "Success" ? handle(result.value) : null;
      },
      props.onDone,
    );
  };

  const retry = (version: string) =>
    void run(
      gt`Turning on the team…`,
      async () => {
        const result = await apply({
          environmentId,
          input: { mode: "retry", expectedVersion: version },
        });
        return result._tag === "Success" ? handle(result.value) : null;
      },
      props.onDone,
    );

  const retryVersion = outcome && "version" in outcome ? outcome.version : null;

  const skip = () => {
    if (retryVersion !== null) {
      props.onDone();
      return;
    }
    if (!canApply) {
      props.onDone();
      return;
    }
    // Never finalize team initialization while installs are still running; defer until they finish
    // so every newly installed agent joins the team and receives its rule file.
    if (installing) {
      scheduleOnboardingTeamAction(environmentId, { mode: "skip" });
      props.onDone();
      return;
    }
    if (team === null) {
      props.onDone();
      return;
    }
    clearPendingOnboardingTeamAction();
    void run(
      gt`Turning on the team…`,
      async () => {
        const result = await apply({
          environmentId,
          input: {
            mode: "skip",
            expectedVersion: team.configVersion,
            installedInstanceIds: [...installedIds],
          },
        });
        return result._tag === "Success" ? handle(result.value) : null;
      },
      props.onDone,
    );
  };

  const outcomeAlert =
    outcome === null ? null : (
      <p className="stepnote error" role="alert">
        <TriangleAlertIcon aria-hidden="true" />
        <span>
          {outcome.kind === "conflict"
            ? gt`The team settings changed elsewhere. They are refreshed with your choices kept; confirm again.`
            : outcome.kind === "needsLead"
              ? gt`Set up a lead first. The rules are not in effect yet.`
              : outcome.kind === "syncFailed"
                ? gt`Saved. The rules are waiting to sync.`
                : gt`Saved, but these rule files were not written: ${{ files: "files" in outcome ? outcome.files.join("、") : "" }}`}
        </span>
      </p>
    );

  // A team the user already set up stays; if a sync failure is pending from auto-skip, keep Retry.
  if (team?.status === "unchanged") {
    return (
      <TaskSheet
        chapter={2}
        heading={gt`Confirm the team`}
        sub={gt`Your current team is kept. Change it any time under Team.`}
        onBack={props.onBack}
        busy={busy}
        extra={
          canApply && retryVersion !== null ? (
            <button type="button" className="textbtn" onClick={props.onDone}>
              <T>Skip</T>
            </button>
          ) : null
        }
        cta={
          canApply && retryVersion !== null
            ? { label: <T>Retry sync</T>, onClick: () => retry(retryVersion) }
            : { label: gt`Continue`, onClick: props.onDone }
        }
      >
        <ExistingTeam environmentId={environmentId} />
        {outcomeAlert}
      </TaskSheet>
    );
  }

  if (team !== null && leads.length === 0) {
    const sample = [
      [gt`Claude · Lead`, gt`Breaks down tasks, assigns work, sums up results`, "claudeAgent"],
      [gt`Codex · Code`, gt`Builds pages and features`, "codex"],
      [gt`Antigravity · Design`, gt`Interface design and interactive prototypes`, "antigravity"],
      [gt`DeepSeek · Research`, gt`Gathers and organizes material`, "deepseek"],
    ] as const;
    return (
      <TaskSheet
        chapter={2}
        heading={gt`Preview a recommended team`}
        sub={gt`This is a sample team. Install an agent that can lead, then adjust the team to your real members.`}
        onBack={props.onBack}
        cta={{ label: gt`Keep learning`, onClick: props.onDone }}
      >
        <div className="summary">
          {sample.map(([title, detail, key]) => {
            const agent = ONBOARDING_AGENTS.find((item) => item.key === key)!;
            return (
              <div key={key} className="row">
                <span className="brand" aria-hidden="true">
                  <agent.Icon />
                </span>
                <div className="grow">
                  <strong>{title}</strong>
                  <div className="mut">{detail}</div>
                </div>
              </div>
            );
          })}
        </div>
        <p className="stepnote">
          <TriangleAlertIcon aria-hidden="true" />
          <T>The lead is not set up yet, so the rules are not in effect.</T>
        </p>
      </TaskSheet>
    );
  }

  const leadSelect = (
    <select
      className="sel"
      aria-label={gt`Lead agent`}
      value={lead ?? ""}
      disabled={!canApply || retryVersion !== null}
      onChange={(event) => {
        const next = event.target.value;
        updateOnboardingDrafts({
          teamLeadChoice: next,
          ...(lead !== null ? { teamRoleChoices: { ...roleChoices, [lead]: roleOf(next) } } : {}),
        });
      }}
    >
      {leads.map((provider) => (
        <option key={provider.instanceId} value={provider.instanceId}>
          {labelFor(provider.instanceId, provider.agentKey)}
        </option>
      ))}
    </select>
  );

  return (
    <TaskSheet
      chapter={2}
      heading={gt`Confirm the team`}
      sub={
        installing
          ? gt`A team is recommended from the agents you chose; they are still installing in the background.`
          : gt`A team is recommended from the agents installed now. Change the lead or adjust member roles.`
      }
      onBack={props.onBack}
      busy={busy}
      extra={
        canApply &&
        (retryVersion !== null || (query.error === null && (team !== null || installing))) ? (
          <button type="button" className="textbtn" onClick={skip}>
            <T>Skip</T>
          </button>
        ) : null
      }
      cta={
        canApply && retryVersion !== null
          ? { label: <T>Retry sync</T>, onClick: () => retry(retryVersion) }
          : canApply && query.error === null
            ? {
                label: gt`Confirm and turn on`,
                disabled: (!installing && team === null) || lead === null,
                onClick: confirm,
              }
            : { label: gt`Continue`, onClick: props.onDone }
      }
    >
      <div className="summary">
        <div className="row">
          {lead === null ? (
            <span className="brand" />
          ) : (
            <AgentMark instanceId={lead} providers={providers} instances={instances} />
          )}
          <div className="grow">
            <strong>
              <T>Lead</T>
            </strong>
            <div className="mut">
              <T>Takes requests, assigns tasks, sums up results</T>
            </div>
          </div>
          {leadSelect}
        </div>
        {!installing && team === null ? null : members.length === 0 ? (
          <p className="mut" style={{ padding: "18px 0" }}>
            <T>
              Only the lead for now; it can finish tasks on its own. Add members later under Team.
            </T>
          </p>
        ) : (
          members.map((member) => {
            const name = labelFor(member.instanceId, member.agentKey);
            return (
              <div key={member.instanceId} className="row">
                <AgentMark
                  instanceId={member.instanceId}
                  providers={providers}
                  instances={instances}
                />
                <div className="grow">
                  <strong>{name}</strong>
                </div>
                <select
                  className="sel"
                  aria-label={gt`${{ name }} role`}
                  value={roleOf(member.instanceId)}
                  disabled={!canApply || retryVersion !== null}
                  onChange={(event) =>
                    updateOnboardingDrafts({
                      teamRoleChoices: {
                        ...roleChoices,
                        [member.instanceId]: event.target.value as VibeBossOnboardingRole,
                      },
                    })
                  }
                >
                  {ROLES.map((role) => (
                    <option key={role} value={role}>
                      {roleLabel(role)}
                    </option>
                  ))}
                </select>
              </div>
            );
          })
        )}
      </div>
      <p className="stepnote">
        <ScrollIcon aria-hidden="true" />
        <T>The lead's default rules are ready. Redefine them later with Guided setup.</T>
      </p>
      {query.error ? (
        <p className="stepnote error" role="alert">
          {query.error}
        </p>
      ) : null}
      {outcomeAlert}
    </TaskSheet>
  );
}

function ExistingTeam({ environmentId }: Pick<ActionPageProps, "environmentId">) {
  const { providers, instances } = useOnboardingProviders(environmentId);
  const state = useEnvironmentQuery(vibeBossEnvironment.state({ environmentId, input: {} })).data;
  if (state === null) return null;
  const leadId = state.config.lead.providerInstanceId;
  return (
    <div className="summary">
      {leadId ? (
        <div className="row">
          <AgentMark instanceId={leadId} providers={providers} instances={instances} />
          <div className="grow">
            <strong>
              <T>Lead</T>
            </strong>
            <div className="mut">{instanceName(leadId, providers)}</div>
          </div>
        </div>
      ) : null}
      {state.config.members.map((member) => (
        <div key={member.id} className="row">
          <AgentMark
            instanceId={member.providerInstanceId}
            providers={providers}
            instances={instances}
          />
          <div className="grow">
            <strong>{member.name}</strong>
            {member.note ? <div className="mut">{member.note}</div> : null}
          </div>
        </div>
      ))}
    </div>
  );
}
