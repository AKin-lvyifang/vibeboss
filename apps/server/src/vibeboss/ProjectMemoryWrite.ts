import type { VibeBossMemoryKind } from "@t3tools/contracts/vibebossMemory";
import * as Schema from "effect/Schema";
import {
  chars,
  currentError,
  MAX_INTRO,
  MAX_SUMMARY,
  specIntro,
  taskStates,
  taskCardLine,
  withHeader,
} from "./ProjectMemoryText.ts";
import { appendMarkdown } from "./VibeBossProposalFile.ts";

const optional = Schema.optionalKey(Schema.String);
export const AgentWrite = Schema.Struct({
  path: Schema.String,
  card: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String])),
  content: optional,
  expectedVersion: optional,
  oldText: optional,
  newText: optional,
  append: optional,
  state: optional,
  summary: optional,
  intro: optional,
});
export type AgentWrite = typeof AgentWrite.Type;

function lineError(label: string, key: string, value: string, limit: number) {
  const size = chars(value);
  if (!size || size > limit || /[\r\n\u2028\u2029]/u.test(value))
    return `${label}共 ${size} 字，上限 ${limit} 字。请用 ${key} 填写非空单行文字。`;
}

export function agentContent(
  kind: VibeBossMemoryKind,
  title: string,
  before: string | null,
  version: string | null,
  input: AgentWrite,
) {
  const { content, oldText, newText, expectedVersion, append, state } = input;
  const patch = oldText !== undefined || newText !== undefined;
  const summary = input.summary?.trim() ?? "";
  const intro = input.intro?.trim();
  if (kind !== "task" && (state !== undefined || input.summary !== undefined))
    return "只有任务需要 state 和 summary，请移除这两项。";
  if (kind !== "spec" && input.intro !== undefined) return "只有规范需要 intro，请移除这一项。";
  if (kind === "decisions") {
    if (!append?.trim() || content !== undefined || patch || expectedVersion !== undefined)
      return "决策只能追加，请只用 append 传本次新增的内容。";
    return { content: appendMarkdown(before ?? "# 决策\n", append) };
  }
  if (append !== undefined)
    return "只有 decisions.md 可用 append，请使用 content 或 oldText 和 newText。";
  if (kind === "task" && !taskStates.some((s) => s === state))
    return `任务状态 ${state || "未填写"}，请将 state 设为 ${taskStates.join("、")} 之一。`;
  const error =
    kind === "task"
      ? lineError("任务进度", "summary", summary, MAX_SUMMARY)
      : intro !== undefined
        ? lineError("规范介绍", "intro", intro, MAX_INTRO)
        : undefined;
  if (error) return error;
  let next = before;
  if (content !== undefined) {
    if (patch) return "content 与 oldText、newText 不能同时填写，请仅选一种写法。";
    if ((expectedVersion ?? null) !== version)
      return (
        (expectedVersion === undefined ? "文件已存在。" : "版本已变化。") +
        "请先用 project_memory_read 读最新全文，再用 oldText 和 newText 改一段，或带上最新 expectedVersion 覆盖。"
      );
    next = content;
  } else {
    if (before === null) return "文件不存在，请用 content 提供新文件全文。";
    if (patch) {
      if (!oldText || newText === undefined)
        return "局部修改请同时提供非空 oldText 和 newText，删除一段时 newText 传空字符串。";
      const index = before.indexOf(oldText);
      if (index < 0 || index !== before.lastIndexOf(oldText))
        return (
          (index < 0 ? "未找到原文。" : "原文出现多次。") +
          "请用 project_memory_read 重读，给 oldText 补充上下文，确保恰好匹配一次。"
        );
      next = before.slice(0, index) + newText + before.slice(index + oldText.length);
    } else if (kind !== "task" && intro === undefined)
      return "请提供 oldText 和 newText，或提供 content 和 expectedVersion。";
  }
  if (next === null) return "请填写文件内容。";
  if (kind === "task") {
    // A normal edit from another conversation must not remove the owning card.
    const marker = before?.match(taskCardLine)?.[0];
    if (marker && !next.includes(marker))
      next = next.replace(taskCardLine, "").trimEnd() + "\n\n" + marker + "\n";
    return { content: withHeader(next, title, kind, `进度：${state}｜${summary}`) };
  }
  if (kind === "spec") {
    if (intro !== undefined) return { content: withHeader(next, title, kind, "介绍：" + intro) };
    return lineError("规范介绍", "intro", specIntro(next).intro, MAX_INTRO) ?? { content: next };
  }
  return (kind === "current" && currentError(next)) || { content: next };
}
