import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { VibeBossReviewModel, VibeBossRuleFile } from "@t3tools/contracts/vibeboss";
import { useGT } from "gt-react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { useTextGenerationTargets } from "../../textGenerators";
import { isConfigConflict } from "../../vibebossConfigEdits";
import { readRulesFlow, setRulesFlow, useRulesFlow } from "../../vibebossRulesFlow";
import { toastManager } from "../ui/toast";
import { memberModel } from "./MemberFields";
import type { useRulesConfig } from "./useRulesConfig";
import { providerName } from "./VibeBossShared";

/** Whether an unsaved edit touches the text organizing works on. */
export const isDeclarationDraft = (key: string) =>
  key === "commonRules" || key.startsWith("perAgent:");

/** The models that can organize: agents able to write text, and API text generators. */
export function useOrganizeModel(
  environmentId: EnvironmentId,
  value: VibeBossReviewModel | undefined,
) {
  const settings = useEnvironmentSettings(environmentId);
  const agents = useEnvironmentProviders().get(environmentId) ?? [];
  const fallback = settings.textGenerationModelSelection;
  const { providers } = useTextGenerationTargets({
    environmentId,
    settings,
    providers: agents.filter(
      (provider) => provider.enabled && provider.supportsTextGeneration !== false,
    ),
    projectId: null,
    selections: [
      fallback,
      value === undefined
        ? null
        : ({ instanceId: value.providerInstanceId, model: value.model } as typeof fallback),
    ],
  });
  const instanceId = value?.providerInstanceId ?? fallback.instanceId;
  const provider = providers.find((item) => item.instanceId === instanceId);
  const slug =
    value !== undefined && value.model !== ""
      ? value.model
      : instanceId === fallback.instanceId
        ? fallback.model
        : provider && DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[provider.driver];
  const modelName = slug === undefined ? undefined : (memberModel(provider, slug)?.name ?? slug);
  return {
    providers,
    /** Agent and model as the progress line names them. */
    label: [provider === undefined ? instanceId : providerName(provider), modelName]
      .filter(Boolean)
      .join(" "),
    /** An API has no default model of its own, so its first one stands in. */
    complete: (next: VibeBossReviewModel): VibeBossReviewModel =>
      next.model === "" && Object.hasOwn(settings.textGenerators, next.providerInstanceId)
        ? {
            ...next,
            model:
              providers.find((item) => item.instanceId === next.providerInstanceId)?.models[0]
                ?.slug ?? "",
          }
        : next,
  };
}

/** Organizing every agent's rules into the common ones: ask, review, write, take back. */
export function useRulesOrganize(
  environmentId: EnvironmentId | null,
  rules: ReturnType<typeof useRulesConfig>,
) {
  const gt = useGT();
  const quiet = { reportFailure: false };
  const organize = useAtomCommand(vibeBossEnvironment.rulesOrganize, quiet);
  const applyOrganization = useAtomCommand(vibeBossEnvironment.rulesApplyOrganization, quiet);
  const undoOrganization = useAtomCommand(vibeBossEnvironment.rulesUndoOrganization, quiet);
  const overwriteFile = useAtomCommand(vibeBossEnvironment.rulesOverwriteFile, quiet);
  const flow = useRulesFlow(environmentId);

  const reasonOf = (error: unknown) =>
    isConfigConflict(error)
      ? gt`The rules changed in the meantime. Organize again.`
      : error instanceof Error
        ? error.message
        : gt`The environment did not answer.`;

  const cancel = () => {
    if (environmentId === null) return;
    const { step } = readRulesFlow(environmentId);
    setRulesFlow(environmentId, { step: null });
    if (step?.kind === "running") step.abort.abort();
  };

  const start = async (model: string, agents: ReadonlyArray<string>) => {
    if (environmentId === null) return;
    const abort = new AbortController();
    const running = { kind: "running", startedAt: Date.now(), model, agents, abort } as const;
    const before = readRulesFlow(environmentId).step;
    setRulesFlow(environmentId, { step: running });
    const current = () => readRulesFlow(environmentId).step === running;
    if (rules.dirty && !(await rules.saveDrafts("page"))) {
      // The save already said what went wrong.
      if (current()) setRulesFlow(environmentId, { step: before });
      return;
    }
    const expectedVersion = await rules.savedVersion();
    if (!current()) return;
    const result =
      expectedVersion === null
        ? null
        : await organize({ environmentId, input: { expectedVersion } }, { signal: abort.signal });
    if (!current()) return;
    if (result?._tag === "Success") {
      const { value } = result;
      setRulesFlow(environmentId, {
        step: { kind: "preview", result: value, common: value.common, error: null },
      });
      return;
    }
    const interrupted = result !== null && isAtomCommandInterrupted(result);
    setRulesFlow(environmentId, {
      step: {
        kind: "failed",
        message: reasonOf(result === null || interrupted ? null : squashAtomCommandFailure(result)),
      },
    });
  };

  const edit = (common: string) => {
    if (environmentId !== null && flow.step?.kind === "preview") {
      setRulesFlow(environmentId, { step: { ...flow.step, common } });
    }
  };

  /** True once the common rules and the deletions are saved. */
  const apply = async () => {
    const { step } = flow;
    if (environmentId === null || step?.kind !== "preview") return false;
    const refuse = (error: string) => {
      setRulesFlow(environmentId, { step: { ...step, error } });
      return false;
    };
    // Kept, these edits would put the deleted text back with the next save.
    if (Object.keys(rules.drafts).some(isDeclarationDraft)) {
      return refuse(gt`The rules changed in the meantime. Organize again.`);
    }
    const { previewId, baseVersion, changes } = step.result;
    const outcome = await rules.write((target) =>
      applyOrganization({
        environmentId: target,
        input: { previewId, expectedVersion: baseVersion, common: step.common },
      }),
    );
    if (!outcome.ok) return refuse(reasonOf(outcome.error));
    setRulesFlow(environmentId, {
      step: null,
      undo: {
        id: outcome.value.undoId,
        configVersion: outcome.value.state.configVersion,
        agents: changes.filter((change) => change.remove.length > 0).length,
      },
    });
    return true;
  };

  const undo = async () => {
    const last = flow.undo;
    if (environmentId === null || last === null) return false;
    const outcome = await rules.write((target, expectedVersion) =>
      undoOrganization({ environmentId: target, input: { undoId: last.id, expectedVersion } }),
    );
    if (outcome.ok) {
      setRulesFlow(environmentId, { undo: null });
      return true;
    }
    toastManager.add({
      type: "error",
      title: gt`Not undone`,
      description: outcome.error instanceof Error ? outcome.error.message : undefined,
    });
    return false;
  };

  const overwrite = async (file: VibeBossRuleFile) => {
    const outcome = await rules.write((target, expectedVersion) =>
      overwriteFile({
        environmentId: target,
        input: { fileId: file.fileId, expectedVersion, expectedFileVersion: file.fileVersion },
      }),
    );
    if (outcome.ok) return;
    toastManager.add({
      type: "error",
      title: gt`${{ agent: file.label }}'s file was not overwritten`,
      description: isConfigConflict(outcome.error)
        ? gt`It changed again. The latest is loaded; check it and try again.`
        : outcome.error instanceof Error
          ? outcome.error.message
          : undefined,
    });
  };

  return {
    step: flow.step,
    unwritten: flow.unwritten,
    /** The organizing that `undo` takes back. */
    lastRun: flow.undo,
    start,
    cancel,
    edit,
    apply,
    undo,
    overwrite,
  };
}
