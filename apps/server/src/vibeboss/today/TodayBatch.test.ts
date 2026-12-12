// oxlint-disable effecttsgo/node-builtin-import -- the fake CLI writes its facts file in the isolated test directory.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import { onTestFinished, vi } from "vite-plus/test";
import * as Config from "../../config.ts";
import * as Settings from "../../serverSettings.ts";
import * as Agent from "./LarkAgent.ts";
import * as Mac from "./MacCalendar.ts";
import * as Today from "./Today.ts";
import * as Doubao from "./TodayDoubao.ts";
import * as Insight from "./TodayInsight.ts";
import { formatMessages } from "./TodayLogic.ts";

const layers = Layer.mergeAll(
  NodeServices.layer,
  Config.layerTest(".", { prefix: "today-batch-" }).pipe(Layer.provide(NodeServices.layer)),
  Settings.layerTest({
    providerInstances: {
      [ProviderInstanceId.make("doubao")]: {
        driver: "acpRegistry",
        enabled: true,
        config: { source: "local", commandPath: "doubao" },
      },
    },
  }),
);
const output = (text: string) => ({
  code: 0,
  timedOut: false,
  stderr: "",
  stdout: JSON.stringify({ result: text }),
});
const tooLong = {
  code: 1,
  timedOut: false,
  stderr: "",
  stdout:
    '{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["消息过长：290678/262144 个字符，请缩短后再发送。"],"error":{"code":"message_too_long"}}',
};
const offline = {
  ...tooLong,
  stdout: '{"is_error":true,"errors":["暂时离线"],"error":{"code":"offline"}}',
};
const noAuto = {
  code: 2,
  timedOut: false,
  stderr: "",
  stdout: '{"is_error":true,"errors":["未找到模型"],"error":{"code":"invalid_arguments"}}',
};
it.layer(layers)("TodayDoubao model", (it) => {
  it.effect("asks with the Auto model and falls back to the account default without it", () =>
    Effect.gen(function* () {
      using cli = vi.spyOn(Agent, "run").mockResolvedValue(output("ok"));
      const { work } = yield* Today.files;
      yield* Effect.promise(() => NodeFSP.mkdir(work, { recursive: true }));
      assert.strictEqual((yield* Doubao.ask(work, "judge", "hi")).text, "ok");
      assert.include(cli.mock.calls[0]![0].join(" "), "--model 9");
      cli.mockClear();
      cli.mockResolvedValueOnce(noAuto).mockResolvedValueOnce(output("default"));
      assert.strictEqual((yield* Doubao.ask(work, "judge", "hi")).text, "default");
      assert.strictEqual(cli.mock.calls.length, 2);
      assert.notInclude(cli.mock.calls[1]![0].join(" "), "--model");
    }),
  );
});
const messages = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `om_${i}`,
    chatId: "oc_a",
    chat: "组",
    chatType: "group",
    sender: "Sender (发送者)",
    senderType: "user",
    at: "2026-01-02 09:00",
    text: `第${i}条${"文".repeat(600)}`,
    link: "",
  }));
const idsIn = (prompt: string) =>
  [...prompt.matchAll(/^\[M\d+\].*?：第(\d+)条/gm)].map((m) => `om_${m[1]}`);
async function fetchSnapshot(dir: string, prompt: string, count: number) {
  const [, start, end] = prompt.match(/fetch.py '([^']+)' '([^']+)'/) ?? [];
  await NodeFSP.writeFile(
    NodePath.join(dir, "facts.json"),
    JSON.stringify({
      start,
      end,
      messages: messages(count),
      gaps: [{ scope: "chat", error: "未读取" }],
    }),
  );
  return output("done");
}

it.effect("surfaces the CLI envelope in Today state and never sends an oversized prompt", () =>
  Effect.gen(function* () {
    using _mac = vi.spyOn(Mac, "reminders").mockResolvedValue({ status: "unavailable" });
    using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
    using cli = vi.spyOn(Agent, "run").mockResolvedValue(tooLong);
    cli.mockImplementationOnce((_args, options) => fetchSnapshot(options.cwd!, options.input!, 1));
    yield* Today.extract();
    assert.strictEqual(
      (yield* Today.getState()).lastRun?.error,
      "Doubao Work：消息过长：290678/262144 个字符，请缩短后再发送。",
    );
    assert.strictEqual(
      Agent.parseRun({ ...output(""), stdout: '{"result":{"content":"[]"}}' }, "timeout").text,
      "[]",
    );
    assert.strictEqual(Agent.parseRun({ ...tooLong, timedOut: true }, "timeout").error, "timeout");
    const { work } = yield* Today.files;
    const fetchError = yield* Effect.flip(
      Today.fetchFacts(NodePath.join(work, "other"), "start", "end"),
    );
    assert.strictEqual(
      fetchError.detail,
      "Doubao Work：消息过长：290678/262144 个字符，请缩短后再发送。",
    );
    cli.mockClear();
    const atLimit = "🙂".repeat(120000);
    cli.mockResolvedValue(output("ok"));
    for (const stage of ["fetch", "judge", "pick", "write"] as const) {
      assert.isNull((yield* Doubao.ask(work, stage, atLimit)).error);
      assert.isTrue((yield* Doubao.ask(work, stage, atLimit + "x")).tooLong);
    }
    assert.strictEqual(cli.mock.calls.length, 4);
    assert.isTrue(cli.mock.calls.every(([, options]) => options.input!.length <= 240000));
    const rows = messages(8);
    cli.mockClear();
    cli.mockResolvedValueOnce(tooLong);
    const half = yield* Doubao.askBatch({
      dir: work,
      stage: "judge",
      step: 1,
      messages: rows,
      next: 0,
      prompt: (ms) => formatMessages(ms, 600),
    });
    assert.deepStrictEqual(half.batch, rows.slice(0, 4));
    assert.strictEqual(cli.mock.calls.length, 2);
    cli.mockClear();
    const fitted = yield* Doubao.askBatch({
      dir: work,
      stage: "judge",
      step: 2,
      messages: rows,
      next: 0,
      prompt: (ms) => "x".repeat(238000) + formatMessages(ms, 600),
    });
    assert.isBelow(fitted.batch.length, rows.length);
    assert.isAtMost(cli.mock.calls[0]![1].input!.length, 240000);
    const failure = yield* Effect.flip(
      Doubao.askBatch({
        dir: work,
        stage: "pick",
        step: 1,
        messages: rows,
        next: 0,
        prompt: () => "x".repeat(240001),
      }),
    );
    assert.include(failure.detail, "去掉飞书消息后");
    assert.strictEqual(cli.mock.calls.length, 1);
  }).pipe(Effect.provide(layers)),
);

it.effect("matches a to-do completed between batches and keeps it completed on resume", () =>
  Effect.gen(function* () {
    using _installed = vi.spyOn(Agent, "installed").mockReturnValue(true);
    using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
    using _mac = vi.spyOn(Mac, "reminders").mockResolvedValue({ status: "unavailable" });
    const entered = Promise.withResolvers<void>(),
      finish = Promise.withResolvers<void>();
    const batches: string[][] = [];
    let fetches = 0;
    using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, options) => {
      const prompt = options.input!;
      if (prompt.includes("python3 fetch.py")) {
        fetches++;
        return fetchSnapshot(options.cwd!, prompt, 300);
      }
      const ids = idsIn(prompt);
      batches.push(ids);
      if (batches.length === 2) {
        entered.resolve();
        await finish.promise;
        return offline;
      }
      return output(
        JSON.stringify([
          { messageId: "M1", title: "初始标题", todo: prompt.match(/\[(T\d+)\] 手动修改/)?.[1] },
        ]),
      );
    });
    yield* Today.modifyStore((s) => ({
      ...s,
      extractSchedule: { enabled: true, days: "daily", times: ["00:00"] },
    }));
    assert.isTrue(yield* Today.extractDue());
    const run = yield* Today.extract().pipe(Effect.forkChild);
    yield* Effect.promise(() => entered.promise);
    const partial = yield* Today.getState();
    assert.strictEqual(partial.running?.step, 2);
    yield* Today.update({ id: partial.todos[0]!.id, patch: { title: "手动修改", done: true } });
    finish.resolve();
    yield* Fiber.join(run);
    const failed = yield* Today.readStore();
    assert.isNull(failed.lastSuccessAt);
    assert.deepInclude(failed.lastRun, {
      added: 1,
      updated: 0,
      messages: batches[0]!.length,
      error: "Doubao Work：暂时离线",
    });
    assert.deepStrictEqual(failed.lastRun?.gaps, ["chat：未读取"]);
    assert.isFalse(yield* Today.extractDue());
    yield* Today.extract();
    const done = yield* Today.readStore();
    assert.strictEqual(fetches, 1);
    assert.deepStrictEqual(batches[1], batches[2]);
    assert.deepStrictEqual(
      [...batches[0]!, ...batches[2]!],
      messages(300).map((m) => m.id),
    );
    assert.deepInclude(done.todos[0], { title: "手动修改", done: true });
    assert.lengthOf(done.todos, 1);
    assert.lengthOf(done.todos[0]!.messages, 2);
    assert.deepInclude(done.lastRun, { added: 1, updated: 1, messages: 300, error: null });
    assert.isUndefined(done.extraction);
    assert.strictEqual(Date.parse(done.lastSuccessAt!), Date.parse(failed.extraction!.end));
  }).pipe(Effect.provide(layers)),
);

it.effect(
  "isolates pending reports by day and retries only unfinished selection or the final write",
  () =>
    Effect.gen(function* () {
      using _events = vi.spyOn(Mac, "events").mockResolvedValue({ status: "ok", value: [] });
      using _connected = vi.spyOn(Mac, "connected").mockResolvedValue(false);
      let fetches = 0,
        picks = 0,
        writes = 0,
        failPick = false,
        failWrite = false;
      let halveFinal = false;
      const picked: string[][] = [];
      const lengths: number[] = [];
      using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, options) => {
        const prompt = options.input!;
        lengths.push(prompt.length);
        if (prompt.includes("python3 fetch.py")) {
          fetches++;
          return fetchSnapshot(options.cwd!, prompt, 16);
        }
        const ids = idsIn(prompt);
        if (prompt.startsWith("从这批")) {
          picks++;
          picked.push(ids);
          if (failPick && picks === 2) {
            failPick = false;
            return offline;
          }
          return output(
            JSON.stringify([
              ...ids
                .filter((id) => id !== "om_0")
                .map((id) => ({ messageId: `M${ids.indexOf(id) + 1}`, note: "需留意" })),
              { messageId: "fake", note: "未知" },
            ]),
          );
        }
        writes++;
        if (failWrite) {
          failWrite = false;
          return offline;
        }
        if (halveFinal) {
          halveFinal = false;
          return tooLong;
        }
        return output(
          JSON.stringify({
            lead: `报告 ${writes}`,
            replies: [{ text: "回复", messageIds: ["om_0", `M${ids.length}`, "fake"] }],
          }),
        );
      });
      const a = "2026-01-02",
        b = "2026-01-03";
      yield* Insight.writeReport(a);
      assert.strictEqual(picks, 0);
      assert.strictEqual(writes, 1);
      failPick = true;
      yield* Effect.flip(Insight.writeReport(a, 2800));
      const old = yield* Insight.insights(a);
      assert.strictEqual(old.report?.lead, "报告 1");
      yield* Insight.writeReport(b);
      assert.strictEqual((yield* Insight.insights(b)).report?.date, b);
      failWrite = true;
      yield* Effect.flip(Insight.writeReport(a, 2800));
      assert.deepStrictEqual(picked[1], picked[2]);
      assert.deepStrictEqual(
        [...picked[0]!, ...picked.slice(2).flat()],
        messages(16).map((m) => m.id),
      );
      const completedPicks = picks;
      assert.strictEqual((yield* Insight.insights(a)).report?.lead, "报告 1");
      const previousCalls = lengths.length;
      halveFinal = true;
      const fs = yield* FileSystem.FileSystem;
      const reportFile = NodePath.join((yield* Today.files).insights, a + ".json");
      const pausePublication = FileSystem.make({
        ...fs,
        rename: (from, to) =>
          to === reportFile
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "rename",
                }),
              )
            : fs.rename(from, to),
      });
      yield* Effect.flip(
        Insight.writeReport(a, 2800).pipe(
          Effect.provideService(FileSystem.FileSystem, pausePublication),
        ),
      );
      assert.strictEqual((yield* Insight.insights(a)).report?.lead, "报告 1");
      yield* Insight.writeReport(a, 2800);
      assert.strictEqual(lengths.length, previousCalls + 2);
      assert.isAtMost(lengths.at(-1)!, 2800);
      assert.strictEqual(picks, completedPicks);
      assert.strictEqual(fetches, 3);
      const report = (yield* Insight.insights(a)).report!;
      assert.strictEqual(report.date, a);
      assert.strictEqual(report.read.messages, 16);
      assert.deepStrictEqual(report.gaps, ["chat：未读取"]);
      assert.deepStrictEqual(
        report.replies[0]?.messages.map((m) => m.id),
        ["om_15"],
      );
      yield* Insight.writeReport(a);
      assert.strictEqual(fetches, 4);
    }).pipe(Effect.provide(layers)),
);

it.effect(
  "never replaces a malformed or unreadable store, including on first-use initialization",
  () =>
    Effect.gen(function* () {
      const file = (yield* Today.files).store;
      const intact = JSON.stringify({ ...(yield* Today.readStore()), projects: ["保留原文件"] });
      const original = '{"todos": [';
      yield* Today.writeText(file, original);
      const malformed = yield* Effect.flip(
        Today.modifyStore((s) => ({ ...s, projects: ["写入"] })),
      );
      assert.include(malformed.detail, file);
      assert.strictEqual(yield* Today.readText(file), original);
      const fs = yield* FileSystem.FileSystem;
      const unreadable = FileSystem.make({
        ...fs,
        readFile: () =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "readFile",
            }),
          ),
      });
      yield* Today.writeText(file, intact);
      const modify = Today.modifyStore((store) => ({ ...store, projects: [] }));
      const denied = yield* Effect.flip(
        modify.pipe(Effect.provideService(FileSystem.FileSystem, unreadable)),
      );
      assert.include(denied.detail, file);
      yield* Today.touch().pipe(
        Effect.provideService(FileSystem.FileSystem, unreadable),
        Effect.ignore,
      );
      assert.strictEqual(yield* Today.readText(file), intact);
    }).pipe(Effect.provide(layers)),
);

it.effect("saves edits and extraction results while an unreadable archive stays untouched", () =>
  Effect.gen(function* () {
    using _mac = vi.spyOn(Mac, "reminders").mockResolvedValue({ status: "unavailable" });
    using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
    using cli = vi.spyOn(Agent, "run").mockResolvedValue(offline);
    const fetchTwo = (_args: readonly string[], options: { cwd?: string; input?: string }) =>
      fetchSnapshot(options.cwd!, options.input!, 2);
    cli
      .mockImplementationOnce(fetchTwo)
      .mockResolvedValueOnce(output('[{"messageId":"M1","title":"当前待办"}]'));
    yield* Today.extract();
    const paths = yield* Today.files;
    const store = yield* Today.readStore();
    const current = store.todos[0]!;
    const expired = { ...current, id: "expired", done: true, doneAt: "2000-01-01" };
    yield* Today.writeText(paths.store, JSON.stringify({ ...store, todos: [current, expired] }));
    yield* Today.writeText(paths.archive, "[");

    const edited = yield* Today.update({ id: current.id, patch: { title: "手动改名" } });
    assert.strictEqual(edited.todos.find((todo) => todo.id === current.id)?.title, "手动改名");
    cli.mockImplementationOnce(fetchTwo);
    yield* Today.extract();
    assert.strictEqual((yield* Today.getState()).lastRun?.error, "Doubao Work：暂时离线");

    cli.mockResolvedValueOnce(output('[{"messageId":"M2","title":"新待办"}]'));
    yield* Today.extract();
    const done = yield* Today.getState();
    assert.deepInclude(done.lastRun, { messages: 2, added: 1, error: null });
    assert.includeMembers(
      done.todos.map((todo) => todo.title),
      ["手动改名", "新待办"],
    );
    assert.deepInclude(done.todos, expired);
    assert.strictEqual(yield* Today.readText(paths.archive), "[");
  }).pipe(Effect.provide(layers)),
);

it.effect("completes many to-dos in one save, skipping a reminder the Mac refuses", () =>
  Effect.gen(function* () {
    using _mac = vi.spyOn(Mac, "reminders").mockResolvedValue({ status: "unavailable" });
    using _auth = vi.spyOn(Agent, "signedIn").mockResolvedValue(true);
    using _complete = vi.spyOn(Mac, "completeReminder").mockResolvedValue({ status: "denied" });
    using cli = vi.spyOn(Agent, "run").mockResolvedValue(offline);
    cli
      .mockImplementationOnce((_args, options) => fetchSnapshot(options.cwd!, options.input!, 2))
      .mockResolvedValueOnce(output('[{"messageId":"M1","title":"当前待办"}]'));
    yield* Today.extract();
    const paths = yield* Today.files;
    const store = yield* Today.readStore();
    const first = store.todos[0]!;
    const todos = [first, { ...first, id: "b" }, { ...first, id: "r", reminderId: "R1" }];
    yield* Today.writeText(paths.store, JSON.stringify({ ...store, todos }));

    const saved = yield* Today.setDone([first.id, "b", "r", "gone"], true);
    const after = yield* Today.readStore();
    assert.strictEqual(saved.storeVersion, after.storeVersion);
    assert.strictEqual(after.storeVersion, store.storeVersion + 1);
    assert.deepStrictEqual(
      after.todos.map((todo) => [todo.id, todo.done]),
      [
        [first.id, true],
        ["b", true],
        ["r", false],
      ],
    );

    yield* Today.setDone([first.id, "b"], false);
    assert.isFalse((yield* Today.readStore()).todos.some((todo) => todo.done));
  }).pipe(Effect.provide(layers)),
);

it.effect.each([
  "bad position type",
  "missing snapshot",
  "past the end",
  "changed in-range position",
  "different snapshot",
] as const)("repairs extraction after %s without losing a saved user edit", (damage) =>
  Effect.gen(function* () {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-01-03T12:00:00");
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const windows: string[] = [];
    const paths = yield* Today.files;
    const snapshot = NodePath.join(paths.work, "facts.json");
    let fetches = 0,
      repairing = false;
    const batches: string[][] = [];
    using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, options) => {
      const prompt = options.input!;
      if (prompt.includes("python3 fetch.py")) {
        fetches++;
        windows.push(prompt);
        return fetchSnapshot(options.cwd!, prompt, 300);
      }
      const ids = idsIn(prompt);
      batches.push(ids);
      if (!repairing && batches.length === 2) return offline;
      return output(
        JSON.stringify(ids.includes("om_0") ? [{ messageId: "M1", title: "原任务" }] : []),
      );
    });
    yield* Today.extract();
    yield* Today.modifyStore((s) => ({
      ...s,
      todos: s.todos.map((t) => ({ ...t, title: "手动保留" })),
    }));
    const saved = yield* Today.readStore();
    assert.isAbove(saved.extraction!.next, 1);
    if (damage === "missing snapshot") {
      yield* Effect.promise(() => NodeFSP.unlink(snapshot));
    } else if (damage === "different snapshot") {
      const raw = JSON.parse((yield* Today.readText(snapshot))!);
      raw.messages[0].id = "om_9999";
      yield* Today.writeText(snapshot, JSON.stringify(raw));
    } else {
      const raw = JSON.parse((yield* Today.readText(paths.store))!);
      raw.extraction.next =
        damage === "bad position type" ? "bad" : damage === "past the end" ? 999 : 1;
      yield* Today.writeText(paths.store, JSON.stringify(raw));
    }
    assert.strictEqual((yield* Today.readStore()).todos[0]?.title, "手动保留");
    vi.setSystemTime("2026-01-07T12:00:00");
    repairing = true;
    batches.length = 0;
    yield* Today.extract();
    const done = yield* Today.readStore();
    assert.isNull(done.lastRun?.error);
    assert.strictEqual(done.lastRun.messages, 300);
    assert.deepStrictEqual(
      batches.flat(),
      messages(300).map((m) => m.id),
    );
    assert.strictEqual(
      fetches,
      damage === "missing snapshot" || damage === "different snapshot" ? 2 : 1,
    );
    assert.isTrue(windows.every((prompt) => prompt === windows[0]));
    assert.strictEqual(Date.parse(done.lastSuccessAt!), Date.parse(saved.extraction!.end));
    assert.deepStrictEqual(
      done.todos.map((t) => t.title),
      ["手动保留"],
    );
  }).pipe(Effect.provide(layers)),
);

it.effect.each([
  "malformed selection",
  "out-of-range selection",
  "skipped selection",
  "missing selection",
  "other day's input",
  "other day's staged report",
] as const)("recovers insight from %s and keeps the published report until success", (damage) =>
  Effect.gen(function* () {
    using _events = vi.spyOn(Mac, "events").mockResolvedValue({ status: "ok", value: [] });
    using _connected = vi.spyOn(Mac, "connected").mockResolvedValue(false);
    const a = "2026-01-02",
      b = "2026-01-03",
      paths = yield* Today.files;
    const input = (date: string) => NodePath.join(paths.insightWork, date, "input.json");
    const cursor = (date: string) => NodePath.join(paths.insightWork, date, "progress.json");
    let fetches = 0,
      stop = true,
      blockFinal = false;
    const seen: string[][] = [];
    using _cli = vi.spyOn(Agent, "run").mockImplementation(async (_args, options) => {
      const prompt = options.input!;
      if (prompt.includes("python3 fetch.py")) {
        fetches++;
        return fetchSnapshot(options.cwd!, prompt, 16);
      }
      const ids = idsIn(prompt);
      if (prompt.startsWith("从这批")) {
        seen.push(ids);
        return stop ? offline : output(JSON.stringify([{ messageId: "M1", note: "回答" }]));
      }
      return blockFinal ? offline : output(JSON.stringify({ lead: "已发布" }));
    });
    yield* Insight.writeReport(a);
    yield* Effect.flip(Insight.writeReport(a, 2800));
    if (damage === "malformed selection") yield* Today.writeText(cursor(a), "{");
    if (damage === "missing selection") yield* Effect.promise(() => NodeFSP.unlink(cursor(a)));
    if (damage === "out-of-range selection" || damage === "skipped selection") {
      const raw = JSON.parse((yield* Today.readText(cursor(a)))!);
      raw.next = damage === "out-of-range selection" ? 999 : 16;
      raw.step = 1;
      raw.picks = [];
      yield* Today.writeText(cursor(a), JSON.stringify(raw));
    }
    if (damage === "other day's input") {
      yield* Effect.flip(Insight.writeReport(b, 2800));
      yield* Effect.promise(() => NodeFSP.copyFile(input(b), input(a)));
      yield* Effect.promise(() => NodeFSP.copyFile(cursor(b), cursor(a)));
    }
    if (damage === "other day's staged report") {
      stop = false;
      yield* Insight.writeReport(b, 2800);
      stop = true;
      yield* Effect.promise(() =>
        NodeFSP.copyFile(NodePath.join(paths.insights, b + ".json"), cursor(a)),
      );
    }
    const before = fetches;
    seen.length = 0;
    stop = false;
    blockFinal = true;
    yield* Effect.flip(Insight.writeReport(a, 2800));
    assert.deepStrictEqual(
      seen.flat(),
      messages(16).map((m) => m.id),
    );
    assert.strictEqual((yield* Insight.insights(a)).report?.date, a);
    assert.strictEqual(fetches, before + (damage === "other day's input" ? 1 : 0));
    blockFinal = false;
    yield* Insight.writeReport(a, 2800);
    const report = (yield* Insight.insights(a)).report!;
    assert.strictEqual(report.date, a);
    assert.strictEqual(report.read.messages, 16);
  }).pipe(Effect.provide(layers)),
);
