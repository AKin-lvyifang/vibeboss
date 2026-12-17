// VibeBoss: the deterministic half of the daily work insight. Overdue and stalled to-dos, meeting
// clashes, what got done and the week's counts are computed here; the agent only writes sentences
// and picks which to-dos and messages matter, and every id it cites is checked against the facts.
// oxlint-disable effecttsgo/global-date -- the report follows the machine's local day and clock.
import {
  type VibeBossTodayInsight,
  type VibeBossTodayInsightLine,
  type VibeBossTodayInsightSchedule,
  type VibeBossTodayInsightTodoRef,
  type VibeBossTodayMeeting,
  type VibeBossTodayTodo,
  todayTodoDate,
} from "@t3tools/contracts";

import { messageIds } from "./TodayMessageIds.ts";
import {
  type Facts,
  type FactMessage,
  formatMessages,
  parseReply,
  gapLabels,
  humanMessages,
  localDate,
  shortName,
} from "./TodayLogic.ts";

export const DEFAULT_INSIGHT_SCHEDULE: VibeBossTodayInsightSchedule = {
  enabled: true,
  time: "09:00",
  days: "workdays",
};

const DAY = 86_400_000;
const STALLED_DAYS = 3;
const PROMPT_TEXT_MAX = 400;
const pad = (value: number) => String(value).padStart(2, "0");
const clock = (iso: string) => {
  const at = new Date(iso);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
};
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** Monday 00:00 of the week `date` falls in. */
const weekStart = (date: Date) => {
  const day = startOfDay(date);
  return new Date(day.getTime() - ((day.getDay() + 6) % 7) * DAY);
};

/** Where "yesterday" begins: the previous day, or Friday when today is Monday. */
const doneSince = (now: Date) => {
  const today = startOfDay(now);
  return new Date(today.getTime() - (today.getDay() === 1 ? 3 : 1) * DAY);
};

const dueMs = (todo: VibeBossTodayTodo) =>
  todo.due === null ? null : Date.parse(`${todo.due.date}T${todo.due.time}:00`);

export interface Computed {
  readonly clashes: VibeBossTodayInsight["clashes"];
  readonly overdue: Array<VibeBossTodayInsightTodoRef>;
  readonly stalled: Array<VibeBossTodayInsightTodoRef>;
  readonly done: VibeBossTodayInsight["done"];
  readonly week: VibeBossTodayInsight["week"];
  readonly open: Array<VibeBossTodayTodo>;
}

/** Meetings worth going to that overlap, grouped by the start of each overlapping run. */
export function meetingClashes(meetings: ReadonlyArray<VibeBossTodayMeeting>) {
  const kept = meetings
    .filter(
      (item) =>
        !item.canceled && !item.allDay && item.myStatus !== "declined" && item.tier !== "lo",
    )
    .toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const clashes: Array<{ start: string; titles: Array<string> }> = [];
  let group: Array<VibeBossTodayMeeting> = [];
  let groupEnd = 0;
  const flush = () => {
    if (group.length > 1 && group[0] !== undefined) {
      clashes.push({ start: clock(group[0].start), titles: group.map((item) => item.title) });
    }
  };
  for (const meeting of kept) {
    const start = Date.parse(meeting.start);
    if (group.length > 0 && start < groupEnd) {
      group.push(meeting);
      groupEnd = Math.max(groupEnd, Date.parse(meeting.end));
    } else {
      flush();
      group = [meeting];
      groupEnd = Date.parse(meeting.end);
    }
  }
  flush();
  return clashes;
}

export function compute(input: {
  readonly todos: ReadonlyArray<VibeBossTodayTodo>;
  readonly meetings: ReadonlyArray<VibeBossTodayMeeting>;
  readonly now: Date;
}): Computed {
  const now = input.now.getTime();
  const today = localDate(input.now);
  const monday = localDate(weekStart(input.now));
  const nextMonday = localDate(new Date(weekStart(input.now).getTime() + 7 * DAY));
  const since = doneSince(input.now).getTime();
  const todayStart = startOfDay(input.now).getTime();
  const live = input.todos.filter((todo) => todo.tier !== "lo");
  const open = live.filter((todo) => !todo.done && todayTodoDate(todo) < nextMonday);
  const overdue = open
    .filter((todo) => (dueMs(todo) ?? Number.POSITIVE_INFINITY) < now)
    .map((todo) => ({ todoId: todo.id, title: todo.title, since: todo.due?.date ?? today }));
  const late = new Set(overdue.map((item) => item.todoId));
  const stalled = open
    .filter(
      (todo) =>
        !late.has(todo.id) &&
        todo.tier === "hi" &&
        now - Date.parse(todo.createdAt) >= STALLED_DAYS * DAY,
    )
    .map((todo) => ({ todoId: todo.id, title: todo.title, since: todo.createdAt }));
  const doneAt = (todo: VibeBossTodayTodo) =>
    todo.done && todo.doneAt !== undefined ? Date.parse(todo.doneAt) : Number.NaN;
  const done = input.todos
    .filter((todo) => doneAt(todo) >= since && doneAt(todo) < todayStart)
    .toSorted((a, b) => doneAt(a) - doneAt(b))
    .map((todo) => ({ title: todo.title, at: todo.doneAt ?? "", people: [...todo.people] }));
  const weekDone = input.todos.filter(
    (todo) => todo.done && todo.doneAt !== undefined && localDate(new Date(todo.doneAt)) >= monday,
  ).length;
  return {
    clashes: meetingClashes(input.meetings),
    overdue,
    stalled,
    done,
    week: { done: weekDone, open: open.length },
    open,
  };
}

export function insightPrompt(input: {
  readonly notes?: ReadonlyMap<string, string>;
  readonly facts: Facts;
  readonly goals: string;
  readonly meetings: ReadonlyArray<VibeBossTodayMeeting>;
  readonly computed: Computed;
  readonly now: Date;
}): string {
  const { computed } = input;
  const todos = computed.open.map((todo, index) => {
    const due = todo.due === null ? "无截止" : `截止 ${todo.due.date} ${todo.due.time}`;
    const tier = { hi: "重要", mid: "普通", lo: "不用做" }[todo.tier];
    return `[T${index + 1}] ${todo.title}（${tier}，${due}，相关方：${todo.people.join("、") || "无"}）`;
  });
  const meetings = input.meetings
    .filter((item) => !item.canceled && item.myStatus !== "declined")
    .map((item) => `${clock(item.start)}–${clock(item.end)} ${item.title}`);
  const messages = formatMessages(humanMessages(input.facts), PROMPT_TEXT_MAX, input.notes);
  const already = [
    ...computed.clashes.map((item) => `${item.start} 会议撞车：${item.titles.join("、")}`),
    ...computed.overdue.map((item) => `已过期：${item.title}（原定 ${item.since}）`),
    ...computed.stalled.map((item) => `一直没动：${item.title}`),
  ];
  return [
    "你是用户的工作管家，要给用户写今天的工作洞察。下面只有事实。不要运行任何工具。",
    `现在是 ${localDate(input.now)} ${clock(input.now.toISOString())}。`,
    "",
    "【用户的目标与原则】",
    input.goals.trim() || "（暂无）",
    "",
    "【本周没做完的待办】每行：[待办编号] 标题（轻重，截止，相关方）",
    ...(todos.length > 0 ? todos : ["（无）"]),
    "",
    "【今天的会议】",
    ...(meetings.length > 0 ? meetings : ["（无）"]),
    "",
    "【系统已经算好的提醒，报告里会单独列出，不用重复】",
    ...(already.length > 0 ? already : ["（无）"]),
    "",
    "【最近的飞书消息】按会话列出，每行是 [M编号] 时间 发送人：内容。依据对话判断谁在等用户回复，身份不明确时不要猜。",
    messages || "（无）",
    "",
    "【输出】只输出一个 JSON 代码块，不要别的文字。句子用书面语，短，具体到人和时间：",
    "```json",
    '{"lead":"一两句话总结今天最要紧的事","focus":[{"todoId":"上面的待办编号","text":"为什么今天要盯它，一句话"}],"replies":[{"messageIds":["M1"],"text":"谁在等用户回什么，一句话"}],"risks":[{"todoId":"待办编号或 null","text":"系统没算到、但用户该注意的风险，一句话"}],"updates":[{"messageIds":["M2"],"text":"和用户有关、但不用他回复的进展，一句话"}],"advice":["今天怎么安排的建议，一句话"]}',
    "```",
    "focus 最多 3 条，按轻重排；replies 只挑别人明确在等用户本人回答、而且后面还没看到用户回复的，最多 4 条；risks 最多 2 条；updates 最多 4 条；advice 最多 3 条。没有就给空数组。",
  ].join("\n");
}

export function pickPrompt(messages: readonly FactMessage[], goals: string) {
  return [
    "从这批飞书消息中挑出和用户有关的待回复、进展和风险。不要运行任何工具。",
    "同时挑出明确的答复或已解决的消息，备注中说明已回复；已经有人回复或已解决的不要挑成‘在等回复’。身份不明确时不要猜。",
    goals.trim(),
    formatMessages(messages, PROMPT_TEXT_MAX),
    '最多 40 条。只输出 JSON 数组，每条形如 {"messageId":"M1","note":"一句话说明"}。没有就输出 []。',
  ].join("\n");
}

export function parsePicks(text: string, batch: readonly FactMessage[]) {
  const drafts = parseReply(text);
  if (!drafts) return null;
  const { resolve } = messageIds(batch);
  const picks = new Map<string, string>();
  for (const draft of drafts) {
    const id = resolve(draft?.messageId);
    if (!id) continue;
    const note =
      "note" in draft && typeof draft.note === "string" ? draft.note.trim().slice(0, 160) : "";
    picks.set(id, note);
    if (picks.size >= 40) break;
  }
  return drafts.length && !picks.size ? null : [...picks].map(([id, note]) => ({ id, note }));
}

const str = (value: unknown, max = 300) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const list = (value: unknown, max: number) =>
  (Array.isArray(value) ? value : [])
    .filter((item): item is Record<string, unknown> => item !== null && typeof item === "object")
    .slice(0, max);

/** The JSON object in the agent's reply, from a ```json block or the first brace on. */
export function parseInsightReply(text: string): Record<string, unknown> | null {
  const block = text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? text.slice(text.indexOf("{"));
  try {
    const parsed: unknown = JSON.parse(block.trim());
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Builds the report from the agent's reply. Lines citing a to-do or message the facts do not have
 * are dropped, so every title, sender, time and link is copied, never written by the agent.
 */
export function buildInsight(input: {
  readonly reply: Record<string, unknown>;
  readonly facts: Facts;
  readonly todos: ReadonlyArray<VibeBossTodayTodo>;
  readonly meetings: number;
  readonly computed: Computed;
  readonly now: Date;
  readonly durationMs: number;
  readonly readMessages?: number;
}): VibeBossTodayInsight {
  const todos = new Map(input.todos.map((todo) => [todo.id, todo]));
  // The prompt numbers open to-dos T1, T2…; long ids get shortened by the model.
  const findTodo = (value: unknown) => {
    const cited = str(value);
    const numbered = /^T(\d+)$/i.exec(cited);
    if (numbered !== null) return input.computed.open[Number(numbered[1]) - 1];
    return todos.get(cited);
  };
  const messages = new Map(input.facts.messages.map((message) => [message.id, message]));
  const todoLine = (item: Record<string, unknown>, required: boolean) => {
    const text = str(item.text);
    const todo = findTodo(item.todoId);
    if (text === "" || (required && todo === undefined)) return null;
    return { text, todoId: todo?.id ?? null, title: todo?.title ?? "", messages: [] };
  };
  const messageLine = (item: Record<string, unknown>) => {
    const text = str(item.text);
    const cited = (Array.isArray(item.messageIds) ? item.messageIds : [])
      .map((id) => messages.get(str(id)))
      .filter((message) => message !== undefined)
      .slice(0, 3)
      .map((message) => ({
        id: message.id,
        chat: message.chat,
        sender: shortName(message.sender),
        at: message.at,
        text: message.text,
        link: message.link,
      }));
    if (text === "" || cited.length === 0) return null;
    return { text, todoId: null, title: "", messages: cited };
  };
  const lines = (
    value: unknown,
    max: number,
    toLine: (item: Record<string, unknown>) => VibeBossTodayInsightLine | null,
  ) => list(value, max).flatMap((item) => toLine(item) ?? []);
  const { reply, computed } = input;
  return {
    date: localDate(input.now),
    generatedAt: input.now.toISOString(),
    durationMs: input.durationMs,
    read: {
      messages: input.readMessages ?? humanMessages(input.facts).length,
      todos: computed.open.length,
      meetings: input.meetings,
    },
    lead: str(reply.lead, 400),
    focus: lines(reply.focus, 3, (item) => todoLine(item, true)),
    replies: lines(reply.replies, 4, messageLine),
    clashes: computed.clashes,
    overdue: computed.overdue,
    stalled: computed.stalled,
    risks: lines(reply.risks, 2, (item) => todoLine(item, false)),
    updates: lines(reply.updates, 4, messageLine),
    done: computed.done,
    week: computed.week,
    advice: (Array.isArray(reply.advice) ? reply.advice : [])
      .map((item) => str(item))
      .filter((item) => item !== "")
      .slice(0, 3),
    gaps: gapLabels(input.facts),
  };
}

/** Today's scheduled run time, or null when the schedule skips today. */
export function scheduledAt(schedule: VibeBossTodayInsightSchedule, now: Date): Date | null {
  if (!schedule.enabled) return null;
  const weekday = now.getDay();
  if (schedule.days === "workdays" && (weekday === 0 || weekday === 6)) return null;
  const [hours, minutes] = schedule.time.split(":").map(Number);
  const at = new Date(now);
  at.setHours(hours ?? 9, minutes ?? 0, 0, 0);
  return at;
}

type AutoAttempts = Readonly<Record<string, { readonly count: number; readonly lastAt: string }>>;
const RETRY_DELAY = 30 * 60_000;
const ATTEMPT_DAYS = 7;

/** Today's slot and the immediately preceding plan day share the same per-report budget. */
export function dueInsightDate(
  now: Date,
  schedule: VibeBossTodayInsightSchedule,
  published: readonly string[],
  attempts: AutoAttempts = {},
  enabledSince?: string,
): string | null {
  if (!schedule.enabled) return null;
  const eligible = (date: string) => {
    const attempt = attempts[date];
    return (
      !published.includes(date) &&
      (!attempt || (attempt.count < 3 && now.getTime() - Date.parse(attempt.lastAt) >= RETRY_DELAY))
    );
  };
  const at = scheduledAt(schedule, now);
  const today = localDate(now);
  if (at && now >= at && eligible(today)) return today;

  const previous = startOfDay(now);
  do {
    previous.setDate(previous.getDate() - 1);
  } while (scheduledAt(schedule, previous) === null);
  const date = localDate(previous);
  return (!enabledSince || date >= enabledSince) && eligible(date) ? date : null;
}

export function recordInsightAttempt(
  attempts: AutoAttempts | undefined,
  date: string,
  event: "started" | "failed",
  lastAt: string,
): AutoAttempts {
  const count = (attempts?.[date]?.count ?? 0) + (event === "started" ? 1 : 0);
  const next = { ...attempts, [date]: { count, lastAt } };
  // Weekend runs on "daily" must not evict Friday when the user switches back to "workdays".
  const earliest = new Date(lastAt);
  earliest.setDate(earliest.getDate() - (ATTEMPT_DAYS - 1));
  const cutoff = localDate(earliest);
  return Object.fromEntries(Object.entries(next).filter(([day]) => day >= cutoff));
}
