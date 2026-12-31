import { getDescriptorStringValue, isReasoningSelect } from "@t3tools/client-runtime/model-traits";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { createModelSelection, getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { memberModel } from "../../MemberFields";

// Agents name their levels in English. These are the common ones, worded like the model editor.
const LEVELS: Readonly<Record<string, string | Msg>> = {
  low: msg({ context: "reasoning level" })`Low`,
  medium: msg({ context: "reasoning level" })`Medium`,
  high: msg({ context: "reasoning level" })`High`,
  xhigh: msg({ context: "reasoning level" })`Extra High`,
};

const reasoningOf = (model: ServerProviderModel | undefined) =>
  model?.capabilities?.optionDescriptors?.find(isReasoningSelect) ?? null;

/** The chosen level, or the one the model starts on. */
const levelOf = (reasoning: ReturnType<typeof reasoningOf>, selection: ModelSelection | null) =>
  (reasoning && getModelSelectionStringOptionValue(selection, reasoning.id)) ??
  getDescriptorStringValue(reasoning);

export function superAgentModelChoices(
  selection: ModelSelection | null,
  providers: ReadonlyArray<ServerProvider>,
  resolve: MessageResolver,
) {
  const provider = providers.find((item) => item.instanceId === selection?.instanceId);
  const model = memberModel(provider, selection?.model ?? "");
  const reasoning = reasoningOf(model);
  return {
    models: (provider?.models ?? [])
      .filter((item) => !item.isLegacy || item.slug === model?.slug)
      .map((item) => ({ value: item.slug, label: item.name })),
    model: model?.slug ?? selection?.model ?? "",
    modelLabel: model?.name ?? selection?.model ?? "",
    levels: (reasoning?.options ?? []).map((option) => {
      const known = LEVELS[option.id];
      return { value: option.id, label: known === undefined ? option.label : resolve(known) };
    }),
    level: levelOf(reasoning, selection) ?? "",
  };
}

/** Another agent starts on its own default model and level. */
export function selectAgent(
  instanceId: ProviderInstanceId,
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  const models = providers.find((item) => item.instanceId === instanceId)?.models ?? [];
  const model = models.find((item) => item.isDefault) ?? models.find((item) => !item.isLegacy);
  return model === undefined ? null : createModelSelection(instanceId, model.slug);
}

/** Keeps the level when the next model has it too. */
export function selectModel(
  selection: ModelSelection,
  slug: string,
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection {
  const provider = providers.find((item) => item.instanceId === selection.instanceId);
  const level = levelOf(reasoningOf(memberModel(provider, selection.model)), selection);
  const reasoning = reasoningOf(memberModel(provider, slug));
  return createModelSelection(
    selection.instanceId,
    slug,
    reasoning?.options.some((option) => option.id === level)
      ? [{ id: reasoning.id, value: level! }]
      : [],
  );
}

export function selectLevel(
  selection: ModelSelection,
  level: string,
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection {
  const provider = providers.find((item) => item.instanceId === selection.instanceId);
  const reasoning = reasoningOf(memberModel(provider, selection.model));
  if (reasoning === null) return selection;
  return createModelSelection(selection.instanceId, selection.model, [
    ...(selection.options ?? []).filter((option) => option.id !== reasoning.id),
    { id: reasoning.id, value: level },
  ]);
}
