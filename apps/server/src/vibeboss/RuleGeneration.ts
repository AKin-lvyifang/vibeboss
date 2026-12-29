import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ServerProvider,
} from "@t3tools/contracts/server";
import { textGeneratorForSelection, type ServerSettings } from "@t3tools/contracts/settings";
import { VibeBossError, type VibeBossReviewModel } from "@t3tools/contracts/vibeboss";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Effect from "effect/Effect";
import type * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { requireSelectedModel } from "@t3tools/provider-core/server/requireSelectedModel";
import { reviewModelSelection } from "./VibeBoss.ts";

type Generator = Pick<
  TextGeneration.TextGeneration["Service"],
  "generateTranscriptionPostProcessing"
>;
const unavailable = () =>
  new VibeBossError({ detail: "所选模型不可用，请检查登录、额度或更换整理使用的模型。" });
export const select = Effect.fn("RuleGeneration.select")(function* (
  choice: VibeBossReviewModel | undefined,
  providers: readonly ServerProvider[],
  settings: ServerSettings,
) {
  const fallback = settings.textGenerationModelSelection;
  const instanceId = choice
    ? ProviderInstanceId.make(choice.providerInstanceId)
    : fallback.instanceId;
  const selection = reviewModelSelection(choice, providers, fallback);
  if (selection.instanceId !== instanceId) return yield* unavailable();
  const model = choice?.model.trim() || selection.model;
  if (!model.trim()) return yield* unavailable();
  const generator = textGeneratorForSelection(settings, instanceId);
  if (generator) {
    if (!generator.enabled || !generator.apiKey) return yield* unavailable();
    return { instanceId, model };
  }
  const provider = providers.find((p) => p.instanceId === instanceId);
  if (
    !provider?.enabled ||
    !provider.installed ||
    !isProviderAvailable(provider) ||
    !isProviderTextGenerationCapable(provider) ||
    provider.auth.status === "unauthenticated" ||
    provider.status === "error" ||
    // An unlisted model may be swapped for the agent's default, sending the rules elsewhere.
    !provider.models.some((m) => m.slug === model && m.supportsTextGeneration !== false)
  )
    return yield* unavailable();
  return { ...selection, model };
});

export function generate(
  service: Generator,
  modelSelection: ModelSelection,
  cwd: string,
  prompt: string,
) {
  return service
    .generateTranscriptionPostProcessing({
      cwd,
      modelSelection,
      responseTimeout: "10 minutes",
      prompt:
        prompt +
        '\n\nReply with only a JSON object {"transcription": "..."} whose string holds your whole answer.',
    })
    .pipe(
      Effect.provideService(requireSelectedModel, true),
      Effect.map((result) => result.transcription),
      Effect.timeout("10 minutes"),
      Effect.mapError(
        (cause) =>
          new VibeBossError({
            detail:
              cause._tag === "TimeoutError"
                ? "整理超时，请重试。"
                : `所选模型未能完成整理，请重试或更换模型。${cause.detail}`,
            cause,
          }),
      ),
    );
}
