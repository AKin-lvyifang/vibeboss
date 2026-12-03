// @effect-diagnostics nodeBuiltinImport:off - stable command IDs for receipt retries.
import * as NodeCrypto from "node:crypto";
import {
  CommandId,
  MessageId,
  isDelegatedAppThread,
  type RulesDraftConfirm,
  type ServerProvider,
  VibeBossError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Drafts from "./RuleDrafts.ts";
import * as Rules from "./RulesGuide.ts";
import * as Memory from "./PersonalMemory.ts";

// The authenticated client RPC is the only caller. The chat message reports the outcome.
export const confirmRuleDraft = Effect.fn("VibeBoss.confirmRuleDraft")(function* (
  { threadId, draftId }: typeof RulesDraftConfirm.Type,
  providers: ReadonlyArray<ServerProvider>,
) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const shell = yield* engine
    .getThreadShell(threadId)
    .pipe(Effect.mapError(() => new VibeBossError({ detail: "无法读取草稿所在会话。" })));
  if (!shell || shell.archivedAt !== null || isDelegatedAppThread(shell))
    return yield* new VibeBossError({ detail: "请在草稿所在的主控会话确认。" });

  // Both confirm functions recheck the current slot and its revision under the config write lock.
  const result = yield* Effect.result(
    Effect.gen(function* () {
      const session = yield* Drafts.read(threadId);
      if (session.memory?.draftId === draftId)
        return yield* Memory.confirm(threadId, draftId, providers).pipe(Effect.as(null));
      return yield* Rules.confirm(threadId, draftId, providers);
    }),
  );
  let receipt: string;
  if (result._tag === "Failure") receipt = "确认未完成。" + result.failure.detail;
  else if (result.success === null) receipt = "个人记忆已保存。";
  else {
    const { pendingFiles } = result.success;
    receipt = pendingFiles.length
      ? "主控规则已保存，以下文件待同步：\n" + pendingFiles.join("\n")
      : "主控规则已保存。";
  }
  const id =
    "rules-draft-" +
    NodeCrypto.createHash("sha256")
      .update(draftId)
      .update(threadId)
      .update("\0")
      .update(receipt)
      .digest("hex");
  yield* engine
    .dispatch({
      type: "message.dispatch",
      threadId,
      commandId: CommandId.make(id),
      messageId: MessageId.make(id),
      text: "草稿 " + draftId + "：" + receipt,
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      notification: {
        source: { kind: "system" },
        outcome: result._tag === "Success" ? "completed" : "failed",
        summary: receipt,
      },
      createdBy: "agent",
      creationSource: "server",
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("草稿确认回执投递失败", { threadId, draftId, cause }),
      ),
    );
  if (result._tag === "Failure") return yield* result.failure;
  return result.success;
});
