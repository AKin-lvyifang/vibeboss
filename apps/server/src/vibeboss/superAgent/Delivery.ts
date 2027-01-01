import {
  DEFAULT_HANDOFF_TOKEN_CAP,
  handoffByteCap,
} from "@t3tools/provider-core/server/handoffBudget";
import type { SuperAgentProfile } from "@t3tools/contracts/vibebossSuperAgent";
import type { TaskCardSummary } from "@t3tools/contracts/vibebossTaskCards";
import { SUPER_AGENT_ROLE, SUPER_AGENT_REMINDER, TASK_CARD_FALLBACK } from "./SuperAgentText.ts";

const clip = (s: string, max: number) => Array.from(s).slice(0, max).join("");
// Match the task card badge, including the activity override while running.
const labels = {
  idea: "想法",
  draft: "未派出",
  running: "执行中",
  reworking: "返工中",
  resolving: "解决冲突中",
  merging: "合并中",
  confirm: "待确认",
  approve: "待批准",
  error: "有异常",
  conflict: "有冲突",
  check: "待验收",
  waiting: "等待中",
  done: "已完成",
  dropped: "不做了",
} satisfies Record<TaskCardSummary["status"] | NonNullable<TaskCardSummary["activity"]>, string>;
const day = 86400000;
export const activeWindow = 14 * day;
interface Input {
  chapters: SuperAgentProfile["chapters"];
  common: string;
  about: string;
  files: boolean;
  toolsMissing: boolean;
  now: number;
  projects: readonly {
    id: string;
    title: string;
    purpose: string;
    recentTitle: string;
    lastActivityAt: number;
  }[];
  cards: readonly Pick<
    TaskCardSummary,
    "number" | "title" | "updatedAt" | "projectId" | "status" | "activity"
  >[];
  remote?: readonly {
    environmentId?: string;
    label: string;
    cards: readonly import("./Replica.ts").Card[];
  }[];
  recent?: readonly string[];
}
function recentExcerpt(messages: readonly string[]) {
  const bytes = Buffer.from(messages.slice(-20).join("\n"));
  let from = Math.max(0, bytes.length - handoffByteCap(DEFAULT_HANDOFF_TOKEN_CAP));
  while (from < bytes.length && (bytes[from]! & 0xc0) === 0x80) from++;
  return bytes.toString("utf8", from);
}
export function pack(input: Input) {
  const { chapters, cards, projects } = input;
  const since = input.now - activeWindow;
  const unfinished = cards.filter((c) => c.status !== "done" && c.status !== "dropped");
  const activeIds = new Set<string | null>(
    [...unfinished, ...cards.filter((c) => Date.parse(c.updatedAt) >= since)].map(
      (c) => c.projectId,
    ),
  );
  const active = projects.filter((p) => p.lastActivityAt >= since || activeIds.has(p.id));
  const numbered = (items: typeof chapters.about) =>
    items
      .map((p, i) => {
        const owner =
          p.card?.ref && input.remote?.find((r) => r.environmentId === p.card?.ref?.environmentId);
        const heading = p.group && p.group !== items[i - 1]?.group ? "## " + p.group + "\n" : "";
        return heading + (owner ? owner.label + " " : "") + p.text + "（编号 " + p.id + "）";
      })
      .join("\n\n");
  const index = chapters.about.map((p, i) => i + 1 + " → 编号 " + p.id).join("，");
  const about = input.files
    ? index
      ? ["关于用户（全局文件里每条个人记忆按原顺序）", index].join("\n")
      : ""
    : input.about;
  const cardLines = unfinished.map(
    (c) =>
      "#" +
      c.number +
      " " +
      (projects.find((p) => p.id === c.projectId)?.title ?? "") +
      " " +
      c.title +
      " [" +
      labels[c.status === "running" ? (c.activity ?? c.status) : c.status] +
      "]",
  );
  for (const remote of input.remote ?? [])
    for (const card of remote.cards)
      cardLines.push(
        remote.label +
          " #" +
          card.number +
          " " +
          card.projectTitle +
          " " +
          card.title +
          " [" +
          labels[card.status === "running" ? (card.activity ?? card.status) : card.status] +
          "]",
      );
  const sections = {
    role: SUPER_AGENT_ROLE,
    manner: "我怎么做事\n" + clip(numbered(chapters.manner), 4000),
    common: input.files ? "" : input.common,
    about,
    story: "一起做过的事\n" + numbered(chapters.story.slice(-5)),
    projects: [
      "在进行的项目",
      ...active.map((p) => {
        const stop = !p.purpose || /[。！？.!?…]$/u.test(p.purpose) ? "" : "。";
        return (
          p.title +
          "（" +
          p.id +
          "） " +
          p.purpose +
          stop +
          "最近在做：" +
          p.recentTitle.replaceAll(/\s+/gu, " ")
        );
      }),
      "另有 " + (projects.length - active.length) + " 个没列，听到不认识的先查，不要说没有",
    ].join("\n"),
    cards: "没做完的卡\n" + clip(cardLines.join("\n") || "无", 4000),
    tools: input.toolsMissing ? TASK_CARD_FALLBACK : "",
  };
  const recent = input.recent?.length ? "最近对话\n" + recentExcerpt(input.recent) : "";
  return { sections, reminder: SUPER_AGENT_REMINDER, recent };
}
export function needsFresh(input: {
  steering: boolean;
  hostChanged: boolean;
  compacts: boolean;
  age: number;
  chars: number;
  usage: { usedTokens: number; maxTokens?: number | undefined } | null;
}) {
  const { usage } = input;
  return (
    !input.steering &&
    (input.hostChanged ||
      (!input.compacts && input.age > day) ||
      (usage?.maxTokens ? usage.usedTokens > 0.6 * usage.maxTokens : input.chars > 400000))
  );
}
