// VibeBoss: the deterministic half of the Today extraction. The fetch gives facts, the agent
// judges; this file builds the judging prompt, checks every message id the agent cites against the
// facts, copies facts onto the to-do, and merges without duplicates or overwriting user edits.
// oxlint-disable effecttsgo/global-date -- local-time formatting for lark-cli, which wants the machine's offset.
import type {
  VibeBossTodayDoneProof,
  VibeBossTodayExtractSchedule,
  VibeBossTodayMessage,
  VibeBossTodayTodoPatch,
  VibeBossTodayTier,
  VibeBossTodayTodo,
} from "@t3tools/contracts";

import { lastMessageTime } from "./TodayShelving.ts";
import * as Schema from "effect/Schema";

const FactMessage = Schema.Struct({
  id: Schema.String,
  chatId: Schema.NullOr(Schema.String),
  chat: Schema.String,
  chatType: Schema.String,
  sender: Schema.String,
  senderType: Schema.String,
  fromSelf: Schema.optional(Schema.Boolean),
  at: Schema.String,
  text: Schema.String,
  link: Schema.String,
  deleted: Schema.optional(Schema.Boolean),
  pinned: Schema.optional(Schema.Boolean),
  at_me: Schema.optional(Schema.Boolean),
  p2p: Schema.optional(Schema.Boolean),
});
export type FactMessage = typeof FactMessage.Type;
export const LegacyFacts = Schema.Struct({
  start: Schema.optional(Schema.String),
  end: Schema.optional(Schema.String),
  messages: Schema.Array(FactMessage),
  gaps: Schema.Array(
    Schema.Struct({
      scope: Schema.String,
      chat: Schema.optional(Schema.String),
      error: Schema.String,
    }),
  ),
});
export const Facts = Schema.Struct({
  ...LegacyFacts.fields,
  skippedChatIds: Schema.optional(Schema.Array(Schema.String)),
  selfIdentityKnown: Schema.optional(Schema.Boolean),
  chats: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        mode: Schema.String,
      }),
    ),
  ),
  gaps: Schema.Array(
    Schema.Struct({
      scope: Schema.String,
      chat: Schema.optional(Schema.String),
      error: Schema.String,
      chatId: Schema.optional(Schema.String),
    }),
  ),
});
export type Facts = typeof Facts.Type;

/** A tier the user set by hand, shown to the agent as an example. */
export interface Correction {
  readonly title: string;
  readonly chat: string;
  readonly tier: VibeBossTodayTier;
}

const DEFAULT_TIME = "18:00";
const PROMPT_TEXT_MAX = 600;
const TIERS = new Set(["hi", "mid", "lo"]);

/** Messages people wrote; bots and system notices only add noise. */
export const humanMessages = (facts: Facts) =>
  facts.messages.filter((message) => message.senderType === "user" && message.deleted !== true);

export const gapLabels = (facts: Facts) =>
  facts.gaps.map((gap) => (gap.chat ? `${gap.chat}：${gap.error}` : `${gap.scope}：${gap.error}`));

/** Lark display names look like "Laughing YU (余磊)"; keep the name in brackets when there is one. */
export const shortName = (name: string) =>
  name.match(/[（(]([^()（）]+)[)）]\s*$/)?.[1]?.trim() ?? name.trim();

/** Chat names can be empty or shared by different conversations. */
export function formatMessages(
  messages: readonly FactMessage[],
  textMax: number,
  notes?: ReadonlyMap<string, string>,
) {
  const groups = new Map<
    string,
    { name: string; pinned: boolean; direct: boolean; rows: string[] }
  >();
  for (const [index, message] of messages.entries()) {
    const key = message.chatId || message.id;
    const group = groups.get(key) ?? {
      name: message.chat || "未命名会话",
      pinned: false,
      direct: false,
      rows: [],
    };
    group.pinned ||= message.pinned === true;
    group.direct ||= message.p2p === true || message.chatType === "p2p";
    const text = message.text.replace(/\s+/g, " ").slice(0, textMax);
    const at = message.at.replace(/^\d{4}-/, "");
    const note = notes?.get(message.id);
    group.rows.push(
      `[M${index + 1}] ${at} ${shortName(message.sender)}${message.fromSelf ? "（本人）" : ""}${message.at_me ? "（@我）" : ""}：${text}${note ? `（挑选备注：${note}）` : ""}`,
    );
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ name, pinned, direct, rows }) =>
      [`〔${name}〕${pinned ? "（置顶）" : ""}${direct ? "（私聊）" : ""}`, ...rows].join("\n"),
    )
    .join("\n");
}

/** Find a continuous prefix. Exponential probing limits work to the size of this batch. */
export function fittingCount(available: number, fits: (count: number) => boolean) {
  let low = 0;
  let high = 1;
  while (high < available && fits(high)) {
    low = high;
    high = Math.min(available, high * 2);
  }
  high = Math.min(high, available);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  return low;
}

const eligibleSource = (todo: VibeBossTodayTodo) =>
  todo.source !== "reminders" && todo.reminderId === undefined;

export function followupCandidates(
  todos: readonly VibeBossTodayTodo[],
  nowMs: number,
  throughMs = nowMs,
  batch: readonly FactMessage[] = [],
) {
  const ids = new Set(batch.map((m) => m.chatId));
  const names = new Set(batch.map((m) => m.chat).filter(Boolean));
  const relevant = (todo: VibeBossTodayTodo) =>
    todo.chatId ? ids.has(todo.chatId) : names.has(todo.chat);
  const cutoff = nowMs - 7 * 86_400_000;
  return todos
    .filter((todo) => {
      if (!eligibleSource(todo)) return false;
      if (!todo.done) return true;
      const completed = Date.parse(todo.doneAt ?? "");
      return completed >= cutoff && completed <= throughMs;
    })
    .toSorted(
      (a, b) =>
        Number(relevant(b)) - Number(relevant(a)) ||
        Date.parse(b.doneAt ?? b.createdAt) - Date.parse(a.doneAt ?? a.createdAt),
    )
    .slice(0, 80)
    .map((todo, i) => ({ alias: `T${i + 1}`, todo }));
}

export function judgePrompt(input: {
  readonly facts: Facts;
  readonly candidates: ReturnType<typeof followupCandidates>;
  readonly goals: string;
  readonly projects: ReadonlyArray<string>;
  readonly projectRules: Readonly<Record<string, string>>;
  readonly corrections: ReadonlyArray<Correction>;
  readonly today: string;
}): string {
  const lines = formatMessages(humanMessages(input.facts), PROMPT_TEXT_MAX);
  const rules = Object.entries(input.projectRules).map(
    ([chat, project]) => `- 〔${chat}〕里的事归入「${project}」`,
  );
  const corrections = input.corrections.map(
    (item) =>
      `- 〔${item.chat}〕「${item.title}」：${{ hi: "重要", mid: "普通", lo: "不用做" }[item.tier]}`,
  );
  return [
    "你是用户的工作管家。下面是用户飞书里最近的消息，只有事实。找出需要用户本人动手的事，整理成待办。不要运行任何工具。",
    `今天是 ${input.today}。`,
    "",
    "【用户的目标与原则】",
    input.goals.trim() || "（暂无）",
    "",
    `【已有项目】${input.projects.join("、") || "（暂无）"}。优先归入已有项目，确实不属于任何一个时再新建，名字要短。`,
    ...(rules.length > 0 ? ["用户定过的归属：", ...rules] : []),
    ...(corrections.length > 0 ? ["", "【用户改过的轻重，照这个口径判断】", ...corrections] : []),
    "",
    "【已有待办】",
    ...input.candidates.map(
      ({ alias, todo }) =>
        `[${alias}] ${todo.title}（${todo.project}·${todo.done ? "已完成" : todo.tier === "lo" ? "不用做" : "未完成"}）`,
    ),
    "新消息属于已有待办、且还需要用户动手时，必须填写 todo，值为对应别名；新待办省略 todo；同一件事如先办完又有新要求，按发生时间分别输出完成记录和新要求，不能合并消息编号。普通待办草稿必须有标题，messageId 选最能代表这件事的一条，relatedMessageIds 只选同一件事的其他消息。",
    '已有待办确已全部办完时只输出 {"finished":true,"todo":"T1","messageId":"M1","finishKind":"selfReply 或 confirmed"}。selfReply 只认标记（本人）的原话中已给出结论或已交付；confirmed 只认对方明确确认交付物已收到或问题已解决。单说收到、好的、谢谢、承诺稍后发，均跳过。不可把其他人的结论算作本人回复。',
    '另在相关草稿中用 requestIds 引用明确催本人回答的消息，replyId 引用本人已回答该追问的消息；普通聊天、回执不算。若仅解除等待而没有新任务，用 {"waitingOnly":true,"todo":"T1","messageId":"M1","replyId":"M1"}，不重开待办。',
    "【消息】按会话列出，每行是 [M编号] 时间 发送人：内容。",
    lines,
    "",
    "【输出】只输出一个 JSON 代码块，不要别的文字：",
    "```json",
    `[{"todo":"${input.candidates[0]?.alias ?? "T1"}","messageId":"M1","relatedMessageIds":["M2"],"title":"一句话动作，20 字内","project":"项目名","tier":"hi|mid|lo","due":{"date":"YYYY-MM-DD","time":"HH:MM 或 null"} 或 null,"people":["和这件事有关的人，只写名字"],"why":"为什么是这个轻重，一句话","background":"来龙去脉，2 到 3 句","asks":["要用户做的具体事"],"waiting":"谁在等、什么时候要"}]`,
    "```",
    "todo 只在属于已有待办时填，值只写别名本身（如 T1）；新待办不要这个字段。",
    "tier：hi＝重要（要用户亲自推进、给结论，或有人在等他），mid＝普通（要做但常规），lo＝不用做（只是知会）。没有待办或可核实的进展就输出 []。",
  ].join("\n");
}

export interface Draft {
  readonly todo?: unknown;
  readonly finished?: unknown;
  readonly evidence?: unknown;
  readonly finishKind?: unknown;
  readonly requestIds?: unknown;
  readonly replyId?: unknown;
  readonly waitingOnly?: unknown;
  readonly messageId?: unknown;
  readonly relatedMessageIds?: unknown;
  readonly title?: unknown;
  readonly project?: unknown;
  readonly tier?: unknown;
  readonly due?: unknown;
  readonly people?: unknown;
  readonly why?: unknown;
  readonly background?: unknown;
  readonly asks?: unknown;
  readonly waiting?: unknown;
}

const str = (value: unknown, max = 400) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const strings = (value: unknown, max: number) =>
  Array.isArray(value)
    ? value
        .map((item) => str(item, 200))
        .filter((item) => item !== "")
        .slice(0, max)
    : [];

/** The JSON array in the agent's reply, from a ```json block or the first bracket on. */
export function parseReply(text: string): ReadonlyArray<Draft> | null {
  const block = text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? text.slice(text.indexOf("["));
  try {
    const parsed: unknown = JSON.parse(block.trim());
    return Array.isArray(parsed) ? (parsed as Array<Draft>) : null;
  } catch {
    return null;
  }
}

function due(value: unknown): VibeBossTodayTodo["due"] {
  if (value === null || typeof value !== "object") return null;
  const { date, time } = value as { date?: unknown; time?: unknown };
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return {
    date,
    time: typeof time === "string" && /^\d{2}:\d{2}$/.test(time) ? time : DEFAULT_TIME,
  };
}

const toMessage = (fact: FactMessage): VibeBossTodayMessage => ({
  id: fact.id,
  chat: fact.chat,
  sender: shortName(fact.sender),
  at: fact.at,
  text: fact.text,
  link: fact.link,
});

const messageText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ text: Schema.String })),
);
function isAcknowledgement(raw: string) {
  const decoded = raw.trimStart().startsWith("{") ? messageText(raw) : null;
  const text = decoded?._tag === "Some" ? decoded.value.text.trim() : raw.trim();
  const phrases = text
    .split(/[。.!！~～,，、]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  return phrases.every((phrase) =>
    /^(?:好[的嘞]?|收到了?|已收悉|明白了?|谢谢|感谢|ok(?:ay)?|got it|thanks)$/iu.test(phrase),
  );
}

function waitingEvidence(
  draft: Draft,
  facts: ReadonlyMap<string, FactMessage>,
  primary: FactMessage,
  todo?: VibeBossTodayTodo,
) {
  const related = (fact?: FactMessage) =>
    fact &&
    Number.isFinite(Date.parse(fact.at)) &&
    (fact.id === primary.id || (!!primary.chatId && primary.chatId === fact.chatId));
  const reply = facts.get(str(draft.replyId));
  const lastReplyAt =
    reply &&
    related(reply) &&
    reply.fromSelf === true &&
    !isAcknowledgement(reply.text) &&
    !(Date.parse(todo?.lastReplyAt ?? "") >= Date.parse(reply.at))
      ? reply.at
      : todo?.lastReplyAt;
  const asks = strings(draft.requestIds, 20)
    .map((id) => facts.get(id))
    .filter(
      (m): m is FactMessage =>
        !!m && !!related(m) && m.fromSelf === false && !isAcknowledgement(m.text),
    );
  if (!asks.length && lastReplyAt === todo?.lastReplyAt) return {};
  const requests = new Map((todo?.replyRequests ?? []).map((m) => [m.id, m]));
  for (const m of asks) requests.set(m.id, toMessage(m));
  return {
    lastReplyAt,
    replyRequests: [...requests.values()]
      .filter((m) => !lastReplyAt || Date.parse(m.at) > Date.parse(lastReplyAt))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
  };
}

export function canAutoComplete(todo: VibeBossTodayTodo) {
  return !todo.done && !todo.autoDoneOff && todo.tier !== "lo" && eligibleSource(todo);
}

export function completeWithProof(
  todo: VibeBossTodayTodo,
  proof: VibeBossTodayDoneProof,
  now: string,
): VibeBossTodayTodo {
  return {
    ...todo,
    done: true,
    doneAt: now,
    doneBy: "auto",
    doneProof: proof,
    shelvedAt: undefined,
    newsAt: undefined,
    snoozedUntil: undefined,
    snoozeMode: undefined,
    replyRequests: undefined,
  };
}

/**
 * Turns the agent's drafts into to-dos. A draft citing a message the fetch did not return is
 * dropped, so every id, sender, time and link comes from the facts.
 */
export function applyTodoDrafts(input: {
  readonly drafts: ReadonlyArray<Draft>;
  readonly facts: Facts;
  readonly candidates: ReturnType<typeof followupCandidates>;
  readonly todos: readonly VibeBossTodayTodo[];
  readonly projectRules: Readonly<Record<string, string>>;
  readonly now: string;
  readonly newId: () => string;
  readonly autoDone?: boolean;
}) {
  const byId = new Map(humanMessages(input.facts).map((message) => [message.id, message]));
  const taken = knownMessageIds([
    ...input.todos,
    ...input.candidates.map((candidate) => candidate.todo),
  ]);
  const latest = new Map(input.todos.map((todo) => [todo.id, todo]));
  const owners = new Map<string, string | null>();
  for (const todo of input.todos) {
    for (const message of todo.messages) {
      const owner = owners.get(message.id);
      owners.set(message.id, owner === undefined || owner === todo.id ? todo.id : null);
    }
  }
  const aliases = new Map(input.candidates.map(({ alias, todo }) => [alias, todo]));
  const added = new Map<string, VibeBossTodayTodo>();
  const updated = new Set<string>();
  const autoDoneIds = new Set<string>();
  const timeOf = (draft: Draft) => Date.parse(byId.get(str(draft?.messageId))?.at ?? "") || 0;
  const drafts = input.drafts.toSorted(
    (a, b) => timeOf(a) - timeOf(b) || Number(b?.finished === true) - Number(a?.finished === true),
  );
  for (const draft of drafts) {
    if (!draft || typeof draft !== "object") continue;
    const primary = byId.get(str(draft.messageId));
    const title = str(draft.title, 60);
    if (!primary) continue;
    if ((draft.finished !== undefined && draft.finished !== false) || draft.waitingOnly === true) {
      const before = aliases.get(str(draft.todo));
      const target = before && latest.get(before.id);
      if (!target || !eligibleSource(target) || !Number.isFinite(Date.parse(primary.at))) continue;
      const owner = owners.get(primary.id);
      if (owner !== undefined && owner !== target.id) continue;
      const waiting = waitingEvidence(draft, byId, primary, target);
      if (draft.waitingOnly === true && draft.finished === undefined) {
        if (Object.keys(waiting).length) {
          latest.set(target.id, {
            ...target,
            ...waiting,
            ...(target.shelvedAt ? { shelvedAt: undefined, newsAt: input.now } : {}),
          });
          updated.add(target.id);
        }
        continue;
      }
      if (
        draft.finished !== true ||
        target.done ||
        target.tier === "lo" ||
        before?.statusEditedAt !== target.statusEditedAt ||
        Date.parse(target.statusEditedAt ?? "") >= Date.parse(primary.at) ||
        before?.title !== target.title ||
        (target.source === "manual" && Date.parse(target.createdAt) > Date.parse(primary.at)) ||
        Date.parse(primary.at) < lastMessageTime(target) ||
        isAcknowledgement(primary.text)
      )
        continue;
      const label = draft.finishKind;
      if (
        !(label === "selfReply" && primary.fromSelf === true) &&
        !(label === "confirmed" && primary.fromSelf === false)
      )
        continue;
      const message = toMessage(primary);
      const proof: VibeBossTodayDoneProof = {
        kind: "lark",
        label,
        source: primary.chat,
        who: message.sender,
        quote: primary.text,
        at: primary.at,
        ...(primary.link ? { link: primary.link } : {}),
      };
      const withMessage = {
        ...target,
        ...waiting,
        messages: owner === target.id ? target.messages : [...target.messages, message],
      };
      if (input.autoDone !== false && !target.autoDoneOff) {
        latest.set(target.id, completeWithProof(withMessage, proof, input.now));
        autoDoneIds.add(target.id);
      } else if (owner !== target.id) {
        latest.set(target.id, { ...withMessage, shelvedAt: undefined, newsAt: input.now });
        updated.add(target.id);
      }
      taken.add(primary.id);
      owners.set(primary.id, target.id);
      continue;
    }
    if (!title) continue;
    const fresh = taken.has(primary.id) ? [] : [primary];
    const cited = new Set([primary.id]);
    if (Array.isArray(draft.relatedMessageIds)) {
      let related = 0;
      for (const raw of draft.relatedMessageIds) {
        const id = str(raw, 200);
        const fact = byId.get(id);
        if (!fact || cited.has(id)) continue;
        cited.add(id);
        if (taken.has(id) || related === 8) continue;
        fresh.push(fact);
        related++;
      }
    }
    const main = fresh[0];
    if (!main) {
      const snapshot = aliases.get(str(draft.todo));
      const target = snapshot && latest.get(snapshot.id);
      if (target && eligibleSource(target) && owners.get(primary.id) === target.id) {
        const waiting = waitingEvidence(draft, byId, primary, target);
        if (Object.keys(waiting).length) latest.set(target.id, { ...target, ...waiting });
      }
      continue;
    }
    fresh.forEach((message) => taken.add(message.id));
    const messages = fresh.map(toMessage);
    const snapshot = aliases.get(str(draft.todo).match(/^T\d+/)?.[0] ?? "");
    const citedOwners = new Set(
      [...cited].filter((id) => owners.has(id)).map((id) => owners.get(id)),
    );
    const soleOwner = !str(draft.todo) && citedOwners.size === 1 ? [...citedOwners][0] : null;
    const targetId = snapshot?.id ?? soleOwner;
    const target = targetId ? (added.get(targetId) ?? latest.get(targetId)) : undefined;
    if (target && eligibleSource(target)) {
      const before = snapshot ?? input.candidates.find(({ todo }) => todo.id === target.id)?.todo;
      const keepDone =
        target.done &&
        (target.doneBy === "auto" && target.doneProof
          ? Math.max(...fresh.map((m) => Date.parse(m.at))) < Date.parse(target.doneProof.at)
          : !before?.done ||
            target.doneAt !== before.doneAt ||
            Date.parse(target.doneAt ?? "") >= Date.parse(input.facts.end ?? ""));
      const destination = added.has(target.id) ? added : latest;
      destination.set(target.id, {
        ...target,
        ...waitingEvidence(draft, byId, primary, target),
        ...(keepDone ? {} : { newsAt: input.now }),
        ...(target.shelvedAt && !keepDone ? { shelvedAt: undefined } : {}),
        ...(target.done && !keepDone
          ? { done: false, doneAt: undefined, doneBy: undefined, doneProof: undefined }
          : {}),
        messages: [
          ...new Map([...target.messages, ...messages].map((m) => [m.id, m])).values(),
        ].sort((a, b) => a.at.localeCompare(b.at)),
      });
      for (const message of fresh) owners.set(message.id, target.id);
      if (destination === latest) updated.add(target.id);
      continue;
    }
    const tier = str(draft.tier);
    const id = input.newId();
    for (const message of fresh) owners.set(message.id, id);
    added.set(id, {
      id,
      title,
      project: input.projectRules[main.chat] ?? (str(draft.project, 20) || "杂事"),
      tier: TIERS.has(tier) ? (tier as VibeBossTodayTier) : "mid",
      due: due(draft.due),
      people: [...new Set(strings(draft.people, 6).map(shortName))],
      done: false,
      createdAt: input.now,
      source: "lark",
      why: str(draft.why, 200),
      background: str(draft.background, 600),
      asks: strings(draft.asks, 6),
      waiting: str(draft.waiting, 200),
      chat: main.chat,
      ...(main.chatId ? { chatId: main.chatId } : {}),
      ...(main.p2p || main.chatType === "p2p" ? { directChat: true } : {}),
      ...waitingEvidence(draft, byId, primary),
      messages: messages.sort((a, b) => a.at.localeCompare(b.at)),
    });
  }
  return {
    todos: [...added.values(), ...latest.values()],
    autoDoneIds: [...autoDoneIds],
    added: added.size,
    updated: updated.size,
  };
}

/** Message ids already turned into to-dos, done or not, so a later run never repeats them. */
const knownMessageIds = (todos: ReadonlyArray<VibeBossTodayTodo>) =>
  new Set(todos.flatMap((todo) => todo.messages.map((message) => message.id)));

const pad = (value: number) => String(value).padStart(2, "0");

/** A local ISO time with its UTC offset, as lark-cli expects. */
export function localIso(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export const localDate = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const HOUR = 3_600_000;

export const DEFAULT_EXTRACT_SCHEDULE: VibeBossTodayExtractSchedule = {
  enabled: true,
  autoDone: true,
  shelf: true,
  remind: true,
  times: ["08:30"],
  days: "daily",
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Valid, unique times in the order the user added them; null when none is left. */
export function cleanTimes(times: ReadonlyArray<string>): string[] | null {
  const kept = [...new Set(times.filter((time) => TIME.test(time)))];
  return kept.length === 0 ? null : kept;
}

/** The latest scheduled time today that has passed, or null when none has or the day is skipped. */
export function extractSlot(schedule: VibeBossTodayExtractSchedule, now: Date): Date | null {
  if (!schedule.enabled) return null;
  const weekday = now.getDay();
  if (schedule.days === "workdays" && (weekday === 0 || weekday === 6)) return null;
  let latest: Date | null = null;
  for (const time of schedule.times) {
    if (!TIME.test(time)) continue;
    const [hours = 0, minutes = 0] = time.split(":").map(Number);
    const at = new Date(now);
    at.setHours(hours, minutes, 0, 0);
    if (at <= now && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/** From the last successful run (with a small overlap), at most 72 hours back, 48 hours the first time. */
export function windowStart(now: Date, lastSuccessAt: string | null): Date {
  const last = lastSuccessAt === null ? Number.NaN : Date.parse(lastSuccessAt);
  const from = Number.isNaN(last) ? now.getTime() - 48 * HOUR : last - HOUR / 6;
  return new Date(Math.max(from, now.getTime() - 72 * HOUR));
}

interface ProviderInstanceLike {
  readonly driver: string;
  readonly enabled?: boolean | undefined;
  readonly config?: unknown;
}

/**
 * Whether the user added Doubao Work under providers and left it on. Today pulls Lark to-dos only
 * then, so there is one place to set the agent up. Matched by executable name, like the web preset.
 */
export function doubaoProviderAdded(instances: Readonly<Record<string, ProviderInstanceLike>>) {
  return Object.values(instances).some((instance) => {
    const config = instance.config as Readonly<Record<string, unknown>> | undefined;
    const command = typeof config?.commandPath === "string" ? config.commandPath : "";
    const executable = command.trim().split(/[\\/]/).pop() ?? "";
    return (
      instance.driver === "acpRegistry" &&
      instance.enabled !== false &&
      config?.source === "local" &&
      executable.replace(/\.(?:exe|cmd)$/i, "").toLowerCase() === "doubao"
    );
  });
}

/** Splits off done to-dos finished at or before `cutoffMs`, which leave the live list. */
export function splitExpired(todos: ReadonlyArray<VibeBossTodayTodo>, cutoffMs: number) {
  const isExpired = (todo: VibeBossTodayTodo) =>
    todo.done && todo.doneAt !== undefined && Date.parse(todo.doneAt) <= cutoffMs;
  return { live: todos.filter((todo) => !isExpired(todo)), expired: todos.filter(isExpired) };
}

export const acknowledgeNews = (todo: VibeBossTodayTodo, patch: VibeBossTodayTodoPatch) =>
  patch.done === true || patch.seenNewsAt === todo.newsAt ? undefined : todo.newsAt;
