import { clockHour } from "@t3tools/client-runtime/vibeboss-super-agent";
import type { SuperAgentAutoStart } from "@t3tools/contracts/vibebossSuperAgent";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { BrainIcon, ListChecksIcon } from "lucide-react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { PHONE_MARGINS, SavingMark, SettingLine, SettingLink, SettingSelect } from "./parts";
import { SuperAgentDriverIcon, SuperAgentModelSelects } from "./SuperAgentModelSelects";
import { useGlobalMemoryCount } from "./useGlobalMemoryCount";
import { type SuperAgentConfig, useSuperAgentConfig } from "./useSuperAgentConfig";

const FROM_HOURS = [21, 22, 23] as const;
const TO_HOURS = [6, 7, 8] as const;
const KEEP_PERCENTS = [10, 20, 30, 40] as const;
const AT_ONCE = [1, 2, 3] as const;
const PAUSE_AT = [3, 5, 8] as const;

export type SuperAgentSettingsPage = "taskCards" | "access" | "memory";

export function SuperAgentSettings() {
  const navigate = useNavigate();
  const config = useSuperAgentConfig();
  const memoryCount = useGlobalMemoryCount();
  return (
    <SettingsPageContainer className={PHONE_MARGINS}>
      <SuperAgentSettingsView
        config={config}
        memoryCount={memoryCount}
        onOpen={(page) => {
          if (page === "taskCards") void navigate({ to: "/settings/task-cards" });
          else if (page === "access") {
            void navigate({ to: "/settings/access", hash: "super-agent-host" });
          } else void navigate({ to: "/settings/memory" });
        }}
      />
    </SettingsPageContainer>
  );
}

export function SuperAgentSettingsView({
  config,
  memoryCount,
  onOpen,
}: {
  readonly config: SuperAgentConfig;
  /** Null while it is not known. */
  readonly memoryCount: number | null;
  readonly onOpen: (page: SuperAgentSettingsPage) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const { autoStart, locked, saving, computer } = config;
  const set = (patch: Partial<SuperAgentAutoStart>) =>
    void config.save({ autoStart: { ...autoStart, ...patch } });
  if (config.loading) return <SettingsLoadingNotice />;
  const mark = <SavingMark saving={saving} label={gt`Saving`} />;
  const tasks = (count: number) =>
    gt({ context: "a number of tasks in a picker" })`${{ count }} tasks`;

  return (
    <>
      <SettingsSection id="super-agent-model" title={gt`Model`} titleAction={mark}>
        <SettingLine
          icon={<SuperAgentDriverIcon config={config} />}
          title={gt`Agent`}
          locked={locked}
        >
          <SuperAgentModelSelects config={config} field="agent" />
        </SettingLine>
        <SettingLine
          title={gt`Model`}
          description={gt`It hands out work and sums up results, so a light model is enough`}
          locked={locked}
        >
          <SuperAgentModelSelects config={config} field="model" />
        </SettingLine>
        <SettingLine
          title={gt({ context: "reasoning effort level of a model" })`Effort`}
          locked={locked}
        >
          <SuperAgentModelSelects config={config} field="effort" />
        </SettingLine>
      </SettingsSection>
      <SettingsSection title={gt({ context: "handing out work" })`Dispatch`}>
        <SettingLink
          icon={<ListChecksIcon aria-hidden className="size-4" />}
          title={m(setting("task-card-gates").title)}
          detail={gt`Task cards`}
          onOpen={() => onOpen("taskCards")}
        />
        {computer === null ? null : (
          <SettingLink
            icon={<EnvironmentMachineIcon kind={computer.kind} aria-hidden className="size-4" />}
            title={gt`Runs on ${{ computer: computer.label }}`}
            detail={gt`Sharing & access`}
            onOpen={() => onOpen("access")}
          />
        )}
      </SettingsSection>
      <SettingsSection {...setting("super-agent-auto-start")}>
        <SettingLine
          title={gt({ context: "verb: turn a feature on" })`Enable`}
          description={gt`Picks tasks you already agreed to from “Waiting”`}
          locked={locked}
        >
          <Switch
            checked={autoStart.enabled}
            disabled={saving}
            aria-label={gt`Start tasks automatically`}
            onCheckedChange={(enabled) => set({ enabled })}
          />
        </SettingLine>
        <div
          inert={!autoStart.enabled || locked !== undefined}
          className={cn(
            "divide-y divide-border/50",
            (!autoStart.enabled || locked !== undefined) && "opacity-45",
          )}
        >
          <SettingLine title={gt({ context: "hours of the day" })`Hours`}>
            <SettingSelect
              label={gt({ context: "hours of the day" })`From`}
              className="w-23"
              value={autoStart.fromHour}
              display={clockHour(autoStart.fromHour)}
              disabled={saving}
              options={FROM_HOURS.map((hour) => ({ value: hour, label: clockHour(hour) }))}
              onChange={(fromHour) => set({ fromHour })}
            />
            <span className="text-muted-foreground text-sm">
              {gt({ context: "between two times: 23:00 to 07:00" })`to`}
            </span>
            <SettingSelect
              label={gt({ context: "hours of the day" })`Until`}
              className="w-23"
              value={autoStart.toHour}
              display={clockHour(autoStart.toHour)}
              disabled={saving}
              options={TO_HOURS.map((hour) => ({ value: hour, label: clockHour(hour) }))}
              onChange={(toHour) => set({ toHour })}
            />
          </SettingLine>
          <SettingLine title={gt`Keep at least this much of each agent's quota`}>
            <SettingSelect
              label={gt`Keep at least this much of each agent's quota`}
              className="w-23"
              value={autoStart.keepQuotaPercent}
              disabled={saving}
              options={KEEP_PERCENTS.map((percent) => ({ value: percent, label: `${percent}%` }))}
              onChange={(keepQuotaPercent) => set({ keepQuotaPercent })}
            />
          </SettingLine>
          <SettingLine title={gt`At most at the same time`}>
            <SettingSelect
              label={gt`At most at the same time`}
              className="w-23"
              value={autoStart.maxAtOnce}
              disabled={saving}
              options={AT_ONCE.map((count) => ({
                value: count,
                label:
                  count === 1
                    ? gt({ context: "a number of tasks in a picker" })`1 task`
                    : tasks(count),
              }))}
              onChange={(maxAtOnce) => set({ maxAtOnce })}
            />
          </SettingLine>
          <SettingLine title={gt`Pause when more than this many wait for you`}>
            <SettingSelect
              label={gt`Pause when more than this many wait for you`}
              className="w-23"
              value={autoStart.pauseWhenWaitingForUser}
              disabled={saving}
              options={PAUSE_AT.map((count) => ({ value: count, label: tasks(count) }))}
              onChange={(pauseWhenWaitingForUser) => set({ pauseWhenWaitingForUser })}
            />
          </SettingLine>
        </div>
      </SettingsSection>
      <SettingsSection title={gt`Global memory`}>
        <SettingLink
          id="super-agent-memory"
          icon={<BrainIcon aria-hidden className="size-4" />}
          title={gt`Manage global memory`}
          detail={
            memoryCount === null
              ? null
              : memoryCount === 1
                ? gt({ context: "sentences kept in memory" })`1 entry`
                : gt({ context: "sentences kept in memory" })`${{ count: memoryCount }} entries`
          }
          onOpen={() => onOpen("memory")}
        />
      </SettingsSection>
    </>
  );
}
