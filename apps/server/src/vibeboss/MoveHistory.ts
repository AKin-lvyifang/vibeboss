import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import type {
  OrchestratorMcpImportedMessage,
  OrchestratorMcpThreadImportInput,
} from "@t3tools/contracts/orchestratorMcp";
import type { ThreadHandoffSummary } from "@t3tools/contracts/rpc";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { resolveAttachmentPath } from "../attachmentStore.ts";

export interface MoveRow extends OrchestratorMcpImportedMessage {
  readonly files?: readonly ChatAttachment[];
}

type Group = NonNullable<OrchestratorMcpThreadImportInput["messageAttachments"]>[number];
export type MoveFile = Group["attachments"][number];

export const planMoveFiles = Effect.fn("MoveHistory.planMoveFiles")(function* (
  selected: { messages: readonly MoveRow[]; truncated: boolean; messageCount: number },
  attachmentsDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const skippedAttachments: Array<ThreadHandoffSummary["skippedAttachments"][number]> = [];
  const files: Array<{ messageIndex: number; file: MoveFile; path: string }> = [];
  for (const [messageIndex, row] of selected.messages.entries()) {
    for (const raw of row.files ?? []) {
      const { id, name, mimeType, sizeBytes } = raw;
      if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
        skippedAttachments.push({ name, reason: "too_large" });
        continue;
      }
      const path = resolveAttachmentPath({ attachmentsDir, attachment: raw });
      const info = path && (yield* fs.stat(path).pipe(Effect.orElseSucceed(() => undefined)));
      if (!path || !info || info.type !== "File" || Number(info.size) !== sizeBytes) {
        skippedAttachments.push({ name, reason: "missing" });
        continue;
      }
      const file: MoveFile =
        raw.type === "image"
          ? { id, name, mimeType, sizeBytes, type: "image" }
          : {
              id,
              name,
              mimeType,
              sizeBytes,
              type: "file",
              ...("source" in raw &&
              raw.source &&
              "_tag" in raw.source &&
              raw.source._tag === "pasted-text"
                ? { source: raw.source }
                : {}),
            };
      files.push({ messageIndex, file, path });
    }
  }
  return {
    files,
    summary: {
      messageCount: selected.messageCount,
      attachmentCount: files.length,
      skippedAttachments,
      truncated: selected.truncated,
    },
  };
});

export function moveNotice(input: {
  source: { environmentId: EnvironmentId; threadId: ThreadId };
  summary: ThreadHandoffSummary;
  scratch: boolean;
  conversation: boolean;
  selectedPath: string | undefined;
  hasSubagents: boolean;
}) {
  const { summary, scratch, conversation, selectedPath } = input;
  const clean = (s: string) => s.replace(/[\r\n`]/g, " ");
  const selected = summary.repositories.find((repo) => repo.path === selectedPath);
  const moved = conversation
    ? "仅聊天"
    : scratch
      ? "聊天和临时文件夹"
      : "聊天和仓库 " + clean(selected?.name ?? "当前分支");
  const lines = [
    "**已移动" +
      moved +
      "**（" +
      summary.messageCount +
      " 条消息，" +
      summary.attachmentCount +
      " 个附件） · " +
      formatThreadLink(input.source, "打开原会话"),
  ];
  if (summary.truncated) lines.push("历史记录已截断，较早的内容请在原会话查看。");
  if (conversation)
    lines.push(
      scratch
        ? "原临时文件夹的内容留在原电脑。"
        : "项目文件和代码留在原电脑，修改前请先核对当前目录和版本。",
    );
  if (conversation && input.hasSubagents) lines.push("子会话的代码留在原电脑。");
  if (!conversation && !scratch && selectedPath && selected)
    lines.push("仅带所选仓库的工作目录和当前分支，其他文件留在原电脑。");
  const count = (value: number | null) => (value === null ? "无法读取" : String(value));
  for (const repo of summary.repositories) {
    if (!conversation && repo === selected) continue;
    lines.push(
      "留在原电脑的仓库 `" +
        clean(repo.name) +
        "`，未提交 " +
        count(repo.uncommitted) +
        "，当前分支未推送 " +
        count(repo.unpushed) +
        "。",
    );
  }
  for (const file of summary.skippedAttachments)
    lines.push(
      "未带附件 `" +
        clean(file.name) +
        "`，" +
        (file.reason === "too_large" ? "超过 50 MiB" : "找不到原文件") +
        "。",
    );
  const text = lines.join("\n\n");
  return text.length > 8000
    ? text.slice(0, 7900) + "\n\n清单已截断，请在原会话查看其余内容。"
    : text;
}
