import * as Schema from "effect/Schema";
import { OrchestratorMcpFailure, VibeBossError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as Config from "../../../config.ts";

import * as Providers from "../../../provider/ProviderRegistry.ts";
import * as Rules from "../../../vibeboss/VibeBoss.ts";
import * as Versions from "../../../vibeboss/RulesVersions.ts";
import { ruleLead } from "../ruleLead.ts";
import { GUIDE_INSTRUCTIONS, isGuide } from "../../../vibeboss/TastePrompts.ts";
import * as Guide from "../../../vibeboss/RulesGuide.ts";
import * as Store from "../../../vibeboss/TasteStore.ts";
import * as Recall from "../../../vibeboss/TasteRecall.ts";
import * as Proposals from "../../../vibeboss/VibeBossProposalTools.ts";
import * as Access from "../../McpToolAccess.ts";
import { TasteToolkit } from "./tools.ts";
const failure = (detail: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: detail });
const isVibeBossError = Schema.is(VibeBossError);
const isMcpError = Schema.is(OrchestratorMcpFailure);
const translate = (cause: unknown) =>
  isVibeBossError(cause)
    ? failure(cause.detail)
    : isMcpError(cause)
      ? cause
      : failure("Operation could not be completed.");
export const layer = Access.toLayer(TasteToolkit, {
  memory_propose: Access.actsAsCaller((i) => Proposals.propose(i).pipe(Effect.mapError(translate))),
  vibeboss_rules_read: Access.readsAsCaller(() =>
    Effect.gen(function* () {
      const shell = yield* ruleLead;
      const cfg = yield* Guide.read(shell.id),
        providers = yield* (yield* Providers.ProviderRegistry).getProviders;
      return {
        ...Versions.fields(cfg),
        version: Versions.version(cfg),
        personalSummary: (cfg.sharedRules ?? "").slice(0, 2000),
        leadRulesWriteMode: cfg.leadRulesWriteMode ?? "manual",
        ...(isGuide(shell.id) ? { instructions: GUIDE_INSTRUCTIONS } : {}),
        memberCount: cfg.members.length,
        detectedProviders: providers
          .filter((p) => p.enabled && p.installed)
          .map((p) => ({ id: p.instanceId, models: p.models.map((m) => m.slug) })),
      };
    }).pipe(Effect.mapError(translate)),
  ),
  vibeboss_rules_propose: Access.actsAsCaller((i) =>
    Proposals.rule(i).pipe(Effect.mapError(translate)),
  ),
  vibeboss_rules_write: Access.actsAsCaller(() =>
    ruleLead.pipe(Effect.andThen(failure("等待用户在草稿卡片上确认。"))),
  ),
  vibeboss_rules_history: Access.readsAsCaller(() =>
    Effect.gen(function* () {
      yield* ruleLead;
      return yield* Versions.history((yield* Rules.resolvePaths).dir, yield* Rules.readConfig());
    }).pipe(Effect.mapError(translate)),
  ),
  vibeboss_rules_restore: Access.actsAsCaller((input) =>
    Proposals.rule(input).pipe(Effect.mapError(translate)),
  ),
  vibeboss_rules_append: Access.actsAsCaller((input) =>
    Effect.gen(function* () {
      return yield* Guide.append(
        (yield* ruleLead).id,
        input,
        yield* (yield* Providers.ProviderRegistry).getProviders,
      );
    }).pipe(Effect.mapError(translate)),
  ),
  taste_memory_search: Access.readsAsCaller((i) =>
    Effect.gen(function* () {
      const state = Recall.active((yield* Config.ServerConfig).stateDir);
      const entries = (state?.entries ?? [])
        .filter(Store.isClassified)
        .filter((e) => !i.scene || e.scene === i.scene);
      const hits = i.query
        ? Recall.rank(entries, i.query)
            .filter((r) => r.score > 0)
            .map((r) => r.entry)
        : entries;
      return {
        entries: hits
          .slice(0, 30)
          .map(({ id, version, scene, title, avoid, want, recallWhen, exception }) => ({
            id,
            version,
            scene,
            title,
            avoid,
            want,
            recallWhen,
            ...(exception !== undefined ? { exception } : {}),
          })),
      };
    }),
  ),
  taste_memory_update: Access.actsAsCaller(({ change }) =>
    Proposals.pitfall(change).pipe(Effect.mapError(translate)),
  ),
});
