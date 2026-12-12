// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date-in-effect -- isolated snapshots and fixed test windows.
import * as NodeFSP from "node:fs/promises";
import * as Fiber from "effect/Fiber";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { onTestFinished, vi } from "vite-plus/test";
import * as Config from "../../config.ts";
import * as Settings from "../../serverSettings.ts";
import * as Agent from "./LarkAgent.ts";
import * as Mac from "./MacCalendar.ts";
import * as Today from "./Today.ts";
import * as Insight from "./TodayInsight.ts";
import * as Groups from "./TodayGroups.ts";
import { type FactMessage, type Facts } from "./TodayLogic.ts";

const layers = Layer.mergeAll(
  NodeServices.layer,
  Settings.layerTest({}),
  Config.layerTest(".", { prefix: "today-groups-" }).pipe(Layer.provide(NodeServices.layer)),
);
const success = (text: string) => ({
  code: 0,
  stdout: JSON.stringify({ result: text }),
  stderr: "",
  timedOut: false,
});
const failure = (code: string, reason: string) => ({
  code: 1,
  stdout: JSON.stringify({ is_error: true, error: { code }, errors: [reason] }),
  stderr: "",
  timedOut: false,
});
const reject = failure("invalid_arguments", "--model 参数非法：不支持此模型。");
const offline = failure("offline", "暂时离线");
const tooLong = failure("message_too_long", "过长");
const selection = { id: "model-a", name: "Model A" };
const other = { id: "model-b", name: "Model B" };
const chat = (id: string, mode = "group") => ({ id, name: id, mode });
const msg = (id: string, chatId: string | null, extra: Partial<FactMessage> = {}): FactMessage => ({
  id,
  chatId,
  chat: chatId ?? "",
  chatType: "group",
  sender: "甲",
  senderType: "user",
  at: "2026-01-02 09:00",
  text: id,
  link: "",
  pinned: true,
  ...extra,
});
const facts: Facts = {
  start: "2026-01-01T00:00:00+08:00",
  end: "2026-01-03T00:00:00+08:00",
  chats: [chat("skip"), chat("work", "topic"), chat("quiet"), chat("dm", "p2p")],
  messages: [
    msg("om_0", "skip"),
    msg("om_1", "skip", { at_me: true }),
    msg("om_2", "work"),
    msg("om_3", "dm", { chatType: "p2p" }),
    msg("om_4", "skip", { p2p: true }),
    msg("om_5", null),
  ],
  gaps: [],
};
const judged = success(
  JSON.stringify([
    { id: "G1", kind: "skipOther", reason: "无关" },
    { id: "G2", kind: "read", reason: "有关" },
  ]),
);
const refsIn = (prompt: string) => [...prompt.matchAll(/^\[(M\d+)\].*?：(om_\d+)/gm)];
const idsIn = (prompt: string) => refsIn(prompt).map((m) => m[2]!);
const isGroupPrompt = (prompt: string) => prompt.includes("【群名和最近消息】");
const fetchTo = (dir: string, prompt: string, rows = facts) => {
  const [, start, end] = prompt.match(/fetch.py '([^']+)' '([^']+)'/)!;
  return NodeFSP.writeFile(
    NodePath.join(dir, "facts.json"),
    JSON.stringify({ ...rows, start, end }),
  );
};

it.effect(
  "freezes groups and goals across a failed batch, including when a later report changes the shared decision",
  () =>
    Effect.gen(function* () {
      vi.setSystemTime(new Date("2026-02-02T10:00:00"));
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const paths = yield* Today.files;
      yield* Today.writeText(paths.goals, "目标 A");
      yield* Today.modifyStore((s) => ({ ...s, model: selection }));
      using _events = vi.spyOn(Mac, "events").mockResolvedValue({ status: "ok", value: [] });
      using _connected = vi.spyOn(Mac, "connected").mockResolvedValue(false);
      const batches: string[][] = [];
      const prompts: string[] = [];
      let judgments = 0,
        fetching = 0;
      using _cli = vi.spyOn(Agent, "run").mockImplementation(async (args, opt) => {
        assert.equal(args[args.indexOf("--model") + 1], selection.id);
        const prompt = opt.input!;
        if (prompt.includes("python3 fetch.py")) {
          fetching++;
          await fetchTo(opt.cwd!, prompt);
          return success("");
        }
        if (isGroupPrompt(prompt)) {
          judgments++;
          return judgments === 1
            ? judged
            : success(
                JSON.stringify([
                  { id: "G1", kind: "read", reason: "新的重点" },
                  { id: "G2", kind: "skipWork", reason: "其他工作" },
                ]),
              );
        }
        if (prompt.includes("给用户写今天的工作洞察")) {
          assert.include(idsIn(prompt), "om_0");
          assert.notInclude(idsIn(prompt), "om_2");
          return success('{"lead":"完成"}');
        }
        prompts.push(prompt);
        batches.push(idsIn(prompt));
        if (batches.length === 1) return tooLong;
        if (batches.length === 3) return offline;
        return success("[]");
      });
      yield* Today.extract();
      const pending = (yield* Today.readStore()).extraction!;
      assert.equal(pending.next, 3);
      assert.deepEqual(pending.excludedChatIds, ["skip"]);
      yield* Today.writeText(paths.goals, "目标 B");
      yield* Insight.writeReport("2026-02-02");
      assert.equal((yield* Insight.insights("2026-02-02")).report?.read.messages, 5);
      assert.equal(
        (yield* Today.getGroupReading()).groups.find((r) => r.chatId === "skip")?.kind,
        "read",
      );
      yield* Today.writeText(NodePath.join(paths.dir, "messages.json"), "{");
      yield* Today.extract();
      assert.equal(judgments, 2);
      assert.equal(fetching, 2);
      assert.deepEqual([...batches[1]!, ...batches[3]!], ["om_1", "om_2", "om_3", "om_4", "om_5"]);
      assert.deepEqual(batches[2], batches[3]);
      assert.include(prompts.at(-1)!, "目标 A");
      assert.equal((yield* Today.readStore()).lastRun?.messages, 5);
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "keeps an unavailable model from undoing a later choice and falls back only on explicit rejection",
  () =>
    Effect.gen(function* () {
      const paths = yield* Today.files;
      using _mac = vi.spyOn(Mac, "reminders").mockResolvedValue({ status: "unavailable" });
      using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
      yield* Today.setModel(selection);
      const entered = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const seen: (string | null)[] = [];
      using _cli = vi.spyOn(Agent, "run").mockImplementation(async (args, opt) => {
        const id = args.includes("--model") ? args[args.indexOf("--model") + 1]! : null;
        seen.push(id);
        if (id === selection.id) {
          entered.resolve();
          await finish.promise;
          return reject;
        }
        if (id === "9") return reject;
        if (opt.input?.includes("python3 fetch.py")) await fetchTo(opt.cwd!, opt.input);
        return success("[]");
      });
      const run = yield* Today.extract().pipe(Effect.forkChild);
      yield* Effect.promise(() => entered.promise);
      yield* Today.setModel(other);
      finish.resolve();
      yield* Fiber.join(run);
      let state = yield* Today.getState();
      assert.deepEqual(state.model, other);
      assert.isNull(state.modelFallback);
      assert.deepEqual(seen, [selection.id, "9", null, "9", null]);
      yield* Today.setModel(selection);
      yield* Today.extract();
      state = yield* Today.getState();
      assert.isNull(state.model);
      assert.equal(state.modelFallback?.previousName, selection.name);
      assert.equal(state.lastRun?.messages, 6);
      assert.isFalse(state.hasCustomGoals);
      assert.isNull(state.groupSummary);
      assert.isTrue(Agent.parseRun(reject, "timeout").modelRejected);
      assert.isFalse(
        Agent.parseRun(failure("invalid_arguments", "--effort 不支持"), "timeout").modelRejected,
      );
      assert.isFalse(
        Agent.parseRun(success('{"error":{"code":"invalid_arguments"}}'), "timeout").modelRejected,
      );
      assert.deepEqual(Agent.availableModels(offline), { models: [] });
      assert.deepEqual(
        Agent.availableModels({
          ...success(""),
          stdout: JSON.stringify({
            result: {
              models: [
                { id: "9", name: "Auto" },
                { id: "slug-1", name: "One" },
              ],
            },
          }),
        }),
        { models: [{ id: "slug-1", name: "One" }] },
      );
      assert.isNotNull(yield* Today.readText(paths.store));
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "reuses successful decisions, retries only eligible groups, and keeps quiet and historical windows distinct",
  () =>
    Effect.gen(function* () {
      const paths = yield* Today.files;
      yield* Today.writeText(paths.goals, "重点");
      const model = Today.runModel(yield* Today.readStore());
      let replies = 0;
      const asked: string[][] = [];
      using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, opt) => {
        const batch = JSON.parse(opt.input!.split("【群名和最近消息】\n")[1]!) as {
          name: string;
        }[];
        asked.push(batch.map((r) => r.name));
        replies++;
        if (replies === 1) return judged;
        return success(
          JSON.stringify(
            batch.map((_, i) => ({ id: "G" + (i + 1), kind: "read", reason: "有关" })),
          ),
        );
      });
      const run = (data: Facts, goals: string, publish = true) =>
        Today.prepareGroups(data, goals, paths.work, model, publish);
      assert.deepEqual(yield* run(facts, "重点"), ["skip"]);
      assert.deepEqual(yield* run(facts, " 重点\r\n\n"), ["skip"]);
      assert.equal(replies, 1);
      const quiet = { ...facts, messages: [msg("om_6", "quiet")] };
      yield* run(quiet, "重点");
      assert.deepEqual(asked[1], ["quiet"]);
      const reading = yield* Today.getGroupReading();
      assert.equal(reading.groups.find((r) => r.chatId === "skip")?.messageCount, 0);
      assert.equal(reading.quietGroups, 0);
      yield* Today.modifyStore((s) => ({
        ...s,
        groupDecisions: {
          ...s.groupDecisions,
          skip: { ...s.groupDecisions!.skip!, judgedAt: "2000-01-01T00:00:00Z" },
        },
      }));
      yield* run(facts, "重点");
      assert.deepEqual(asked[2], ["skip"]);
      yield* run(facts, "重点 B");
      assert.deepEqual(asked[3], ["skip", "work"]);
      const before = yield* Today.getGroupReading();
      yield* run({ ...facts, end: "2025-12-30T00:00:00+08:00" }, "历史目标", false);
      assert.deepEqual(yield* Today.getGroupReading(), before);
      yield* run(facts, "重点 B");
      assert.equal(replies, 5);
      const incomplete = {
        ...facts,
        messages: [msg("partial", "work")],
        gaps: [
          { scope: "chat", chatId: "work", error: "未读全" },
          { scope: "chat", chatId: "quiet", error: "231203" },
        ],
      };
      yield* run(incomplete, "重点 B");
      assert.deepEqual(
        (yield* Today.getGroupReading()).groups.map((row) => [row.chatId, row.messageCount]),
        [
          ["skip", 0],
          ["work", null],
          ["quiet", null],
        ],
      );
      const gap = { ...facts, gaps: [{ scope: "at_me", error: "不可用" }] };
      assert.deepEqual(yield* run(gap, "重点 B"), []);
      assert.equal(replies, 5);
      assert.deepEqual(
        (yield* Today.getGroupReading()).groups.map((r) => r.kind),
        ["pending", "pending", "pending"],
      );
    }).pipe(Effect.provide(layers)),
);

it.effect("continues after failed or incomplete judgments and discards an expired exclusion", () =>
  Effect.gen(function* () {
    const paths = yield* Today.files;
    yield* Today.writeText(paths.goals, "重点");
    const prompts: string[] = [];
    let attempts = 0;
    using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, opt) => {
      const p = opt.input!;
      if (p.includes("python3 fetch.py")) {
        await fetchTo(opt.cwd!, p);
        return success("");
      }
      if (isGroupPrompt(p)) {
        attempts++;
        return attempts === 1
          ? judged
          : attempts === 2
            ? offline
            : success(
                '[{"id":"G1","kind":"skipWork","reason":"工作"},{"id":"G1","kind":"read","reason":"冲突"}]',
              );
      }
      prompts.push(p);
      return success(
        JSON.stringify([{ messageId: refsIn(p).find((m) => m[2] === "om_0")?.[1], title: "跟进" }]),
      );
    });
    yield* Today.extract();
    yield* Today.writeText(paths.goals, "新重点");
    yield* Today.extract();
    yield* Today.extract();
    const store = yield* Today.readStore();
    assert.equal(attempts, 3);
    assert.notInclude(idsIn(prompts[0]!), "om_0");
    assert.deepEqual(
      idsIn(prompts[1]!).toSorted(),
      facts.messages.map((m) => m.id),
    );
    assert.deepEqual(idsIn(prompts[2]!), idsIn(prompts[1]!));
    assert.equal(store.lastRun?.error, null);
    assert.equal(store.lastRun?.messages, 6);
    assert.equal(store.todos[0]?.messages[0]?.id, "om_0");
    const state = yield* Today.getGroupReading();
    assert.equal(state.alwaysReadMessages, 3);
    assert.equal(state.quietGroups, 1);
    assert.deepEqual(
      state.groups.map((g) => g.kind),
      ["pending", "pending"],
    );
    assert.equal(store.groupDecisions?.skip?.kind, "skipOther");
    assert.isNull(Groups.customGoalsId("## 目标\n\n## 原则\n", "模板"));
    assert.isNull(Groups.customGoalsId("\n", "模板"));
    assert.isNull(Groups.customGoalsId(" 模板\r\n\n", "模板"));
  }).pipe(Effect.provide(layers)),
);

it.effect(
  "resumes the third message of an actual pre-filter checkpoint with its original proof",
  () =>
    Effect.gen(function* () {
      const paths = yield* Today.files;
      const start = "2026-12-03T16:43:09+08:00",
        end = "2026-12-05T16:43:09+08:00";
      // The old implementation finished two messages, then received an offline error.
      const snapshotId = "c0ff9eedfbe8568d1d1a34abcdb526f72b568950ff7125ba8dcf1340ebf6b4c4";
      const proof = "45b28cfa74084c34abbf332526740125f70bd5431817fbceb008420c60284f50";
      const rows = ["first", "second", "third"].map((id) => ({
        ...msg(id, "group"),
        chat: "组",
        at: "2026-01-02 08:00",
      }));
      const raw = {
        start,
        end,
        chats: [{ id: "group", name: "组", mode: "group" }],
        messages: rows,
        gaps: [{ scope: "chat", chat: "缺口", chatId: "gap", error: "未读取" }],
      };
      yield* Today.writeText(NodePath.join(paths.work, "facts.json"), JSON.stringify(raw));
      yield* Today.writeText(paths.goals, "新目标");
      yield* Today.writeText(
        paths.store,
        JSON.stringify({
          ...(yield* Today.readStore()),
          extraction: {
            start,
            end,
            snapshotId,
            next: 2,
            step: 1,
            added: 0,
            updated: 0,
            gaps: ["缺口：未读取"],
            proof,
          },
        }),
      );
      const sent: string[] = [];
      using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, opt) => {
        sent.push(opt.input!);
        return success("[]");
      });
      yield* Today.extract();
      assert.equal(sent.length, 1);
      assert.deepEqual(
        [...sent[0]!.matchAll(/^\[M\d+\].*?：(first|second|third)$/gm)].map((m) => m[1]),
        ["third"],
      );
      assert.equal((yield* Today.readStore()).lastRun?.messages, 3);
    }).pipe(Effect.provide(layers)),
);

it.effect("uses the saved filtered report input for picking and writing after goals change", () =>
  Effect.gen(function* () {
    const paths = yield* Today.files;
    yield* Today.writeText(paths.goals, "原目标");
    yield* Today.modifyStore((s) => ({ ...s, model: selection }));
    using _events = vi.spyOn(Mac, "events").mockResolvedValue({ status: "ok", value: [] });
    using _connected = vi.spyOn(Mac, "connected").mockResolvedValue(false);
    const rows = {
      ...facts,
      messages: facts.messages.map((m) => ({ ...m, text: m.id + "文".repeat(400) })),
    };
    const pickIds: string[][] = [];
    let fetches = 0,
      groupCalls = 0,
      failPick = true;
    using _cli = vi.spyOn(Agent, "run").mockImplementation(async (args, opt) => {
      assert.equal(args[args.indexOf("--model") + 1], selection.id);
      const prompt = opt.input!;
      if (prompt.includes("python3 fetch.py")) {
        fetches++;
        await fetchTo(opt.cwd!, prompt, rows);
        return success("");
      }
      if (isGroupPrompt(prompt)) {
        groupCalls++;
        return judged;
      }
      assert.include(prompt, "原目标");
      assert.notInclude(prompt, "新目标");
      const ids = idsIn(prompt);
      assert.notInclude(ids, "om_0");
      if (prompt.startsWith("从这批")) {
        pickIds.push(ids);
        if (failPick && pickIds.length === 2) {
          failPick = false;
          return offline;
        }
        return success(
          JSON.stringify(refsIn(prompt).map((m) => ({ messageId: m[1], note: "需留意" }))),
        );
      }
      return success('{"lead":"完成"}');
    });
    const date = "2026-01-03";
    yield* Effect.flip(Insight.writeReport(date, 2200));
    yield* Today.writeText(paths.goals, "新目标");
    yield* Today.writeText(NodePath.join(paths.dir, "messages.json"), "{");
    yield* Insight.writeReport(date, 2200);
    assert.deepEqual(pickIds[1], pickIds[2]);
    assert.deepEqual([...pickIds[0]!, ...pickIds.slice(2).flat()].toSorted(), [
      "om_1",
      "om_2",
      "om_3",
      "om_4",
      "om_5",
    ]);
    assert.equal(fetches, 1);
    assert.equal(groupCalls, 1);
    assert.equal((yield* Insight.insights(date)).report?.read.messages, 5);
    assert.isNull((yield* Today.getGroupReading()).window);
  }).pipe(Effect.provide(layers)),
);

it.effect(
  "splits oversized group prompts, keeps valid replies, and never retries one failing group in a loop",
  () =>
    Effect.gen(function* () {
      const paths = yield* Today.files;
      const model = Today.runModel(yield* Today.readStore());
      let calls = 0;
      using _cli = vi.spyOn(Agent, "run").mockImplementation(async () => {
        calls++;
        if (calls === 1) return tooLong;
        if (calls === 2) return success('[{"id":"G1","kind":"skipWork","reason":"其他工作"}]');
        return success("not JSON");
      });
      const result = yield* Groups.judgeGroups(
        facts,
        "目标",
        "g",
        {},
        paths.work,
        model,
        "2026-01-03",
      );
      assert.equal(calls, 3);
      assert.deepEqual(result.excluded, ["skip"]);
      assert.deepEqual(
        result.reading.groups.map((row) => row.kind),
        ["skipWork", "pending"],
      );
      const oversized = yield* Groups.judgeGroups(
        facts,
        "文".repeat(240_000),
        "g",
        {},
        paths.work,
        model,
        "2026-01-03",
      );
      assert.equal(calls, 3);
      assert.deepEqual(oversized.excluded, []);
      const broken = yield* Groups.judgeGroups(
        { ...facts, gaps: [{ scope: "chat", chatId: "quiet", error: "读取失败" }] },
        "目标",
        "g",
        result.updates,
        paths.work,
        model,
        "2026-01-04",
      );
      assert.equal(broken.reading.quietGroups, 0);
      assert.equal(broken.reading.groups.find((row) => row.chatId === "quiet")?.kind, "pending");
    }).pipe(Effect.provide(layers)),
);

it.effect.each([
  "lost snapshot",
  "refetched with gap",
  "damaged scope",
  "lost snapshot and damaged scope",
  "missing snapshot identity",
  "originally read every group",
] as const)("replays the original window without narrowing its inputs after %s", (damage) =>
  Effect.gen(function* () {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-01-03T12:00:00");
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const paths = yield* Today.files;
    yield* Today.writeText(paths.goals, "原目标");
    let recovering = false,
      groupCalls = 0,
      batches = 0;
    const windows: string[] = [];
    const replayed: string[] = [];
    const originalFullRead = damage === "originally read every group";
    const groups = originalFullRead ? ["a", "b"] : ["a", "b", "c"];
    const raw: Facts = {
      ...facts,
      chats: groups.map((id) => chat(id)),
      messages: groups.map((id, i) => msg("om_" + i, id)),
    };
    using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, opt) => {
      const prompt = opt.input!;
      if (prompt.includes("python3 fetch.py")) {
        windows.push(prompt);
        const gaps =
          damage === "refetched with gap" && recovering ? [{ scope: "p2p", error: "未查全" }] : [];
        await fetchTo(opt.cwd!, prompt, { ...raw, gaps });
        return success("");
      }
      if (isGroupPrompt(prompt)) {
        groupCalls++;
        return success(
          JSON.stringify(
            groups.map((_, i) => ({
              id: "G" + (i + 1),
              kind: i === 2 || (recovering && i === 1) ? "skipOther" : "read",
              reason: "样本判断",
            })),
          ),
        );
      }
      const ids = idsIn(prompt);
      if (!recovering) {
        batches++;
        if (batches === 1) return tooLong;
        if (batches === 3) return offline;
      } else {
        replayed.push(...ids);
        if (damage === "lost snapshot" || damage === "refetched with gap")
          assert.include(prompt, "原目标");
      }
      return success(
        JSON.stringify(refsIn(prompt).map((m) => ({ messageId: m[1], title: "待办" + m[2] }))),
      );
    });
    yield* Today.extract();
    const before = yield* Today.readStore();
    assert.equal(before.extraction?.next, 1);
    assert.deepEqual(before.extraction?.excludedChatIds, originalFullRead ? [] : ["c"]);
    if (damage !== "damaged scope")
      yield* Effect.promise(() =>
        NodeFSP.rename(
          NodePath.join(paths.work, "facts.json"),
          NodePath.join(paths.work, "displaced.json"),
        ),
      );
    if (damage.includes("damaged scope") || damage === "missing snapshot identity") {
      const store = {
        ...before,
        extraction: {
          ...before.extraction!,
          proof: "damaged",
          ...(damage === "missing snapshot identity" ? { snapshotId: null } : {}),
        },
      };
      yield* Today.writeText(paths.store, JSON.stringify(store));
    }
    vi.setSystemTime("2026-01-09T12:00:00");
    yield* Today.writeText(paths.goals, "新目标");
    yield* Today.modifyStore((s) => ({ ...s, groupDecisions: {} }));
    recovering = true;
    yield* Today.extract();
    const after = yield* Today.readStore();
    const expected =
      damage === "lost snapshot" || originalFullRead ? ["om_0", "om_1"] : ["om_0", "om_1", "om_2"];
    assert.deepEqual(replayed, expected);
    assert.deepEqual(after.todos.map((t) => t.messages[0]?.id).toSorted(), expected);
    assert.equal(after.lastRun?.messages, expected.length);
    assert.isNull(after.lastRun?.error);
    assert.equal(groupCalls, 1);
    assert.deepEqual(windows, damage === "damaged scope" ? [windows[0]] : [windows[0], windows[0]]);
  }).pipe(Effect.provide(layers)),
);
