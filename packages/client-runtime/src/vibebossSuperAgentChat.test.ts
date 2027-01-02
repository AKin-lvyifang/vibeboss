import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import type {
  TaskCardRecord,
  TaskCardRecordCard,
  TaskCardRole,
  TaskCardSummary,
} from "@t3tools/contracts/vibebossTaskCards";
import { describe, expect, it } from "vite-plus/test";

import {
  cardRecordParts,
  chatDayStarts,
  forwardTargets,
  isHandoverRefusal,
  memoryCitationId,
  recordActionInput,
  taskCardPlaces,
  taskThreadCards,
  taskThreadEnd,
  taskThreadMessage,
  superAgentChatRows,
} from "./vibebossSuperAgentChat.ts";
import { type TaskCardEntry, taskCardKey } from "./vibebossTaskCards.ts";

const home = EnvironmentId.make("home");
const thread = ThreadId.make("thread");
const at = "2027-01-01T08:00:00.000Z";

const entry = (id: string, over: Partial<TaskCardSummary> = {}): TaskCardEntry => ({
  key: taskCardKey(home, id),
  environmentId: home,
  online: true,
  card: {
    id,
    number: 1,
    revision: 1,
    projectId: null,
    projectTitle: "VibeBoss",
    title: id,
    kind: "bug",
    size: "medium",
    status: "running",
    statusLine: null,
    working: [],
    stepMarks: [],
    reworkCount: 0,
    ask: null,
    waiting: null,
    planVersion: 1,
    provisional: false,
    asksAt: [],
    stepsDone: 0,
    stepsTotal: 0,
    pullRequest: null,
    pullRequestCount: 0,
    leadThreadId: null,
    followed: false,
    origin: "superAgent",
    idea: null,
    unread: false,
    settledAt: null,
    startedAt: null,
    finishedAt: null,
    createdAt: at,
    updatedAt: at,
    ...over,
  },
});
const said = (id: string): TaskCardRecordCard => ({
  environmentId: home,
  id,
  number: 1,
  title: id,
  kind: "bug",
  size: "medium",
});
const record = (recordId: string, ids: ReadonlyArray<string>, planVersion?: number) =>
  ({
    recordId,
    threadId: thread,
    revision: 1,
    body: {
      kind: "cards",
      cards: ids.map(said),
      ...(planVersion === undefined ? {} : { planVersion }),
    },
  }) satisfies TaskCardRecord;
const sent = (recordId: string, ids: ReadonlyArray<string>, planVersion?: number) => {
  const row = record(recordId, ids, planVersion);
  return { ...row, body: { ...row.body, sent: "click" } } satisfies TaskCardRecord;
};
const lookup = (entries: ReadonlyArray<TaskCardEntry>) => (card: TaskCardRecordCard) =>
  entries.find((one) => one.key === taskCardKey(card.environmentId, card.id)) ?? null;

describe("taskThreadMessage", () => {
  it("finds the card a thread starts from, whatever its id contains", () => {
    expect(taskThreadMessage("card:abc:1", "#3 …")).toEqual({ kind: "card", cardId: "abc" });
    expect(taskThreadMessage("card:a:b:12", "")).toEqual({ kind: "card", cardId: "a:b" });
  });

  it("shows what the user said without the wrapping written for the lead", () => {
    expect(taskThreadMessage("rework:k", "#3 返工：还是偏左", "user")).toEqual({
      kind: "said",
      text: "还是偏左",
    });
    expect(taskThreadMessage("answer:k", "#12 合并", "user")).toEqual({
      kind: "said",
      text: "合并",
    });
    expect(taskThreadMessage("comment:k", "#12 标题大一点", "user")).toEqual({
      kind: "said",
      text: "标题大一点",
    });
    expect(
      taskThreadMessage("pr:k", "#12 请解决冲突，me/app #31。完成后重新验收。", "user"),
    ).toEqual({
      kind: "said",
      text: "解决冲突",
    });
    expect(taskThreadMessage("forward:k", "#1 顺便改这个")).toEqual({
      kind: "said",
      text: "#1 顺便改这个",
    });
    expect(taskThreadMessage("withdraw:k", "刚才那句作废：标题大一点")).toEqual({
      kind: "withdrawn",
      text: "标题大一点",
    });
  });

  it("keeps an answer an agent gave apart from the user's own", () => {
    expect(taskThreadMessage("answer:k", "#12 合并", "agent")).toEqual({
      kind: "answeredForUser",
      text: "合并",
    });
    // Agents deliver these, but the words are the user's.
    expect(taskThreadMessage("choice:k", "标题大一点", "agent")).toMatchObject({ kind: "said" });
  });

  it("leaves every other message alone", () => {
    expect(taskThreadMessage("6f2c", "#3 返工：x")).toBeNull();
    expect(taskThreadMessage("card:abc", "x")).toBeNull();
    expect(taskThreadMessage("cardinal:abc:1", "x")).toBeNull();
  });
});

describe("memoryCitationId", () => {
  it("reads only memory links", () => {
    expect(memoryCitationId("memory:m-12")).toBe("m-12");
    expect(memoryCitationId("memory:%E8%AE%B0")).toBe("记");
    expect(memoryCitationId("memory:")).toBeNull();
    expect(memoryCitationId("memory:%E0%A4")).toBeNull();
    expect(memoryCitationId("https://a.b/memory:1")).toBeNull();
    expect(memoryCitationId(undefined)).toBeNull();
  });
});

describe("cardRecordParts", () => {
  it("draws the live card only where it was last mentioned", () => {
    const first = record("r1", ["a"]);
    const last = record("r2", ["a"]);
    const places = taskCardPlaces([first, last]);
    const find = lookup([entry("a")]);
    expect(cardRecordParts(first, places, find)).toMatchObject([{ kind: "folded" }]);
    expect(cardRecordParts(last, places, find)).toMatchObject([{ kind: "card" }]);
  });

  it("says a plan was replaced once the card has a newer version", () => {
    const first = record("r1", ["a"], 1);
    const places = taskCardPlaces([first, record("r2", ["a"], 2)]);
    const find = lookup([entry("a", { status: "draft", planVersion: 2 })]);
    expect(cardRecordParts(first, places, find)).toMatchObject([
      { kind: "replaced", planVersion: 2 },
    ]);
  });

  it("folds drafts into one line once a later row says they were sent out", () => {
    const one = record("r1", ["a"], 1);
    const two = record("r2", ["b", "c"], 1);
    const rows = [one, two, sent("r3", ["a"]), sent("r4", ["b", "c"]), record("r5", ["a"])];
    const places = taskCardPlaces(rows);
    const find = lookup([entry("a"), entry("b"), entry("c")]);
    const parts = rows.map((row) => cardRecordParts(row, places, find));
    expect(parts[0]).toMatchObject([{ kind: "sent", cards: [{ id: "a" }] }]);
    expect(parts[1]).toMatchObject([{ kind: "sent", cards: [{ id: "b" }, { id: "c" }] }]);
    expect(parts[2]).toMatchObject([{ kind: "folded" }]);
    expect(parts[3]).toMatchObject([{ kind: "card" }, { kind: "card" }]);
  });

  it("keeps the drafts of a row that were not sent out, with their button", () => {
    const drafts = record("r1", ["a", "b", "c"]);
    const places = taskCardPlaces([drafts, sent("r2", ["a", "c"])]);
    const find = lookup([entry("a"), entry("b", { status: "draft" }), entry("c")]);
    expect(cardRecordParts(drafts, places, find)).toMatchObject([
      { kind: "sent", cards: [{ id: "a" }, { id: "c" }] },
      { kind: "card", card: { id: "b" }, draft: null },
    ]);
  });

  it("tells a draft that was sent out from one that was replaced before that", () => {
    const first = record("r1", ["a"], 1);
    const second = record("r2", ["a"], 2);
    const places = taskCardPlaces([first, second, sent("r3", ["a"], 2)]);
    // The plan changed once more while the task was under way.
    const find = lookup([entry("a", { planVersion: 3 })]);
    expect(cardRecordParts(first, places, find)).toMatchObject([{ kind: "replaced" }]);
    expect(cardRecordParts(second, places, find)).toMatchObject([{ kind: "sent" }]);
  });

  it("sends several drafts with the button of the last one", () => {
    const drafts = record("r1", ["a", "b", "c"]);
    const find = lookup([
      entry("a", { status: "draft" }),
      entry("b"),
      entry("c", { status: "draft" }),
    ]);
    const parts = cardRecordParts(drafts, taskCardPlaces([drafts]), find);
    expect(parts.map((part) => part.kind === "card" && part.draft)).toEqual([
      "waits",
      null,
      "sendsAll",
    ]);
  });

  it("keeps the place of a card it knows nothing about yet", () => {
    const only = record("r1", ["gone"]);
    expect(cardRecordParts(only, taskCardPlaces([only]), lookup([]))).toMatchObject([
      { kind: "card", entry: null },
    ]);
  });
});

it("offers up to four other tasks that are under way for a forwarded sentence", () => {
  const entries = [
    entry("now"),
    entry("a"),
    entry("done", { status: "done" }),
    entry("b", { status: "check" }),
    entry("c", { status: "waiting" }),
    entry("d", { status: "confirm" }),
    entry("e"),
    entry("f"),
  ];
  expect(forwardTargets(entries, said("now")).map(({ card }) => card.id)).toEqual([
    "a",
    "b",
    "d",
    "e",
  ]);
});

it("turns a click on a row into the request for that row", () => {
  const row = record("r1", ["a"]);
  expect(recordActionInput(row, { kind: "choose", card: said("a") }, "req")).toEqual({
    threadId: thread,
    recordId: "r1",
    clientRequestId: "req",
    action: { kind: "choose", card: { environmentId: home, id: "a" } },
  });
  expect(recordActionInput(row, { kind: "choose", card: null }, "req").action).toEqual({
    kind: "choose",
    card: null,
  });
  expect(recordActionInput(row, { kind: "withdraw" }, "req").action).toEqual({ kind: "withdraw" });
});

describe("the thread of a task", () => {
  const ref = { environmentId: home, threadId: thread };
  const member = { environmentId: home, threadId: ThreadId.make("member") };
  const ids = (list: ReadonlyArray<TaskCardEntry>) => list.map(({ card }) => card.id);

  it("belongs to the card that asks before the one under way", () => {
    const entries = [
      entry("done", { leadThreadId: thread, status: "done" }),
      entry("running", { leadThreadId: thread }),
      entry("asks", { leadThreadId: thread, status: "confirm" }),
      entry("other", { status: "confirm" }),
    ];
    expect(ids(taskThreadCards(entries, ref, null))).toEqual(["asks", "running", "done"]);
    const elsewhere = { ...ref, environmentId: EnvironmentId.make("work") };
    expect(taskThreadCards(entries, elsewhere, null)).toEqual([]);
  });

  it("finds a member's card by the number it was sent with, else by the lead", () => {
    const entries = [
      entry("first", { number: 3, leadThreadId: thread, status: "confirm" }),
      entry("second", { number: 4, leadThreadId: thread }),
    ];
    expect(ids(taskThreadCards(entries, member, { ...ref, taskCard: 4 }))).toEqual(["second"]);
    expect(ids(taskThreadCards(entries, member, { ...ref, taskCard: null }))[0]).toBe("first");
    expect(taskThreadCards(entries, member, null)).toEqual([]);
  });

  it("ends with one thing only", () => {
    const end = (
      card: Partial<TaskCardSummary>,
      role: Partial<TaskCardRole> | null = null,
      over: { working?: boolean; awaitsApproval?: boolean } = {},
    ) =>
      taskThreadEnd({
        card: entry("a", card).card,
        role: role && { name: "QA", state: "running", ...role },
        member: role !== null,
        working: false,
        awaitsApproval: false,
        ...over,
      });
    expect(end({ status: "check" })).toEqual({ kind: "asks" });
    // The approval already has its own buttons in this thread.
    expect(end({ status: "approve" }, null, { awaitsApproval: true })).toBeNull();
    expect(end({ status: "running" })).toEqual({ kind: "running" });
    expect(end({ status: "running" }, null, { working: true })).toBeNull();
    expect(end({ status: "waiting" })).toBeNull();
    expect(end({ status: "done" })).toEqual({ kind: "finished" });

    const counted = { planDone: 1, planTotal: 4 };
    expect(end({}, counted)).toEqual({ kind: "memberRunning", done: 1, total: 4 });
    expect(end({}, counted, { awaitsApproval: true })).toEqual({ kind: "memberWaits" });
    expect(end({}, { state: "done" })).toEqual({ kind: "memberDone" });
    expect(end({}, { state: "failed" })).toBeNull();
    expect(end({}, { state: "stopped" })).toEqual({ kind: "memberReplaced" });
    expect(end({ status: "waiting" }, { state: "stopped" })).toEqual({ kind: "memberStopped" });
  });
});

describe("the conversation of the Super Agent", () => {
  it("names the day only once there is one before today", () => {
    const today = [
      { id: "c", day: 2 },
      { id: "d", day: 2 },
    ];
    const before = [
      { id: "a", day: 1 },
      { id: "b", day: 1 },
    ];
    expect(chatDayStarts(today, 2)).toEqual([]);
    expect(chatDayStarts([...before, ...today], 2)).toEqual([before[0], today[0]]);
    // A conversation nobody touched today still says from when it is.
    expect(chatDayStarts(before, 2)).toEqual([before[0]]);
  });

  it("leaves out what the server told it and the prompt Codex logs as a tool", () => {
    const rows = [
      { item: { type: "user_message", createdBy: "user" } },
      { item: { type: "user_message", createdBy: "system" } },
      { item: { type: "dynamic_tool", toolName: "userMessage" } },
      { item: { type: "dynamic_tool", toolName: "read_task_cards" } },
      { item: { type: "assistant_message" } },
    ];
    expect(superAgentChatRows(rows)).toEqual([rows[0], rows[3], rows[4]]);
  });

  it("holds a message only when the Super Agent was moving", () => {
    const refused = (code: string) =>
      new OrchestrationV2DispatchCommandError({
        commandId: CommandId.make("send"),
        commandType: "message.dispatch",
        message: "",
        code,
      });
    expect(isHandoverRefusal(refused("super_agent_handover"))).toBe(true);
    expect(isHandoverRefusal(refused("background_work_running"))).toBe(false);
    expect(isHandoverRefusal(new TypeError("offline"))).toBe(false);
  });
});
