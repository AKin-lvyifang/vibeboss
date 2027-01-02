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
type Decisions = Pick<import("./Replica.ts").Card, "latestDecisions" | "decisionCount">;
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
  archive?: {
    months: readonly { month: string; count: number }[];
    cards: readonly Pick<TaskCardSummary, "number" | "projectTitle" | "title" | "finishedAt">[];
  };
  cards: readonly (Pick<
    TaskCardSummary,
    "number" | "title" | "updatedAt" | "projectId" | "status" | "activity"
  > &
    Decisions)[];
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
  const lines: { line: string; extra: string }[] = [];
  const addCard = (
    card: Pick<TaskCardSummary, "number" | "title" | "status" | "activity"> & Decisions,
    project: string,
    prefix = "",
  ) => {
    const status = card.status === "running" ? (card.activity ?? card.status) : card.status;
    const line =
      prefix + "#" + card.number + " " + project + " " + card.title + " [" + labels[status] + "]";
    const extra = card.latestDecisions?.length
      ? " 定过的事（共 " +
        card.decisionCount +
        " 条）" +
        card.latestDecisions.map((d) => d.id + " " + d.text).join("、")
      : "";
    lines.push({ line, extra });
  };
  for (const card of unfinished)
    addCard(card, projects.find((p) => p.id === card.projectId)?.title ?? "");
  for (const remote of input.remote ?? [])
    for (const card of remote.cards)
      if (card.status !== "done" && card.status !== "dropped")
        addCard(card, card.projectTitle, remote.label + " ");
  const heading = "没做完的卡\n";
  const detailed = lines.map((row) => row.line + row.extra).join("\n");
  let cardText = heading + (detailed || "无");
  if (Array.from(cardText).length > 4000) {
    cardText = heading;
    for (const { line } of lines) {
      const next = cardText + (cardText === heading ? "" : "\n") + line;
      if (Array.from(next).length > 4000) break;
      cardText = next;
    }
  }
  const done = input.archive?.cards ?? [];
  const story = [
    "一起做过的事",
    input.archive?.months.map((m) => m.month + " " + m.count + " 件").join("、"),
    ...done.map((c) => "#" + c.number + " " + c.projectTitle + " " + c.title),
    done.length < 5 ? numbered(chapters.story.slice(done.length - 5)) : "",
    "其余任务和另一台电脑上的事用 task_card_read 查，更早的事用 t3_thread_search 查。",
  ]
    .filter(Boolean)
    .join("\n");
  const sections = {
    role: SUPER_AGENT_ROLE,
    manner: "我怎么做事\n" + clip(numbered(chapters.manner), 4000),
    common: input.files ? "" : input.common,
    about,
    story,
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
    cards: cardText,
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
