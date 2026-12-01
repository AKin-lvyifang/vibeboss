// VibeBoss: the deterministic half of the daily work insight. Code works out what is certain
// (which meetings clash, which to-dos are overdue) and hands it to the agent as facts; the agent
// only writes the prose. Every to-do, meeting and message it cites is checked against those facts.
// @effect-diagnostics globalDate:off - the insight is about the machine's local day.
import type {
  VibeBossTodayInsight,
  VibeBossTodayMeeting,
  VibeBossTodayTodo,
} from "@t3tools/contracts";

import {
  type Facts,
  type FactMessage,
  humanMessages,
  localDate,
  parseReplyObject,
  shortName,
} from "./TodayLogic.ts";

const HOUR = 3_600_000;
const PROMPT_TEXT_MAX = 400;
const FOCUS_MAX = 5;
const WAITING_MAX = 5;
const NOTES_MAX = 4;
const RISKS_MAX = 3;

/** Workdays only: Monday to Friday, once the daily time has passed. */
export function insightDue(now: Date, dailyAt: string): boolean {
  const day = now.getDay();
  if (day === 0 || day === 6) return false;
  const [hours, minutes] = dailyAt.split(":").map(Number);
  const runAt = new Date(now);
  runAt.setHours(hours ?? 9, minutes ?? 0, 0, 0);
  return now >= runAt;
}

/** The chats to read: the last 24 hours, or back over the weekend on a Monday. */
export const insightWindowStart = (now: Date) =>
  new Date(now.getTime() - (now.getDay() === 1 ? 72 : 24) * HOUR);

/** Meetings the user would actually sit in: not canceled, declined, all-day or marked "no need". */
export const attended = (meetings: ReadonlyArray<VibeBossTodayMeeting>) =>
  meetings
    .filter(
      (meeting) =>
        !meeting.canceled &&
        !meeting.allDay &&
        meeting.myStatus !== "declined" &&
        meeting.tier !== "lo",
    )
    .toSorted((a, b) => a.start.localeCompare(b.start));

/** Pairs of meetings whose times overlap, as indexes into `meetings`. */
export function meetingClashes(
  meetings: ReadonlyArray<VibeBossTodayMeeting>,
): Array<readonly [number, number]> {
  const pairs: Array<readonly [number, number]> = [];
  meetings.forEach((first, i) => {
    meetings.forEach((second, j) => {
      if (j <= i) return;
      if (
        Date.parse(first.start) < Date.parse(second.end) &&
        Date.parse(second.start) < Date.parse(first.end)
      ) {
        pairs.push([i, j]);
      }
    });
  });
  return pairs;
}

/** Open to-dos worth the user's attention, most pressing first. */
export const openTodos = (todos: ReadonlyArray<VibeBossTodayTodo>) =>
  todos
    .filter((todo) => !todo.done && todo.tier !== "lo")
    .toSorted((a, b) => dueKey(a).localeCompare(dueKey(b)));

const dueKey = (todo: VibeBossTodayTodo) =>
  todo.due === null ? "9999" : `${todo.due.date} ${todo.due.time}`;

const pad = (value: number) => String(value).padStart(2, "0");
const clock = (iso: string) => {
  const at = new Date(iso);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

export interface InsightInput {
  readonly now: Date;
  readonly goals: string;
  readonly facts: Facts;
  /** Already filtered by `openTodos`. */
  readonly todos: ReadonlyArray<VibeBossTodayTodo>;
  /** Already filtered by `attended`. */
  readonly meetings: ReadonlyArray<VibeBossTodayMeeting>;
}

export function insightPrompt(input: InsightInput): string {
  const today = localDate(input.now);
  const nowKey = `${today} ${clock(input.now.toISOString())}`;
  const todoLines = input.todos.map((todo, index) => {
    const due =
      todo.due === null
        ? "没有截止时间"
        : `截止 ${todo.due.date} ${todo.due.time}${dueKey(todo) < nowKey ? "（已过期）" : ""}`;
    const people = todo.people.length > 0 ? `，相关人：${todo.people.join("、")}` : "";
    return `[T${index + 1}] ${todo.tier === "hi" ? "重要 " : ""}${todo.title}（${todo.project}，${due}${people}）`;
  });
  const meetingLines = input.meetings.map((meeting, index) => {
    const people =
      meeting.people.length > 0 ? `，参会：${meeting.people.slice(0, 6).join("、")}` : "";
    return `[M${index + 1}] ${clock(meeting.start)}-${clock(meeting.end)} ${meeting.title}${meeting.tier === "hi" ? "（重要）" : ""}${people}`;
  });
  const clashLines = meetingClashes(input.meetings).map(
    ([first, second]) => `- M${first + 1} 和 M${second + 1} 时间重叠`,
  );
  const messageLines = humanMessages(input.facts).map((message) => {
    const tags = (["pinned", "at_me", "p2p"] as const).filter((key) => message[key] === true);
    const text = message.text.replace(/\s+/g, " ").slice(0, PROMPT_TEXT_MAX);
    return `[${message.id}] ${message.at} 〔${message.chat}〕${message.sender}（${tags.join(",")}）：${text}`;
  });
  return [
    "你是用户的工作管家。根据下面的事实，写一份今天的工作洞察，帮用户一眼看清今天最要紧的事。只用下面给出的事实，不要编造，不要运行任何工具。",
    `现在是 ${nowKey}。`,
    "",
    "【用户的目标与原则】",
    input.goals.trim() || "（暂无）",
    "",
    "【今天的会议】",
    ...(meetingLines.length > 0 ? meetingLines : ["（今天没有会议）"]),
    ...(clashLines.length > 0 ? ["时间冲突（已经算好，照这个写）：", ...clashLines] : []),
    "",
    "【没做完的待办】",
    ...(todoLines.length > 0 ? todoLines : ["（没有待办）"]),
    "",
    "【最近的飞书消息】每行：[消息编号] 时间 〔会话〕发送人（来源）：内容。p2p 是私聊，会话名是对方的名字，发送人不是对方的那些就是用户自己发的；at_me 是有人 @ 了用户。",
    ...(messageLines.length > 0 ? messageLines : ["（没有消息）"]),
    "",
    "【输出】只输出一个 JSON 代码块，不要别的文字：",
    "```json",
    '{"summary":"一两句话说清今天的整体情况和最要紧的事，60 字内","focus":[{"ref":"待办编号如 T1，没有对应待办就写 null","title":"没有对应待办时写一句话动作，有就留空","note":"为什么今天要盯它、谁在等，一句话"}],"waitingLead":"一句话概括等回复的情况，没有就留空","waiting":["别人在等用户回复、用户还没回的消息编号"],"notes":[{"lead":"四到八个字的结论，如：会议撞了两次","text":"具体是哪些会或哪些事，一两句话"}],"risks":[{"lead":"可能来不及或卡住的事","text":"为什么有风险，一两句话"}]}',
    "```",
    `focus 最多 ${FOCUS_MAX} 条，按紧急程度排；waiting 最多 ${WAITING_MAX} 条，只算别人问了、用户之后没有回的；notes 写会议冲突、过期待办这类要留意的情况，最多 ${NOTES_MAX} 条；risks 最多 ${RISKS_MAX} 条。没有内容的字段输出空数组。用大白话，不用套话。`,
  ].join("\n");
}

const str = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;

/** A lead is shown in bold right before its text, so it ends like a sentence. */
const sentence = (lead: string) =>
  lead === "" || /[。！？.!?：:]$/.test(lead) ? lead : `${lead}。`;

const notes = (value: unknown, max: number, closeLead: boolean) =>
  list(value)
    .map((item) => {
      const lead = str(field(item, "lead"), 40);
      return { lead: closeLead ? sentence(lead) : lead, text: str(field(item, "text"), 300) };
    })
    .filter((item) => item.lead !== "" || item.text !== "")
    .slice(0, max);

/**
 * Turns the agent's reply into the insight. A to-do it points at gives its own title and deadline;
 * a message it cites must be one the fetch returned, and is copied from there.
 */
export function buildInsight(reply: string, input: InsightInput): VibeBossTodayInsight | null {
  const parsed = parseReplyObject(reply);
  if (parsed === null) return null;
  const summary = str(field(parsed, "summary"), 200);
  if (summary === "") return null;
  const focus = list(field(parsed, "focus"))
    .map((item) => {
      const index = Number(str(field(item, "ref"), 8).match(/^T(\d+)$/i)?.[1] ?? Number.NaN) - 1;
      const todo = input.todos[index];
      return {
        title: todo?.title ?? str(field(item, "title"), 60),
        note: str(field(item, "note"), 200),
        due: todo?.due ?? null,
      };
    })
    .filter((item) => item.title !== "")
    .slice(0, FOCUS_MAX);
  const byId = new Map(humanMessages(input.facts).map((message) => [message.id, message]));
  const waiting = [...new Set(list(field(parsed, "waiting")).map((id) => str(id, 80)))]
    .map((id) => byId.get(id))
    .filter((fact): fact is FactMessage => fact !== undefined)
    .slice(0, WAITING_MAX)
    .map((fact) => ({
      id: fact.id,
      chat: fact.chat,
      sender: shortName(fact.sender),
      at: fact.at,
      text: fact.text,
      link: fact.link,
    }));
  return {
    date: localDate(input.now),
    generatedAt: input.now.toISOString(),
    counts: {
      messages: byId.size,
      todos: input.todos.length,
      meetings: input.meetings.length,
    },
    summary,
    focus,
    waitingLead: waiting.length > 0 ? str(field(parsed, "waitingLead"), 200) : "",
    waiting,
    notes: notes(field(parsed, "notes"), NOTES_MAX, true),
    risks: notes(field(parsed, "risks"), RISKS_MAX, false),
  };
}
