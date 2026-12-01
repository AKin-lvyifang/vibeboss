// @effect-diagnostics globalDate:off - checks the local-time window helper with fixed dates.
import { assert, it } from "@effect/vitest";

import {
  cleanTimes,
  doubaoProviderAdded,
  draftsToTodos,
  extractSlot,
  type Facts,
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

const make = (drafts: ReadonlyArray<object>, known: ReadonlyArray<string> = []) => {
  let n = 0;
  return draftsToTodos({
    drafts,
    facts,
    known: new Set(known),
    projectRules: {},
    now: "2026-11-30T00:00:00.000Z",
    newId: () => `t${++n}`,
  });
};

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
  assert.strictEqual(make([{ messageId: "om_1", title: "a" }], ["om_1"]).length, 0);
  assert.strictEqual(
    make([
      { messageId: "om_1", title: "a" },
      { messageId: "om_1", title: "b" },
    ]).length,
    1,
  );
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
  assert.isTrue(doubaoProviderAdded({ doubao }));
  assert.isFalse(doubaoProviderAdded({}));
  assert.isFalse(doubaoProviderAdded({ doubao: { ...doubao, enabled: false } }));
  assert.isFalse(
    doubaoProviderAdded({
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
