import * as Schema from "effect/Schema";
import { isDelegatedAppThread, OrchestratorMcpFailure, VibeBossError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../../../config.ts";
import * as Threads from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Providers from "../../../provider/ProviderRegistry.ts";
import * as Rules from "../../../vibeboss/VibeBoss.ts";
import * as Versions from "../../../vibeboss/RulesVersions.ts";
import { ruleLead } from "../ruleLead.ts";
import { GUIDE_INSTRUCTIONS, isGuide } from "../../../vibeboss/TastePrompts.ts";
import * as Guide from "../../../vibeboss/RulesGuide.ts";
import * as Store from "../../../vibeboss/TasteStore.ts";
import * as Recall from "../../../vibeboss/TasteRecall.ts";
import * as Invocation from "../../McpInvocationContext.ts";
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
const lead = Effect.gen(function* () {
  const scope = yield* Invocation.McpInvocationContext;
  if (!scope.thread || scope.thread.subagent || scope.client)
    return yield* failure("Open the main conversation.");
  const threads = yield* Threads.ThreadManagementService;
  const shell = yield* threads.getThreadShell(scope.thread.threadId);
  if (!shell || isDelegatedAppThread(shell))
    return yield* failure("Only the main agent can change personal settings.");
  return shell;
}).pipe(Effect.mapError(translate));
export const layer = Access.toLayer(TasteToolkit, {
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
    Effect.gen(function* () {
      return yield* Guide.propose((yield* ruleLead).id, i);
    }).pipe(Effect.mapError(translate)),
  ),
  vibeboss_rules_write: Access.actsAsCaller(({ draftId }) =>
    Effect.gen(function* () {
      const shell = yield* lead,
        p = yield* (yield* Threads.ThreadManagementService).getThreadProjection(shell.id);
      return yield* Guide.write(
        shell.id,
        draftId,
        p.messages,
        yield* (yield* Providers.ProviderRegistry).getProviders,
      );
    }).pipe(Effect.mapError(translate)),
  ),
  vibeboss_rules_history: Access.readsAsCaller(() =>
    Effect.gen(function* () {
      yield* ruleLead;
      return yield* Versions.history((yield* Rules.resolvePaths).dir, yield* Rules.readConfig());
    }).pipe(Effect.mapError(translate)),
  ),
  vibeboss_rules_restore: Access.actsAsCaller((input) =>
    Effect.gen(function* () {
      const shell = yield* ruleLead;
      const projection = yield* (yield* Threads.ThreadManagementService).getThreadProjection(
        shell.id,
      );
      const msg = projection.messages.findLast((m) => m.role === "user");
      if (
        !msg ||
        msg.createdBy !== "user" ||
        msg.scheduledTaskId ||
        msg.senderThreadId ||
        msg.linkedSender ||
        msg.context?.guest ||
        !/^(?:请|帮我)?(?:恢复|还原|回到)(?:到)?上一版(?:主控)?(?:规则)?[。！!\s]*$/.test(
          msg.text.trim(),
        )
      )
        return yield* failure("请先让用户明确确认恢复上一版规则。");
      const previous = yield* Versions.history(
        (yield* Rules.resolvePaths).dir,
        yield* Rules.readConfig(),
      );
      if (
        previous.versions[0]?.id !== input.versionId ||
        previous.version !== input.expectedVersion
      )
        return yield* failure("规则已更新，请重新读取历史版本。");
      return yield* Guide.restore(input, yield* (yield* Providers.ProviderRegistry).getProviders);
    }).pipe(Effect.mapError(translate)),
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
      const entries = (state?.entries ?? []).filter((e) => !i.scene || e.scene === i.scene);
      const hits = i.query
        ? Recall.rank(entries, i.query)
            .filter((r) => r.score > 0)
            .map((r) => r.entry)
        : entries;
      return {
        entries: hits
          .slice(0, 30)
          .map(({ id, version, scene, title, avoid, want, recallWhen }) => ({
            id,
            version,
            scene,
            title,
            avoid,
            want,
            recallWhen,
          })),
      };
    }),
  ),
  taste_memory_update: Access.actsAsCaller(({ change }) =>
    Effect.gen(function* () {
      yield* lead;
      const root = (yield* Config.ServerConfig).stateDir;
      if (!Recall.active(root)) return yield* failure("Enable taste memory in Labs first.");
      const db = yield* SqlClient.SqlClient;
      const entry =
        change.kind === "add"
          ? yield* Store.create(db, change.fields)
          : yield* Store.change(db, change);
      yield* Recall.refresh(root);
      return { id: entry.id };
    }).pipe(Effect.mapError(translate)),
  ),
});
