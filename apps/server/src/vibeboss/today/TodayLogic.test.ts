// oxlint-disable effecttsgo/global-date -- checks the local-time window helper with fixed dates.
import { assert, it } from "@effect/vitest";
import { todayTodoDate, type VibeBossTodayTodo } from "@t3tools/contracts/vibebossToday";

import {
  acknowledgeNews,
  applyTodoDrafts,
  cleanTimes,
  doubaoProvider,
  extractSlot,
  type Facts,
  followupCandidates,
  formatMessages,
  judgePrompt,
  parseReply,
  shortName,
  splitExpired,
  windowStart,
} from "./TodayLogic.ts";

const fact = (id: string, at: string, sender = "Laughing YU (余磊)") => ({
  id,
  chatId: "oc_1",
  chat: "PC Agent 核心群",
  chatType: "group",
  sender,
  senderType: "user",
  at,
  text: `text ${id}`,
  link: `https://applink.feishu.cn/client/chat/open?openChatId=oc_1&position=${id}`,
});

const facts: Facts = {
  messages: [fact("om_1", "2026-11-29 11:00"), fact("om_2", "2026-11-29 10:00")],
  gaps: [],
};

const make = (drafts: ReadonlyArray<object>, todos: readonly VibeBossTodayTodo[] = []) => {
  let n = 0;
  return applyTodoDrafts({
    drafts,
    facts,
    todos,
    candidates: [],
    projectRules: {},
    now: "2026-11-30T00:00:00.000Z",
    newId: () => `t${++n}`,
  }).todos;
};

it("groups by chat id and marks the sender as self only with known identity", () => {
  const base = { ...fact("a", "2026-01-02 09:00"), chat: "", p2p: true };
  const text = formatMessages(
    [
      { ...base, fromSelf: true },
      { ...base, id: "b", chatId: "different", at_me: true },
      { ...base, id: "c", pinned: true, text: "abcdefgh" },
    ],
    5,
  );
  assert.deepStrictEqual(text.split("\n"), [
    "〔未命名会话〕（置顶）（私聊）",
    "[M1] 01-02 09:00 余磊（本人）：text ",
    "[M3] 01-02 09:00 余磊：abcde",
    "〔未命名会话〕（私聊）",
    "[M2] 01-02 09:00 余磊（@我）：text ",
  ]);
});

it("copies facts from the fetch and drops drafts citing unknown messages", () => {
  const todos = make([
    {
      messageId: "om_1",
      relatedMessageIds: ["om_2", "om_x"],
      title: "参加讨论会",
      tier: "hi",
      due: { date: "2026-11-30", time: null },
      people: ["余磊"],
    },
    { messageId: "om_made_up", title: "编出来的" },
  ]);
  assert.strictEqual(todos.length, 1);
  const todo = todos[0]!;
  assert.deepStrictEqual(
    todo.messages.map((message) => message.id),
    ["om_2", "om_1"],
  );
  assert.strictEqual(todo.messages[1]!.link, facts.messages[0]!.link);
  assert.strictEqual(todo.messages[1]!.sender, "余磊");
  assert.deepStrictEqual(todo.due, { date: "2026-11-30", time: "18:00" });
  assert.strictEqual(todo.project, "杂事");
});

it("never repeats a message already turned into a to-do", () => {
  const existing = make([{ messageId: "om_1", title: "a" }]);
  assert.deepStrictEqual(make([{ messageId: "om_1", title: "a" }], existing), existing);
  assert.strictEqual(
    make([
      { messageId: "om_1", title: "a" },
      { messageId: "om_1", title: "b" },
    ]).length,
    1,
  );
});

it("attaches new evidence to the sole owner of a cited message without an alias", () => {
  const existing = make([{ messageId: "om_1", title: "原待办" }]);
  const next = make(
    [{ messageId: "om_2", relatedMessageIds: ["om_1"], title: "同一件事" }],
    existing,
  );
  assert.lengthOf(next, 1);
  assert.strictEqual(next[0]?.title, "原待办");
  assert.lengthOf(next[0]!.messages, 2);
});

it("reads the JSON block out of a reply", () => {
  assert.deepStrictEqual(parseReply('好的\n```json\n[{"title":"x"}]\n```'), [{ title: "x" }]);
  assert.strictEqual(parseReply("没有"), null);
});

it("keeps the bracketed name and bounds the fetch window", () => {
  assert.strictEqual(shortName("geping wang (王格平)"), "王格平");
  assert.strictEqual(shortName("王敏"), "王敏");
  const now = new Date("2026-11-30T08:30:00Z");
  assert.strictEqual(now.getTime() - windowStart(now, null).getTime(), 48 * 3_600_000);
  assert.strictEqual(
    now.getTime() - windowStart(now, "2026-11-01T00:00:00Z").getTime(),
    72 * 3_600_000,
  );
});

it("finds Doubao Work among providers only when it is added and on", () => {
  const doubao = {
    driver: "acpRegistry",
    config: {
      source: "local",
      commandPath: "~/Library/Application Support/doubao_cli/app/current/doubao",
    },
  };
  assert.deepStrictEqual(doubaoProvider({ doubao }), {
    id: "doubao",
    command: doubao.config.commandPath,
  });
  assert.isUndefined(doubaoProvider({}));
  assert.isUndefined(doubaoProvider({ doubao: { ...doubao, enabled: false } }));
  assert.isUndefined(
    doubaoProvider({
      other: {
        driver: "acpRegistry",
        config: { source: "local", commandPath: "/bin/doubao-helper" },
      },
    }),
  );
});

it("moves only to-dos done before the cutoff out of the live list", () => {
  const base = make([{ messageId: "om_1", title: "x" }])[0]!;
  const todo = (id: string, done: boolean, doneAt?: string) => ({
    ...base,
    id,
    done,
    ...(doneAt === undefined ? {} : { doneAt }),
  });
  const cutoff = Date.parse("2026-11-01T00:00:00Z");
  const { live, expired } = splitExpired(
    [
      todo("old", true, "2026-10-01T00:00:00Z"),
      todo("recent", true, "2026-11-20T00:00:00Z"),
      todo("open", false),
    ],
    cutoff,
  );
  assert.deepStrictEqual(
    live.map((item) => item.id),
    ["recent", "open"],
  );
  assert.deepStrictEqual(
    expired.map((item) => item.id),
    ["old"],
  );
});

it("extractSlot picks the latest scheduled time that has passed today", () => {
  const schedule = { enabled: true, times: ["14:00", "08:30", "18:00"], days: "daily" as const };
  const at = (hours: number, minutes: number) => new Date(2026, 11, 1, hours, minutes);
  assert.isNull(extractSlot(schedule, at(8, 0)));
  assert.strictEqual(extractSlot(schedule, at(8, 30))?.getTime(), at(8, 30).getTime());
  assert.strictEqual(extractSlot(schedule, at(15, 10))?.getTime(), at(14, 0).getTime());
  assert.isNull(extractSlot({ ...schedule, enabled: false }, at(15, 10)));
  const saturday = new Date(2026, 11, 5, 15, 10);
  assert.isNull(extractSlot({ ...schedule, days: "workdays" }, saturday));
  assert.isNotNull(extractSlot(schedule, saturday));
});

it("cleanTimes drops invalid and repeated times and keeps the user's order", () => {
  assert.deepStrictEqual(cleanTimes(["14:00", "08:30", "14:00", "25:00", ""]), ["14:00", "08:30"]);
  assert.isNull(cleanTimes(["", "9:00"]));
});

const now = "2026-12-02T12:00:00.000Z";
const original = make([{ messageId: "om_1", title: "原任务" }])[0]!;
const draft = {
  todo: "T1",
  messageId: "om_1",
  relatedMessageIds: ["om_2", "om_2"],
  title: "补充材料",
};
function merge(
  snapshot = original,
  latest: readonly VibeBossTodayTodo[] = [snapshot],
  drafts = [draft],
) {
  return applyTodoDrafts({
    facts,
    drafts,
    candidates: followupCandidates([snapshot], Date.parse(now)),
    todos: latest,
    projectRules: {},
    now,
    newId: () => "new",
  });
}

it("attaches fresh related evidence when the primary is known and preserves user edits", () => {
  const edited = { ...original, title: "改过的标题", tier: "hi" as const };
  const result = merge(original, [edited]);
  assert.strictEqual(result.updated, 1);
  assert.strictEqual(result.added, 0);
  assert.deepStrictEqual(result.todos[0], {
    ...edited,
    newsAt: now,
    messages: result.todos[0]!.messages,
  });
  assert.deepStrictEqual(
    result.todos[0]!.messages.map((message) => message.id),
    ["om_2", "om_1"],
  );
  assert.strictEqual(merge(original, result.todos).updated, 0);
});

it("reads the alias even when the model copies extra words after it", () => {
  const result = merge(original, [original], [{ ...draft, todo: "T1 或省略" }]);
  assert.strictEqual(result.updated, 1);
  assert.strictEqual(result.added, 0);
});

it("reopens previously completed work but honors completion during judging", () => {
  const done = { ...original, done: true, doneAt: "2026-12-01T10:00:00Z" };
  const reopened = merge(done).todos[0]!;
  assert.isFalse(reopened.done);
  assert.isUndefined(reopened.doneAt);
  assert.strictEqual(reopened.newsAt, now);
  for (const snapshot of [original, { ...done, doneAt: "2026-11-30T10:00:00Z" }]) {
    const kept = merge(snapshot, [done]).todos[0]!;
    assert.isTrue(kept.done);
    assert.strictEqual(kept.doneAt, done.doneAt);
    assert.isUndefined(kept.newsAt);
    assert.lengthOf(kept.messages, 2);
  }
});

it("creates a titled fallback when the alias is unknown, archived or linked to Reminders", () => {
  for (const result of [
    merge(original, []),
    merge(original, [original], [{ ...draft, todo: "T99" }]),
    merge(original, [{ ...original, reminderId: "mac" }]),
  ]) {
    assert.strictEqual(result.updated, 0);
    assert.strictEqual(result.added, 1);
    assert.strictEqual(result.todos[0]!.title, draft.title);
  }
  assert.strictEqual(merge(original, [], [{ ...draft, title: "" }]).added, 0);
});

it("counts two drafts for the same target once", () => {
  const empty = { ...original, messages: [] };
  const result = merge(
    empty,
    [empty],
    ["om_1", "om_2"].map((messageId) => ({ ...draft, messageId, relatedMessageIds: [] })),
  );
  assert.strictEqual(result.updated, 1);
  assert.lengthOf(result.todos[0]!.messages, 2);
});

it("limits aliases to the latest 80 eligible tasks and includes the seven-day boundary", () => {
  const eligible = {
    ...original,
    source: "manual" as const,
    done: true,
    doneAt: "2026-11-25T12:00:00.000Z",
  };
  const candidates = followupCandidates(
    [
      eligible,
      { ...eligible, doneAt: "2026-11-25T11:59:59Z" },
      { ...eligible, doneAt: undefined },
      { ...original, source: "reminders" },
      { ...original, reminderId: "mac" },
    ],
    Date.parse(now),
  );
  assert.deepStrictEqual(candidates, [{ alias: "T1", todo: eligible }]);
  const many = Array.from({ length: 81 }, (_, i) => ({
    ...original,
    id: String(i),
    createdAt: new Date(i * 1000).toISOString(),
  }));
  const capped = followupCandidates(many, Date.parse(now));
  assert.lengthOf(capped, 80);
  assert.strictEqual(capped[0]?.todo.id, "80");
  assert.strictEqual(capped[79]?.alias, "T80");
});

it("acknowledges only the progress actually seen or a completed task", () => {
  const todo = { ...original, newsAt: now };
  assert.strictEqual(acknowledgeNews(todo, { seenNewsAt: original.createdAt }), now);
  assert.isUndefined(acknowledgeNews(todo, { seenNewsAt: now }));
  assert.isUndefined(acknowledgeNews(todo, { done: true }));
});

it("groups open work by the later local day, preserving a future due date", () => {
  const todo = { ...original, newsAt: "2026-12-02T12:00:00", tier: "lo" as const };
  assert.strictEqual(todayTodoDate(todo), "2026-12-02");
  assert.strictEqual(
    todayTodoDate({ ...todo, due: { date: "2026-12-08", time: "12:00" } }),
    "2026-12-08",
  );
  assert.strictEqual(
    todayTodoDate({ ...todo, done: true, doneAt: "2026-12-01T12:00:00" }),
    "2026-12-01",
  );
});

it("takes eight fresh related facts after filtering known and repeated references", () => {
  const followups = Array.from({ length: 10 }, (_, i) => fact("new" + i, now));
  const result = applyTodoDrafts({
    facts: { messages: [...facts.messages, ...followups], gaps: [] },
    drafts: [
      {
        ...draft,
        relatedMessageIds: [
          ...Array<string>(8).fill("om_1"),
          "new0",
          "new0",
          ...followups.map((m) => m.id),
        ],
      },
    ],
    candidates: followupCandidates([original], Date.parse(now)),
    todos: [original],
    projectRules: {},
    now,
    newId: () => "new",
  });
  assert.deepStrictEqual(
    result.todos[0]?.messages.map((m) => m.id),
    ["om_1", ...followups.slice(0, 8).map((m) => m.id)],
  );
});

it("shows the optional todo alias in the output example and requires it for matches", () => {
  const prompt = judgePrompt({
    facts,
    candidates: followupCandidates([original], Date.parse(now)),
    goals: "",
    projects: [],
    projectRules: {},
    corrections: [],
    today: now,
  });
  assert.include(prompt.split("【输出】")[1]!, '"todo":"T1",');
  assert.match(prompt, /必须填[^。]*todo/);
});

it("admits a completion at the snapshot time but not one millisecond later", () => {
  const done = { ...original, done: true, doneAt: now };
  const future = { ...done, id: "future", doneAt: new Date(Date.parse(now) + 1).toISOString() };
  assert.deepStrictEqual(
    followupCandidates([future, done], Date.parse(now)).map((c) => c.todo.id),
    [done.id],
  );
});
