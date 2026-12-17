import * as Effect from "effect/Effect";
import * as Config from "../config.ts";
import { ProposalWriteIncomplete } from "./VibeBossProposalRecoveryError.ts";
import * as Settings from "../serverSettings.ts";
import { prepareChange, commit, type Change, type Patch } from "./TasteChanges.ts";
import * as Versions from "./RulesVersions.ts";
import * as Recall from "./TasteRecall.ts";
import type { Origin, WriteIntent } from "./VibeBossProposalTargets.ts";

export { prepareChange, commit, type Change, type Patch };
export { displayKind } from "./TasteChanges.ts";

export const plan = Effect.fn("MemoryProposal.pitfallPlan")(function* (
  origin: Origin,
  change: Change,
) {
  if (!(yield* (yield* Settings.ServerSettingsService).getSettings).tasteMemoryEnabled)
    return yield* Versions.error("请先启用避坑记忆。");
  const { entry: _entry, ...delta } = yield* prepareChange(origin, change);
  return delta;
});
export const apply = Effect.fn("MemoryProposal.pitfallApply")(function* (
  patch: Patch,
  intent: WriteIntent,
) {
  if (
    intent.action !== "undo" &&
    !(yield* (yield* Settings.ServerSettingsService).getSettings).tasteMemoryEnabled
  )
    return yield* Versions.error("请先启用避坑记忆。");
  yield* commit(patch, intent);
  yield* Recall.refresh((yield* Config.ServerConfig).stateDir).pipe(
    Effect.mapError((cause) => new ProposalWriteIncomplete({ cause })),
  );
});
