/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import type {
  ProviderInstanceId,
  VibeBossApplyOnboardingTeamResult,
  VibeBossOnboardingRole,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ScrollIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { TaskSheet, useBusy, type ActionPageProps } from "./VibeBossOnboardingActions";
import {
  AgentMark,
  instanceName,
  ONBOARDING_AGENTS,
  useOnboardingProviders,
} from "./VibeBossOnboardingAgents";
import { summarizeInstalls, useInstallProgress } from "./VibeBossOnboardingInstalls";
import { onboardingTeamAtom } from "./VibeBossOnboardingTeam";
import { settleOnboardingTeam, useOnboardingStore } from "./VibeBossOnboardingStore";

const ROLES: ReadonlyArray<VibeBossOnboardingRole> = ["代码", "设计", "调研", "文本", "前端"];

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
  const { environmentId } = props;
  const { providers, instances } = useOnboardingProviders(environmentId);
  const installedIds = useOnboardingStore((state) => state.installedIds);
  const installs = useOnboardingStore((state) => state.installs);
  const installing = summarizeInstalls(installs, useInstallProgress()).active;
  const query = useEnvironmentQuery(onboardingTeamAtom(environmentId, installedIds));
  const team = query.data;
  const canApply = useAtomValue(
    vibeBossEnvironment.applyOnboardingTeam.permissionAtom(environmentId),
  );
  const apply = useAtomCommand(vibeBossEnvironment.applyOnboardingTeam);
  const { busy, run } = useBusy();
  const [leadChoice, setLeadChoice] = useState<string | null>(null);
  const [roleChoices, setRoleChoices] = useState<Readonly<Record<string, VibeBossOnboardingRole>>>(
    {},
  );
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const leads = team?.providers.filter((provider) => provider.canLead) ?? [];
  const lead =
    leadChoice !== null && leads.some((provider) => provider.instanceId === leadChoice)
      ? leadChoice
      : (team?.leadInstanceId ?? null);
  const members = team?.providers.filter((provider) => provider.instanceId !== lead) ?? [];
  const roleOf = (instanceId: string) =>
    roleChoices[instanceId] ??
    team?.providers.find((provider) => provider.instanceId === instanceId)?.role ??
    "代码";

  const handle = (result: VibeBossApplyOnboardingTeamResult): string | null => {
    appAtomRegistry.refresh(vibeBossEnvironment.state({ environmentId, input: {} }));
    switch (result.status) {
      case "unchanged":
        settleOnboardingTeam();
        query.refresh();
        return null;
      case "success":
        settleOnboardingTeam();
        setOutcome(null);
        return gt`The team is now in effect.`;
      case "conflict":
        query.refresh();
        setOutcome({ kind: "conflict" });
        return null;
      case "needsLead":
        query.refresh();
        setOutcome({ kind: "needsLead" });
        return null;
      default:
        settleOnboardingTeam();
        setOutcome({
          kind: result.status,
          version: result.configVersion,
          files: result.pendingFiles,
        });
        return null;
    }
  };

  const confirm = () => {
    if (team === null || lead === null) return;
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

  const skip = () => {
    if (retryVersion !== null) {
      props.onDone();
      return;
    }
    if (team === null || !canApply) {
      props.onDone();
      return;
    }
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

  // A team the user already set up stays; the guide only shows it.
  if (team?.status === "unchanged") {
    return (
      <TaskSheet
        chapter={2}
        heading={gt`Confirm the team`}
        sub={gt`Your current team is kept. Change it any time under Team.`}
        onBack={props.onBack}
        cta={{ label: gt`Continue`, onClick: props.onDone }}
      >
        <ExistingTeam environmentId={environmentId} />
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

  const retryVersion = outcome && "version" in outcome ? outcome.version : null;
  const leadSelect = (
    <select
      className="sel"
      aria-label={gt`Lead agent`}
      value={lead ?? ""}
      disabled={!canApply || retryVersion !== null}
      onChange={(event) => {
        const next = event.target.value;
        if (lead !== null) setRoleChoices({ ...roleChoices, [lead]: roleOf(next) });
        setLeadChoice(next);
      }}
    >
      {leads.map((provider) => (
        <option key={provider.instanceId} value={provider.instanceId}>
          {instanceName(provider.instanceId, providers)}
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
        canApply && (retryVersion !== null || (query.error === null && team !== null)) ? (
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
                disabled: team === null || lead === null,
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
        {team === null ? null : members.length === 0 ? (
          <p className="mut" style={{ padding: "18px 0" }}>
            <T>
              Only the lead for now; it can finish tasks on its own. Add members later under Team.
            </T>
          </p>
        ) : (
          members.map((member) => {
            const name = instanceName(member.instanceId, providers);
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
                    setRoleChoices({
                      ...roleChoices,
                      [member.instanceId]: event.target.value as VibeBossOnboardingRole,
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
      {outcome === null ? null : (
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
      )}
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
