import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadImportInput,
} from "@t3tools/contracts/orchestratorMcp";
import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import {
  claimPendingAttachments,
  releaseClaimedAttachments,
} from "../orchestration-v2/AttachmentClaims.ts";
import type { ImportedHistoryMessage } from "../orchestration-v2/importedHistory.ts";

export const claimMovedHistory = Effect.fn("MoveAttachments.claimMovedHistory")(function* (
  threadId: ThreadId,
  input: OrchestratorMcpThreadImportInput,
  pending: (
    id: string,
  ) => Effect.Effect<{ cleanupPendingUpload: Effect.Effect<void> }, OrchestratorMcpFailure>,
) {
  const groups = input.messageAttachments ?? [];
  const seen = new Set([input.bundle?.attachmentId, input.scratch]);
  const indexes = new Set<number>();
  const cleanup: Effect.Effect<void>[] = [];
  for (const { messageIndex, attachments } of groups) {
    if (indexes.has(messageIndex) || input.messages[messageIndex]?.role !== "user")
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "Attachments must identify one user message.",
      });
    indexes.add(messageIndex);
    for (const file of attachments) {
      if (seen.has(file.id))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Duplicate upload in moved thread.",
        });
      seen.add(file.id);
      cleanup.push((yield* pending(file.id)).cleanupPendingUpload);
    }
  }
  const paths: string[] = [];
  const messages: ImportedHistoryMessage[] = [...input.messages];
  const fs = yield* FileSystem.FileSystem;
  const undo = releaseClaimedAttachments(paths).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
  );
  yield* Effect.forEach(
    groups,
    ({ messageIndex, attachments }) =>
      claimPendingAttachments({ threadId, attachments }).pipe(
        Effect.tap((claim) =>
          Effect.sync(() => {
            paths.push(...claim.claimedPaths);
            const message = messages[messageIndex]!;
            messages[messageIndex] = {
              ...message,
              attachments: claim.attachments,
              context: remapComposerContextAttachments(
                message.context,
                attachments,
                claim.attachments,
              ),
            };
          }),
        ),
        Effect.uninterruptible,
      ),
    { discard: true, concurrency: 1 },
  ).pipe(
    Effect.onError(() => undo),
    Effect.mapError(
      (error) => new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
    ),
  );
  return { messages, undo, commit: Effect.all(cleanup, { discard: true, concurrency: 1 }) };
});
