/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type ProviderInstanceId,
  type TextGeneratorConfig,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { BookmarkIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { textGeneratorDisplayName, useTextGenerationTargets } from "../../textGenerators";
import { Success, TaskSheet, useBusy, type ActionPageProps } from "./VibeBossOnboardingActions";
import { useOnboardingStore } from "./VibeBossOnboardingStore";
import { instanceName, useOnboardingProviders } from "./VibeBossOnboardingAgents";

const DEV_REPLAY = "devReplay";

/**
 * Chapter 5: a text generator for personal memory (set up in Settings, then back here), and a
 * memory model from the installed agents for project memory.
 */
export function MemoryPage(props: ActionPageProps) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { environmentId } = props;
  const settings = useEnvironmentSettings(environmentId);
  const { providers } = useOnboardingProviders(environmentId);
  const rulesQuery = useEnvironmentQuery(vibeBossEnvironment.state({ environmentId, input: {} }));
  const rules = rulesQuery.data;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canSaveConfig = useAtomValue(vibeBossEnvironment.saveConfig.permissionAtom(environmentId));
  const canWrite = canWriteSettings && canSaveConfig;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const saveConfig = useAtomCommand(vibeBossEnvironment.saveConfig);
  const { busy, run } = useBusy();
  const generators = Object.entries(settings.textGenerators) as Array<
    [ProviderInstanceId, TextGeneratorConfig]
  >;
  const enabledGenerators = generators.filter(([, config]) => config.enabled);
  const { providers: generatorTargets } = useTextGenerationTargets({
    environmentId,
    settings,
    providers: [],
    projectId: null,
    selections: [],
  });
  const memoryApi = rules?.config.memoryApi;
  const apiGenerator = enabledGenerators.find(([id]) => id === memoryApi?.generatorId);
  const generatorReady = apiGenerator !== undefined && Boolean(memoryApi?.model.trim());

  // A generator added in Settings starts building personal memory with its first model, as the
  // memory settings default to.
  const filledRef = useRef(false);
  const returned = useOnboardingStore(
    (state) => state.startScreen === "task" && state.startChapter === 5,
  );
  const firstTarget = generatorTargets.find((provider) => provider.models.length > 0);
  const fillApi =
    returned && rules !== null && !generatorReady && firstTarget !== undefined && canSaveConfig
      ? {
          version: rules.configVersion,
          generatorId: firstTarget.instanceId,
          model: firstTarget.models[0]?.slug ?? "",
        }
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the generator is added in Settings, outside the guide; personal memory uses it once it shows up
  useEffect(() => {
    if (fillApi === null || fillApi.model === "" || filledRef.current) return;
    filledRef.current = true;
    void saveConfig({
      environmentId,
      input: {
        expectedVersion: fillApi.version,
        patch: { memoryApi: { generatorId: fillApi.generatorId, model: fillApi.model } },
      },
    }).then(() => rulesQuery.refresh());
  }, [environmentId, fillApi, saveConfig, rulesQuery]);

  const models = providers
    .filter(
      (provider) =>
        provider.enabled &&
        provider.installed &&
        provider.supportsTextGeneration !== false &&
        provider.instanceId !== DEV_REPLAY,
    )
    .flatMap((provider) => {
      const model =
        provider.models.find((item) => item.isDefault) ??
        provider.models.find((item) => !item.isLegacy);
      return model
        ? [
            {
              key: `${provider.instanceId}\u0000${model.slug}`,
              instanceId: provider.instanceId,
              slug: model.slug,
              label: `${instanceName(provider.instanceId, providers)} · ${model.name}`,
            },
          ]
        : [];
    });
  const saved = settings.memoryModelSelection;
  const savedKey = saved ? `${saved.instanceId}\u0000${saved.model}` : "";
  const [choice, setChoice] = useState<string | null>(null);
  const selected = choice ?? (models.some((model) => model.key === savedKey) ? savedKey : "");
  const changed = canWrite && selected !== "" && selected !== savedKey;

  const openSettings = (to: "/settings/providers" | "/settings/memory", hash: string) => {
    props.onLeaveForSettings();
    void navigate({ to, hash, search: { machine: environmentId } });
  };

  const saveAndContinue = () => {
    const model = models.find((item) => item.key === selected);
    if (!changed || model === undefined) {
      props.onDone();
      return;
    }
    void run(
      gt`Saving the memory model…`,
      async () => {
        const result = await updateSettings({
          environmentId,
          input: {
            patch: { memoryModelSelection: createModelSelection(model.instanceId, model.slug) },
          },
        });
        return result._tag === "Success" ? gt`Memory model saved.` : null;
      },
      props.onDone,
    );
  };

  const empty = models.length === 0;
  return (
    <TaskSheet
      chapter={5}
      heading={gt`Set up memory and the knowledge base`}
      sub={gt`Remember your personal habits and keep the conclusions confirmed in projects.`}
      onBack={props.onBack}
      busy={busy}
      cta={{ label: changed ? gt`Save and continue` : gt`Continue`, onClick: saveAndContinue }}
    >
      <div className="summary">
        <div className="row">
          <span className="num">01</span>
          <div className="grow">
            <strong>
              <T>Set up a text generator</T>
            </strong>
            <p className="mut">
              <T>
                Builds personal memory and tidies it every day. Personal memory needs a model set up
                with an API key.
              </T>
            </p>
            {generatorReady && apiGenerator ? (
              <Success>
                {gt`Set up · ${{ name: textGeneratorDisplayName(apiGenerator[1], messages) }}`}
              </Success>
            ) : null}
          </div>
          {canWrite ? (
            <button
              type="button"
              className="btn"
              onClick={() => openSettings("/settings/providers", "text-generators")}
            >
              {generatorReady ? <T>Change setup</T> : <T>Set up</T>}
            </button>
          ) : null}
        </div>
        <div className="row">
          <span className="num">02</span>
          <div className="grow">
            <strong>
              <T>Choose a memory model</T>
            </strong>
            <p className="mut">
              <T>Organizes project memory, pitfall memory and the knowledge base.</T>
            </p>
            {empty ? (
              <>
                <p className="mut">
                  <T>After you install an agent, choose it under Settings → Memory.</T>
                </p>
                <button
                  type="button"
                  className="link"
                  onClick={() => openSettings("/settings/memory", "memory-model")}
                >
                  <T>Go to Settings → Memory</T>
                </button>
              </>
            ) : null}
          </div>
          {empty ? (
            <select disabled aria-label={gt`Memory model`} className="sel">
              <option>{gt`No models to choose`}</option>
            </select>
          ) : (
            <select
              className="sel"
              aria-label={gt`Memory model`}
              value={selected}
              disabled={!canWrite}
              onChange={(event) => setChoice(event.target.value)}
            >
              <option value="">{gt({
                context: "memory model placeholder",
              })`Choose a model`}</option>
              {models.map((model) => (
                <option key={model.key} value={model.key}>
                  {model.label}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      <p className="stepnote">
        <BookmarkIcon aria-hidden="true" />
        <T>
          For example: remember that you like the conclusion first, or keep a confirmed event budget
          in the knowledge base.
        </T>
      </p>
    </TaskSheet>
  );
}
