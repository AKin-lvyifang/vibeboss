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
import { useEffect } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { textGeneratorDisplayName } from "../../textGenerators";
import { Success, TaskSheet, useBusy, type ActionPageProps } from "./VibeBossOnboardingActions";
import { instanceName, useOnboardingProviders } from "./VibeBossOnboardingAgents";
import {
  setMemoryGeneratorBaseline,
  updateOnboardingDrafts,
  useOnboardingStore,
} from "./VibeBossOnboardingStore";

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
  const memoryApi = rules?.config.memoryApi;
  const apiGenerator = enabledGenerators.find(([id]) => id === memoryApi?.generatorId);
  const generatorReady = apiGenerator !== undefined && Boolean(memoryApi?.model.trim());
  const generatorNeedsModel = apiGenerator !== undefined && !memoryApi?.model.trim();

  // Only record a text generator in personal memory config if the user actually added a new one
  // during this trip to Settings, and only carry over a model they explicitly chose for Memory.
  const baseline = useOnboardingStore((state) => state.memoryGeneratorBaseline);
  const addedGenerator =
    baseline === null ? undefined : enabledGenerators.find(([id]) => !baseline.includes(id));
  const userPickedModelForAdded =
    addedGenerator !== undefined &&
    settings.memoryModelSelection?.instanceId === addedGenerator[0] &&
    settings.memoryModelSelection.model.trim() !== ""
      ? settings.memoryModelSelection.model
      : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links a newly added text generator after returning from Settings without guessing models
  useEffect(() => {
    if (baseline === null || rules === null) return;
    // Check live store state so React StrictMode's double effect does not fire a duplicate save.
    if (useOnboardingStore.getState().memoryGeneratorBaseline === null) return;
    setMemoryGeneratorBaseline(null);
    if (generatorReady || !canSaveConfig || addedGenerator === undefined) return;
    void saveConfig({
      environmentId,
      input: {
        expectedVersion: rules.configVersion,
        patch: {
          memoryApi: { generatorId: addedGenerator[0], model: userPickedModelForAdded },
        },
      },
    }).then(() => rulesQuery.refresh());
  }, [
    addedGenerator,
    baseline,
    canSaveConfig,
    environmentId,
    generatorReady,
    rules,
    rulesQuery,
    saveConfig,
    userPickedModelForAdded,
  ]);

  const saved = settings.memoryModelSelection;
  const savedKey = saved ? `${saved.instanceId}\u0000${saved.model}` : "";
  const eligibleProviders = providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      provider.supportsTextGeneration !== false &&
      provider.instanceId !== DEV_REPLAY,
  );
  const defaultModels = eligibleProviders.flatMap((provider) => {
    const model =
      provider.models.find((item) => item.isDefault) ??
      provider.models.find((item) => !item.isLegacy);
    return model
      ? [
          {
            key: `${provider.instanceId}\u0000${model.slug}`,
            instanceId: provider.instanceId,
            slug: model.slug,
            label: gt`${{ provider: instanceName(provider.instanceId, providers) }} · Default model`,
          },
        ]
      : [];
  });
  const savedOption =
    saved && !defaultModels.some((item) => item.key === savedKey)
      ? (() => {
          const provider = eligibleProviders.find((item) => item.instanceId === saved.instanceId);
          if (!provider) return null;
          const modelName =
            provider.models.find((item) => item.slug === saved.model)?.name ?? saved.model;
          return {
            key: savedKey,
            instanceId: saved.instanceId,
            slug: saved.model,
            label: `${instanceName(saved.instanceId, providers)} · ${modelName}`,
          };
        })()
      : null;
  const models = savedOption ? [savedOption, ...defaultModels] : defaultModels;

  const choice = useOnboardingStore((state) => state.drafts.memoryModelChoice);
  const selected =
    choice !== null
      ? models.some((model) => model.key === choice)
        ? choice
        : ""
      : models.some((model) => model.key === savedKey)
        ? savedKey
        : "";
  const changed = canWrite && selected !== "" && selected !== savedKey;

  const openSettings = (to: "/settings/providers" | "/settings/memory", hash: string) => {
    if (to === "/settings/providers" && hash === "text-generators") {
      setMemoryGeneratorBaseline(Object.keys(settings.textGenerators) as Array<ProviderInstanceId>);
    }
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
        if (result._tag === "Success") {
          updateOnboardingDrafts({ memoryModelChoice: null });
          return gt`Memory model saved.`;
        }
        return null;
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
            ) : generatorNeedsModel && apiGenerator && canWrite ? (
              <>
                <p className="mut">
                  {gt`Added ${{ name: textGeneratorDisplayName(apiGenerator[1], messages) }}. Choose a model under Settings → Memory to turn on personal memory.`}
                </p>
                <button
                  type="button"
                  className="link"
                  onClick={() => openSettings("/settings/memory", "personal-memory-model")}
                >
                  <T>Choose a model in Settings → Memory</T>
                </button>
              </>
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
              onChange={(event) =>
                updateOnboardingDrafts({ memoryModelChoice: event.target.value })
              }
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
