/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { FolderIcon, FolderOpenIcon, FolderPlusIcon } from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { newProjectId } from "../../lib/utils";
import { resolveAppModelSelectionForInstance } from "../../modelSelection";
import { readProjects, waitForProject } from "../../state/entities";
import { filesystemEnvironment } from "../../state/filesystem";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { TaskSheet, useBusy, type ActionPageProps } from "./VibeBossOnboardingActions";
import { useOnboardingProviders } from "./VibeBossOnboardingAgents";

const QUIET = { reportFailure: false, reportDefect: false } as const;

/**
 * Chapter 7: a folder under the computer's projects folder becomes the first project, and its first
 * thread opens on the lead chosen in chapter 2.
 */
export function ProjectPage(props: ActionPageProps) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = props;
  const config = useAtomValue(environmentServerConfigsAtom).get(environmentId);
  const root = config?.newProjectsRoot ?? null;
  const separator = root?.includes("\\") ? "\\" : "/";
  const settings = useEnvironmentSettings(environmentId);
  const { providers } = useOnboardingProviders(environmentId);
  const rulesQuery = useEnvironmentQuery(vibeBossEnvironment.state({ environmentId, input: {} }));
  const rules = rulesQuery.data;
  const canCreate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const createProject = useAtomCommand(projectEnvironment.create, QUIET);
  const handleNewThread = useNewThreadHandler();
  const { busy, run } = useBusy();
  const [picked, setPicked] = useState(false);
  const [name, setName] = useState(() => gt`My first project`);
  const [existing, setExisting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const browse = useEnvironmentQuery(
    picked && root !== null
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: root.endsWith(separator) ? root : `${root}${separator}` },
        })
      : null,
  );
  const folders = browse.data?.entries ?? [];
  const chosen = existing ?? folders[0]?.name ?? "";
  const folder = picked ? chosen : name.trim();
  const valid = folder !== "" && !/[\\/]/.test(folder) && folder !== "." && folder !== "..";

  const choose = (next: boolean) => {
    setPicked(next);
    setError(null);
  };

  const open = async (): Promise<string | null> => {
    if (root === null) return null;
    const cwd = `${root.replace(/[\\/]+$/, "")}${separator}${folder}`;
    const known = findProjectByPath(
      readProjects().filter((project) => project.environmentId === environmentId),
      cwd,
    );
    let projectId = known?.id;
    if (projectId === undefined) {
      const id = newProjectId();
      const created = await createProject({
        environmentId,
        input: {
          projectId: id,
          title: inferProjectTitleFromPath(cwd),
          workspaceRoot: cwd,
          createWorkspaceRootIfMissing: true,
          defaultModelSelection: null,
        },
      });
      if (created._tag === "Failure") {
        setError(thrownErrorMessage(squashAtomCommandFailure(created), messages) ?? null);
        return null;
      }
      projectId = id;
    }
    const ref = scopeProjectRef(environmentId, projectId);
    const opened = await waitForProject(ref)
      .then(() => handleNewThread(ref, { replace: true }))
      .catch(() => null);
    if (opened === null) {
      setError(gt`VibeBoss could not open a new thread.`);
      return null;
    }
    const lead = providers.find(
      (item) =>
        item.enabled && item.installed && item.instanceId === rules?.config.lead.providerInstanceId,
    )?.instanceId;
    const model =
      lead === undefined
        ? null
        : resolveAppModelSelectionForInstance(lead, settings, providers, null);
    if (lead !== undefined && model !== null) {
      useComposerDraftStore
        .getState()
        .setModelSelection(opened.draftId, createModelSelection(lead, model), {
          explicit: true,
          replaceOptions: true,
        });
    }
    return gt`Project opened.`;
  };

  const submit = () => {
    setError(null);
    void run(gt`Opening the project…`, open, props.onDone);
  };

  return (
    <TaskSheet
      chapter={7}
      heading={gt`Choose a project folder`}
      sub={gt`Your team's work and project memory are saved in this folder.`}
      onBack={props.onBack}
      busy={busy}
      cta={
        canCreate && root !== null
          ? {
              label: picked ? gt`Open and start chatting` : gt`Create and start chatting`,
              disabled: !valid || rulesQuery.isPending,
              onClick: submit,
            }
          : null
      }
    >
      {root === null || !canCreate ? (
        <p className="mut">
          <T>This connection cannot add projects.</T>
        </p>
      ) : (
        <>
          <div className="slotrow">
            <button
              type="button"
              className={picked ? "btn" : "btn on"}
              aria-pressed={!picked}
              onClick={() => choose(false)}
            >
              <FolderPlusIcon aria-hidden="true" />
              <T>New folder</T>
            </button>
            <button
              type="button"
              className={picked ? "btn on" : "btn"}
              aria-pressed={picked}
              onClick={() => choose(true)}
            >
              <FolderOpenIcon aria-hidden="true" />
              <T>Choose an existing folder</T>
            </button>
          </div>
          {picked ? (
            folders.length > 0 ? (
              <div className="summary">
                {folders.map((entry) => (
                  <label key={entry.fullPath} className="row">
                    <FolderIcon aria-hidden="true" />
                    <span className="grow">{entry.name}</span>
                    <input
                      type="radio"
                      name="directory"
                      value={entry.name}
                      checked={chosen === entry.name}
                      onChange={() => setExisting(entry.name)}
                    />
                  </label>
                ))}
              </div>
            ) : browse.isPending ? null : (
              <p className="mut">
                <T>There are no folders here yet. Create a new one.</T>
              </p>
            )
          ) : (
            <div>
              <label className="mut" htmlFor="vb-onb-folder">
                <T>Folder name</T>
              </label>
              <input
                id="vb-onb-folder"
                type="text"
                style={{ marginTop: 7 }}
                maxLength={60}
                value={name}
                placeholder={gt`Enter a folder name`}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
          )}
          <span className="stepnote">
            <FolderIcon aria-hidden="true" />
            {root}
            {folder === "" ? null : ` ${separator} ${folder}`}
          </span>
          {error === null ? null : <p className="stepnote error">{error}</p>}
        </>
      )}
    </TaskSheet>
  );
}
