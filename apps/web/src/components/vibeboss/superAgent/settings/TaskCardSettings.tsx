import { taskCardGateDifferences } from "@t3tools/client-runtime/vibeboss-super-agent";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_TASK_CARD_SETTINGS,
  type TaskCardGate,
  type TaskCardSettings as Settings,
  type TaskCardSettingsPatch,
  type TaskCardSize,
} from "@t3tools/contracts/vibebossTaskCards";
import { useGT } from "gt-react";
import { useState } from "react";

import {
  SettingsLoadingNotice,
  SettingsPageContainer,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";
import { Button } from "~/components/ui/button";
import { PHONE_MARGINS, SavingMark, SettingLine, SettingSelect } from "./parts";
import css from "./taskGates.module.css";
import { TaskGateMatrix } from "./TaskGateMatrix";
import { type TaskCardSettingsChange, useTaskCardSettings } from "./useTaskCardSettings";

/** The Super Agent's own project never holds task work. */
const SUPER_AGENT_PROJECT = "vibeboss-super-agent";

export interface TaskCardSettingsProject {
  readonly key: string;
  readonly name: string;
  /** Its id where `settings` come from. */
  readonly projectId: ProjectId;
  readonly settings: Settings;
}

export interface TaskCardSettingsActions {
  readonly setGate: (
    project: string | null,
    gate: TaskCardGate,
    size: TaskCardSize,
    ask: boolean,
  ) => void;
  readonly resetProject: (project: string) => void;
  readonly setDirectCards: (directCards: Settings["directCards"]) => void;
  readonly setRetries: (retries: Settings["retries"]) => void;
}

export function TaskCardSettings() {
  const store = useTaskCardSettings();
  const groups = useSettingsProjectGroups();
  const everywhere = (patch: TaskCardSettingsPatch) =>
    store.save(new Map(store.computers.map(({ environmentId }) => [environmentId, patch])));
  const online = new Set(store.computers.map(({ environmentId }) => environmentId));
  const members = groups.flatMap((group) => {
    const reachable = group.memberProjects.filter(
      (member) => online.has(member.environmentId) && member.id !== SUPER_AGENT_PROJECT,
    );
    return reachable.length > 0 ? [{ group, reachable }] : [];
  });
  const projects = members.flatMap(({ group, reachable }): TaskCardSettingsProject[] => {
    const member = reachable.find((item) => item.environmentId === store.shown) ?? reachable[0]!;
    const settings = store.settingsOf(member.environmentId);
    return settings === null
      ? []
      : [{ key: group.projectKey, name: group.displayName, projectId: member.id, settings }];
  });
  const membersOf = (key: string) =>
    members.find(({ group }) => group.projectKey === key)?.reachable ?? [];

  return (
    <SettingsPageContainer className={PHONE_MARGINS}>
      {store.loading ? (
        <SettingsLoadingNotice />
      ) : (
        <TaskCardSettingsView
          settings={
            (store.shown === null ? null : store.settingsOf(store.shown)) ??
            DEFAULT_TASK_CARD_SETTINGS
          }
          projects={projects}
          locked={store.locked}
          saving={store.saving}
          actions={{
            setGate: (project, gate, size, ask) => {
              if (project === null) {
                return everywhere({ kind: "gate", projectId: null, gate, size, ask });
              }
              const change: TaskCardSettingsChange = new Map(
                membersOf(project).map((member) => [
                  member.environmentId,
                  { kind: "gate", projectId: member.id, gate, size, ask },
                ]),
              );
              store.save(change);
            },
            resetProject: (project) =>
              store.save(
                new Map(
                  membersOf(project).map((member) => [
                    member.environmentId,
                    { kind: "resetProject", projectId: member.id },
                  ]),
                ),
              ),
            setDirectCards: (directCards) => everywhere({ kind: "directCards", directCards }),
            setRetries: (retries) => everywhere({ kind: "retries", retries }),
          }}
        />
      )}
    </SettingsPageContainer>
  );
}

/** Never empty: a picker shows an empty value like a hint. */
const ALL_PROJECTS = "*";

export function TaskCardSettingsView({
  settings,
  projects,
  locked,
  saving,
  actions,
}: {
  readonly settings: Settings;
  readonly projects: ReadonlyArray<TaskCardSettingsProject>;
  readonly locked: string | undefined;
  readonly saving: boolean;
  readonly actions: TaskCardSettingsActions;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const [selected, setSelected] = useState(ALL_PROJECTS);
  const project = projects.find((item) => item.key === selected);
  const differences = (item: TaskCardSettingsProject) =>
    taskCardGateDifferences(item.settings, item.projectId);
  const mark = <SavingMark saving={saving} label={gt`Saving`} />;

  return (
    <>
      {locked === undefined ? null : (
        <p role="status" className="px-3 text-muted-foreground text-sm sm:px-4">
          {locked}
        </p>
      )}
      <SettingsSection
        {...setting("task-card-gates")}
        inlineHeaderAction
        titleAction={mark}
        headerAction={
          <div className={css.actions}>
            {project !== undefined && differences(project) > 0 && locked === undefined ? (
              <Button
                size="compact"
                variant="ghost-muted"
                onClick={(event) => {
                  // The button goes away with the differences. Keep focus beside it.
                  event.currentTarget.parentElement
                    ?.querySelector<HTMLElement>("[data-slot=select-trigger]")
                    ?.focus();
                  actions.resetProject(project.key);
                }}
              >
                {gt`Reset to inherited value`}
              </Button>
            ) : null}
            <SettingSelect
              label={gt`Project these steps apply to`}
              className="w-40"
              value={project?.key ?? ALL_PROJECTS}
              options={[
                {
                  value: ALL_PROJECTS,
                  label: gt({ context: "which projects a setting covers" })`All projects`,
                },
                ...projects.map((item) => {
                  const count = differences(item);
                  return {
                    value: item.key,
                    label:
                      count === 0
                        ? item.name
                        : count === 1
                          ? gt`${{ project: item.name }}, 1 different`
                          : gt`${{ project: item.name }}, ${{ count }} different`,
                  };
                }),
              ]}
              onChange={setSelected}
            />
          </div>
        }
      >
        <TaskGateMatrix
          settings={project?.settings ?? settings}
          projectId={project?.projectId ?? null}
          locked={locked}
          onChange={(gate, size, ask) => actions.setGate(project?.key ?? null, gate, size, ask)}
        />
      </SettingsSection>
      <SettingsSection title={gt`Cards and retries`}>
        <SettingLine
          {...setting("task-card-direct")}
          description={gt`A card is made only when the lead hands out work, opens a pull request, or marks its task file as in progress. A quick question or a lookup makes none. With Ask me, each thread asks once`}
          locked={locked}
        >
          <SettingSelect
            label={setting("task-card-direct").title}
            value={settings.directCards}
            options={[
              { value: "auto", label: gt`Make a card` },
              {
                value: "ask",
                label: gt({ context: "a step waits for the user's answer" })`Ask me`,
              },
            ]}
            onChange={actions.setDirectCards}
          />
        </SettingLine>
        <SettingLine
          {...setting("task-card-retries")}
          description={gt`Marked as a problem only when that does not help`}
          locked={locked}
        >
          <SettingSelect
            label={setting("task-card-retries").title}
            value={settings.retries}
            options={[
              { value: 0, label: gt`Do not retry` },
              { value: 1, label: gt({ context: "number of retries" })`Once` },
              { value: 2, label: gt({ context: "number of retries" })`Twice` },
            ]}
            onChange={actions.setRetries}
          />
        </SettingLine>
      </SettingsSection>
    </>
  );
}
