import {
  memberSpeedChoice,
  type VibeBossConfig,
  type VibeBossMember,
} from "@t3tools/contracts/vibeboss";
import { isSyncMemberUnconfigured } from "@t3tools/contracts/vibebossSync";
import { T, useGT } from "gt-react";
import { PlusIcon, UserRoundIcon, WaypointsIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SettingsInertControl } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  MemberLevelSelect,
  ModelSelect,
  NoteField,
  effortLevels,
  memberModel,
} from "./MemberFields";
import { SuperAgentModelSelects } from "./superAgent/settings/SuperAgentModelSelects";
import type { SuperAgentConfig } from "./superAgent/settings/useSuperAgentConfig";
import { ProviderSelect, renameMention, useEnabledProviders } from "./VibeBossShared";

const labels = {
  name: <T>Name</T>,
  agent: <T>Agent</T>,
  model: <T>Model</T>,
  effort: <T context="reasoning effort level of a model">Effort</T>,
  note: <T>Note</T>,
};

// The fixed columns take 44rem before the note. Stack fields when the table runs out of room.
const roleRow =
  "border-t @max-4xl:grid @max-4xl:grid-cols-[minmax(0,1fr)_auto] @max-4xl:items-center @max-4xl:gap-3 @max-4xl:p-3 @max-4xl:first:border-t-0";

function TableHeader() {
  const cell = "px-2 pt-3 pb-2 text-left font-normal text-muted-foreground text-xs first:pl-4";
  return (
    <>
      <colgroup className="@max-4xl:hidden">
        <col className="w-36" />
        <col className="w-48" />
        <col className="w-48" />
        <col className="w-32" />
        <col />
        <col className="w-12" />
      </colgroup>
      <thead className="@max-4xl:hidden">
        <tr>
          {Object.entries(labels).map(([field, label]) => (
            <th key={field} className={cell}>
              {label}
            </th>
          ))}
          <th className={cell} />
        </tr>
      </thead>
    </>
  );
}

function Cell({ field, children }: { field?: keyof typeof labels; children?: ReactNode }) {
  if (!field) {
    return (
      <td className="col-start-2 row-start-1 align-middle @4xl:py-2 @4xl:pr-3 @4xl:pl-2">
        {children}
      </td>
    );
  }
  return (
    <td className="min-w-0 items-center gap-2 align-middle not-first:col-span-full @max-4xl:grid @max-4xl:grid-cols-[3.5rem_minmax(0,1fr)] @4xl:p-2 @4xl:first:pl-4">
      <span className="wrap-anywhere text-muted-foreground text-xs @4xl:hidden">
        {labels[field]}
      </span>
      {children}
    </td>
  );
}

/** A product name, the same in every language. */
const SUPER_AGENT_NAME = "Super Agent";

/** The Super Agent stands above the lead. Its model is the one in its settings. */
function SuperAgentRow({ config }: { readonly config: SuperAgentConfig }) {
  const gt = useGT();
  const fields = ["agent", "model", "effort"] as const;
  return (
    <tr className={roleRow}>
      <Cell field="name">
        <span className="flex items-center gap-2 font-medium">
          <WaypointsIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {SUPER_AGENT_NAME}
        </span>
      </Cell>
      {fields.map((field) => (
        <Cell key={field} field={field}>
          {config.locked === undefined ? (
            <SuperAgentModelSelects withIcon config={config} field={field} className="w-full" />
          ) : (
            <SettingsInertControl reason={config.locked}>
              <SuperAgentModelSelects withIcon config={config} field={field} className="w-full" />
            </SettingsInertControl>
          )}
        </Cell>
      ))}
      <Cell field="note">
        <span className="text-muted-foreground">{gt`Hands out tasks, sums up results`}</span>
      </Cell>
      <Cell />
    </tr>
  );
}

const NAME_PATTERN = /^[\p{L}\p{N}_-]+$/u;

/** Names that cannot be saved: empty, odd characters, or used twice. */
export function invalidMemberName(config: VibeBossConfig, name: string): boolean {
  return (
    !NAME_PATTERN.test(name) || config.members.filter((member) => member.name === name).length > 1
  );
}

/** The lead and members tables at the top of the Roles & rules page. */
export function RolesSection({
  superAgent,
  config,
  update,
}: {
  superAgent: SuperAgentConfig;
  config: VibeBossConfig;
  update: (next: Partial<VibeBossConfig>) => void;
}) {
  const gt = useGT();
  const providers = useEnabledProviders();
  const invalidName = (name: string) => invalidMemberName(config, name);

  const updateMember = (member: VibeBossMember, next: VibeBossMember) => {
    update({
      members: config.members.map((item) => (item.id === member.id ? next : item)),
      leadRules: renameMention(config.leadRules, member.name, next.name),
    });
  };

  const providerOf = (member: VibeBossMember) =>
    providers.find((provider) => provider.instanceId === member.providerInstanceId);

  return (
    <>
      <section className="@container overflow-hidden rounded-xl border">
        <table className="w-full table-fixed text-sm @max-4xl:block">
          <TableHeader />
          <tbody className="@max-4xl:block">
            <SuperAgentRow config={superAgent} />
            <tr className={roleRow}>
              <Cell field="name">
                <span className="flex items-center gap-2 font-medium">
                  <UserRoundIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <T>Lead</T>
                </span>
              </Cell>
              <Cell field="agent">
                <ProviderSelect
                  value={config.lead.providerInstanceId}
                  providers={providers}
                  onChange={(providerInstanceId) =>
                    update({ lead: { ...config.lead, providerInstanceId } })
                  }
                />
              </Cell>
              <Cell field="model">
                <span className="text-muted-foreground text-xs @4xl:px-2">
                  <T>Picked in the chat</T>
                </span>
              </Cell>
              <Cell field="effort">
                <span className="text-muted-foreground text-xs @4xl:px-2">
                  <T>In the chat</T>
                </span>
              </Cell>
              <Cell field="note">
                <NoteField
                  value={config.lead.note}
                  onChange={(note) => update({ lead: { ...config.lead, note } })}
                />
              </Cell>
              <Cell />
            </tr>
          </tbody>
        </table>
      </section>

      <section className="@container overflow-hidden rounded-xl border">
        <table className="w-full table-fixed text-sm @max-4xl:block">
          <TableHeader />
          <tbody className="@max-4xl:block">
            {config.members.map((member) => (
              <tr key={member.id} className={roleRow}>
                <Cell field="name">
                  <Input
                    size="sm"
                    aria-label={gt`Name`}
                    aria-invalid={invalidName(member.name)}
                    value={member.name}
                    placeholder="worker"
                    onChange={(event) =>
                      updateMember(member, { ...member, name: event.target.value.trim() })
                    }
                  />
                </Cell>
                <Cell field="agent">
                  <ProviderSelect
                    value={member.providerInstanceId}
                    providers={providers}
                    onChange={(providerInstanceId) =>
                      // Models and levels belong to one agent; start fresh on a swap.
                      updateMember(member, {
                        id: member.id,
                        name: member.name,
                        note: member.note,
                        providerInstanceId,
                        model: "",
                        effort: "",
                      })
                    }
                  />
                </Cell>
                <Cell field="model">
                  <ModelSelect
                    name={member.name}
                    provider={providerOf(member)}
                    disabled={isSyncMemberUnconfigured(member)}
                    value={member.model}
                    onChange={(model) => {
                      const next = memberModel(providerOf(member), model);
                      const keep = effortLevels(next).some((level) => level.id === member.effort);
                      const was = memberSpeedChoice(
                        memberModel(providerOf(member), member.model)?.capabilities
                          ?.optionDescriptors,
                        member.speed,
                      );
                      // Tiers can differ by id ("priority", "fast") or by name; either carries over.
                      const nextDescriptors = next?.capabilities?.optionDescriptors;
                      const speed = (
                        memberSpeedChoice(nextDescriptors, member.speed) ??
                        memberSpeedChoice(nextDescriptors, was?.label)
                      )?.id;
                      const { speed: _speed, ...rest } = member;
                      updateMember(member, {
                        ...rest,
                        model,
                        effort: keep ? member.effort : "",
                        ...(speed === undefined ? {} : { speed }),
                      });
                    }}
                  />
                </Cell>
                <Cell field="effort">
                  <MemberLevelSelect
                    name={member.name}
                    model={memberModel(providerOf(member), member.model)}
                    effort={member.effort}
                    speed={member.speed}
                    onChange={({ effort, speed }) => {
                      const { speed: _speed, ...rest } = member;
                      updateMember(member, {
                        ...rest,
                        effort,
                        ...(speed === undefined ? {} : { speed }),
                      });
                    }}
                  />
                </Cell>
                <Cell field="note">
                  <NoteField
                    value={member.note}
                    onChange={(note) => updateMember(member, { ...member, note })}
                  />
                </Cell>
                <Cell>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Remove ${{ name: member.name }}`}
                    onClick={() =>
                      update({
                        members: config.members.filter((item) => item.id !== member.id),
                      })
                    }
                  >
                    <XIcon />
                  </Button>
                </Cell>
              </tr>
            ))}
            <tr className="border-t @max-4xl:block">
              <td colSpan={6} className="px-2 py-2 @max-4xl:block">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    update({
                      members: [
                        ...config.members,
                        {
                          id: `member-${Date.now().toString(36)}`,
                          name: `worker${config.members.length + 1}`,
                          providerInstanceId: providers[0]?.instanceId ?? "codex",
                          model: "",
                          effort: "",
                          note: "",
                        },
                      ],
                    })
                  }
                >
                  <PlusIcon />
                  <T>Add member</T>
                </Button>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </>
  );
}
