import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../config.ts";
import { ProjectMemoryToolkit } from "../mcp/toolkits/memory/tools.ts";
import * as Memory from "./ProjectMemory.ts";
import { specIntro, specList, taskHint, taskReferences } from "./ProjectMemoryText.ts";
import { tidy, parseTidyAnswer } from "./ProjectMemoryTidy.ts";

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "memory-delivery-" });
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "memory-meta-" });
  const config = Effect.provideService(ServerConfig.ServerConfig, {
    stateDir,
  } as ServerConfig.ServerConfig["Service"]);
  const threadId = ThreadId.make("main");
  const change = (path: string, content?: string) =>
    Memory.changeByAgent({ root, threadId, source: "" }, path, content).pipe(config);
  let seq = 0;
  const prepare = (
    target: Partial<Memory.NoteTarget> = {},
    role: Memory.MemoryRole = "main",
    id: string = role,
  ) => {
    const runId = String(++seq);
    return Memory.promptNote({
      root,
      role,
      threadId: id,
      source: "",
      first: seq === 1,
      target: {
        runId,
        attemptId: runId,
        providerThreadId: "provider",
        nativeThreadId: "native",
        compactionId: null,
        resetRunId: null,
        ...target,
      },
    }).pipe(config);
  };
  const send = (...args: Parameters<typeof prepare>) =>
    prepare(...args).pipe(
      Effect.tap((result) => result.accepted),
      Effect.map((result) => result.note),
    );
  const folder = root + "/" + Memory.MEMORY_FOLDER;
  return {
    root,
    folder,
    stateDir,
    fs,
    config,
    change,
    prepare,
    send,
    meta: Memory.readMeta(root).pipe(config),
  };
});

it.effect("hints on missing, hidden and archived tasks without changing the saved overview", () =>
  Effect.gen(function* () {
    const { change, fs, folder, meta } = yield* fixture;
    const task = "tasks/排版.md";
    const hint = (yield* change(task, "初稿")).hint;
    assert.include(hint, "current.md");
    assert.include(hint, "已结束就不要补");
    assert.include(hint, "project_memory_archive");
    yield* change("current.md", "文".repeat(4001) + " " + task);
    assert.include((yield* change(task, "继续")).hint, "4000");
    const text = "  " + "文".repeat(3995) + " " + task + "  ";
    assert.include((yield* change("current.md", text)).hint, String(text.trim().length));
    assert.strictEqual(yield* fs.readFileString(folder + "/current.md"), text);
    assert.include((yield* change(task, "更新")).hint, "4000");
    yield* change("current.md", task + "\n" + text);
    assert.isUndefined((yield* change(task, "再次更新")).hint);
    yield* change("current.md", text);
    yield* change("archive/排版.md", "旧档");
    const archived = yield* change(task);
    assert.strictEqual(archived.path, "archive/排版-2.md");
    assert.include(archived.hint, "移除");
    assert.strictEqual((yield* meta).overviewTurns?.main, 0);
    yield* change(task, "新任务");
    yield* change("current.md", "[排版](archive/排版-2.md)");
    assert.isUndefined((yield* change(task)).hint);
    assert.isUndefined((yield* meta).overviewTurns?.main);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("recognizes complete task references, never prose, longer names or archived labels", () => {
  const names = ["登录", "登录-短信", "通用排版"];
  const mentioned = (text: string, name = "登录") => !!taskHint(text, names, name, true);
  for (const text of [
    "- 登录-短信：确认",
    "## 登录状态检查",
    "检查登录状态",
    "[登录](archive/登录.md)",
    "**登录-短信**",
    "tasks/登录-短信.md",
  ])
    assert.isFalse(mentioned(text), text);
  for (const text of [
    "## 登录",
    "- 登录（确认）",
    "已做**登录**",
    "检查「登录」",
    "[说明](tasks/登录.md)",
  ])
    assert.isTrue(mentioned(text), text);
  assert.isTrue(mentioned("- 通用 排版（待确认）", "通用排版"));
  assert.isFalse(mentioned("文".repeat(3994) + "\n- 登录-短信"));
});

const smsLink = "- [**登录**](tasks/登录-短信.md)";
const loginTasks = ["登录", "登录-短信"];

it.effect("uses the task link target for write and archive hints", () =>
  Effect.gen(function* () {
    const { change } = yield* fixture;
    yield* change("tasks/登录-短信.md", "进行中");
    yield* change("current.md", smsLink);
    const written = yield* change("tasks/登录.md", "待验收");
    const archived = yield* change("tasks/登录.md");
    assert.deepStrictEqual(
      { missing: written.hint?.includes("tasks/登录.md"), removal: archived.hint },
      { missing: true, removal: undefined },
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("ignores formatted names and paths in a task link label", () => {
  for (const label of ["**登录**", "「登录」", '"登录"', "`登录`", "tasks/登录.md"]) {
    const refs = taskReferences(`- [${label}](tasks/登录-短信.md)`, loginTasks);
    assert.deepStrictEqual([...refs.mentioned], ["登录-短信"], label);
  }
});

it("reads encoded task links and ignores their hover titles", () => {
  const names = ["订单 导出", "登录", "登录-短信", "订单 (新版)", "短", "短.md 修订"];
  for (const [link, name] of [
    ["[**订单 导出**](tasks/订单%20导出.md)", "订单 导出"],
    ["[短信](tasks/%E7%99%BB%E5%BD%95-%E7%9F%AD%E4%BF%A1.md)", "登录-短信"],
    ['[短信](tasks/登录-短信.md "登录")', "登录-短信"],
    ["[详情](tasks/订单%20(新版).md)", "订单 (新版)"],
    ['[详情](<./tasks/订单 (新版).md> "登录")', "订单 (新版)"],
    ['[详情](tasks/订单 (新版).md "登录")', "订单 (新版)"],
    ["[详情](tasks/短.md%20修订.md#进度)", "短.md 修订"],
    ["[**登录**](tasks/短.md)，另见 [登录](archive/登录.md)", "短"],
    ["仍在进行，见 tasks/订单%20导出.md。", "订单 导出"],
    ["见 `tasks/短.md%20修订.md`", "短.md 修订"],
  ] as const) {
    const refs = taskReferences(`- ${link}`, names);
    assert.deepStrictEqual([...refs.explicit], [name], link);
    assert.deepStrictEqual([...refs.mentioned], [name], link);
  }
  assert.strictEqual(taskReferences("- [**登录**](tasks/坏%编码.md)", names).mentioned.size, 0);
});

it("keeps standalone references alongside a task link and accepts matching labels", () => {
  const refs = taskReferences(smsLink + "，另查「登录」", loginTasks);
  assert.sameMembers([...refs.mentioned], loginTasks);
  assert.isUndefined(taskHint("[**登录**](tasks/登录.md)", loginTasks, "登录", false));
});

it("rejects tidying away an active task when only another task link label remains", () => {
  const expired = "密码登录还需验收，见 tasks/登录.md";
  const result = parseTidyAnswer(
    JSON.stringify({ current: smsLink, expired, done: [] }),
    smsLink + "\n" + expired,
    loginTasks,
  );
  assert.strictEqual(result, "整理结果丢了进行中的任务：登录");
});

it.effect(
  "delivers the spec list to main and member on changes of context, without spurious native id refresh",
  () =>
    Effect.gen(function* () {
      const { change, send, meta } = yield* fixture;
      const path = "spec/布局/卡片.md";
      const description = ProjectMemoryToolkit.tools.project_memory_write.description;
      assert.include(description, "介绍：订单列表卡片");
      assert.include(description, "介绍：一些规则");
      assert.include((yield* change(path, "# 卡片\n> 旧版说明。下一句。")).hint, "介绍：");
      yield* change("spec/index.md", "# 目录\n## 子目录\n```\n示例\n```\n- 旧文件正文。");
      yield* change("current.md", "总览内容");
      const first = yield* send({ nativeThreadId: null });
      assert.include(first, "卡片 · 旧版说明。");
      assert.include(first, "目录 · 旧文件正文。");
      assert.strictEqual(first.split(path + "：").length, 2);
      assert.notInclude(yield* send(), "总览内容");
      assert.strictEqual((yield* meta).delivered?.main?.nativeThreadId, "native");
      assert.include(yield* send({ nativeThreadId: "other" }), "总览内容");
      assert.include(yield* send({ nativeThreadId: "other", resetRunId: "reset" }), "总览内容");
      assert.isUndefined((yield* change(path, "# 卡片\n\n> 介绍: 修改卡片前读")).hint);
      for (const role of ["member", "main"] as const) {
        for (const compactionId of ["one", "two"]) {
          const note = yield* send({ compactionId }, role);
          assert.include(note, path + "：修改卡片前读");
          assert.include(note, "spec/index.md");
          assert.include(note, "读完相关规范全文");
          if (role === "member") {
            assert.include(note, "只读");
            assert.notInclude(note, "project_memory_write");
          }
          const short = yield* send({ compactionId }, role);
          assert.notInclude(short, "总览内容");
          assert.include(short, "current.md");
        }
      }
      assert.strictEqual((yield* meta).sessions, 1);
      assert.isUndefined((yield* meta).quiet.member);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("reports only changed specs from scan start, even across a refused delivery", () =>
  Effect.gen(function* () {
    const { change, prepare, send, fs, folder } = yield* fixture;
    const timestamp = Date.parse("2026-01-02T00:00:00Z");
    yield* TestClock.setTime(timestamp);
    const stamp = (path: string, at: number) =>
      fs.utimes(folder + "/" + path, at / 1000, at / 1000);
    yield* change("spec/不变.md", "# 不变");
    yield* stamp("spec/不变.md", timestamp - 10000);
    const first = yield* prepare();
    const path = "spec/新规范.md";
    yield* change(path, "# 文件\n介绍：新增规则");
    yield* stamp(path, timestamp);
    yield* TestClock.setTime(timestamp + 5000);
    yield* first.accepted;
    assert.include((yield* prepare()).note, "新增规则");
    const changed = yield* send();
    assert.include(changed, "新增规则");
    assert.notInclude(changed, "不变.md");
    assert.notInclude(yield* send(), path);
    yield* change(path, "# 文件\n介绍：修改后的规则");
    yield* stamp(path, timestamp + 6000);
    yield* TestClock.setTime(timestamp + 8000);
    assert.include(yield* send(), "修改后的规则");
    assert.notInclude(yield* send(), path);
    yield* change("tasks/排版.md", "结束");
    yield* change("tasks/排版.md");
    assert.include(yield* send({ compactionId: "latest" }), "修改后的规则");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("keeps all spec paths under the shared description limit and validates only the introduction line", () => {
  for (const content of [
    "# 标题\n介绍：  ",
    "# 标题\n## 段落\n介绍：说明",
    "# 标题\n正文\n介绍：说明",
    "# 标题\n> 普通引用",
  ])
    assert.isFalse(specIntro(content).hasIntro);
  assert.isTrue(specIntro("# 标题\n介绍：一些规则").hasIntro);
  const description = specIntro("# 标题\n介绍：" + "文".repeat(200)).description;
  assert.strictEqual(description.length, 120);
  const specs = Array.from({ length: 80 }, (_, i) => ({ path: `spec/${i}.md`, description }));
  const lines = specList(specs);
  assert.deepStrictEqual(
    lines.map((l) => l.split("：")[0]),
    specs.map((s) => s.path),
  );
  assert.isAtMost(
    lines.reduce((sum, line) => sum + (line.split("：")[1]?.length ?? 0), 0),
    4000,
  );
});

it.effect(
  "preserves old meta through concurrent writes and limits member receipts independently",
  () =>
    Effect.gen(function* () {
      const { root, change, config, fs, stateDir, meta, send } = yield* fixture;
      yield* change("current.md", "进度");
      const dir = stateDir + "/vibeboss/memory";
      const file = (yield* fs.readDirectory(dir)).find((name) => name.endsWith(".meta.json"));
      const lastTidyAt = "2026-01-01T00:00:00Z";
      yield* fs.writeFileString(
        dir + "/" + file,
        JSON.stringify({ root, quiet: { older: 4 }, lastTidyAt, sessions: 7 }),
      );
      yield* Effect.all(
        [change("tasks/正文.md", "进行中"), Memory.markWritten(root, "other").pipe(config)],
        { concurrency: 2 },
      );
      const old = yield* meta;
      assert.strictEqual(old.lastTidyAt, lastTidyAt);
      assert.strictEqual(old.sessions, 7);
      assert.deepStrictEqual(old.quiet, { older: 4, main: 0, other: 0 });
      yield* send();
      const receipt = (yield* meta).delivered!.main!;
      yield* Memory.updateMeta(root, (m) => ({
        ...m,
        members: Object.fromEntries(Array.from({ length: 200 }, (_, i) => ["member" + i, receipt])),
      })).pipe(config);
      yield* send({}, "member", "member0");
      yield* send({}, "member", "new");
      const after = yield* meta;
      assert.strictEqual(after.overviewTurns?.main, 1);
      assert.deepStrictEqual(after.delivered?.main, receipt);
      assert.isDefined(after.members?.member0);
      assert.isUndefined(after.members?.member1);
      assert.strictEqual(Object.keys(after.members!).length, 200);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "restores reminder counts on drop, ignores late drops and restarts after an overview write",
  () =>
    Effect.gen(function* () {
      const { prepare, send, change, meta } = yield* fixture;
      yield* change("tasks/正文.md", "进行中");
      const old = yield* prepare();
      yield* old.accepted;
      yield* send();
      yield* old.dropped;
      assert.strictEqual((yield* meta).overviewTurns?.main, 2);
      yield* change("current.md", "- 正文");
      assert.isUndefined((yield* meta).overviewTurns?.main);
      yield* change("tasks/正文.md", "更新");
      for (let i = 0; i < 7; i++) yield* send();
      const eighth = yield* prepare();
      assert.include(eighth.note, "8 轮没动 current.md");
      assert.notInclude(eighth.note, "没更新项目记忆");
      yield* eighth.accepted;
      yield* eighth.dropped;
      assert.include(yield* send(), "8 轮没动 current.md");
      assert.isUndefined((yield* meta).overviewTurns?.main);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("rejects stale tidy plans and preserves active tasks sharing an expired line", () =>
  Effect.gen(function* () {
    const { change, root, config, fs, folder } = yield* fixture;
    const current = "- tasks/甲.md 和 tasks/乙.md";
    const answer = { current: "# 现状", expired: current, done: ["甲"] };
    assert.strictEqual(
      typeof parseTidyAnswer(JSON.stringify(answer), current, ["甲", "乙"]),
      "string",
    );
    for (const path of ["current.md", "tasks/甲.md"]) {
      yield* change("current.md", "- tasks/甲.md");
      yield* change("tasks/甲.md", "完成");
      const result = yield* tidy(
        root,
        () =>
          fs
            .writeFileString(folder + "/" + path, "更新后的内容")
            .pipe(Effect.orDie, Effect.as(JSON.stringify({ ...answer, expired: "- tasks/甲.md" }))),
        "整理",
      ).pipe(config);
      assert.strictEqual(result, null);
      assert.strictEqual(yield* fs.readFileString(folder + "/" + path), "更新后的内容");
      assert.isTrue(yield* fs.exists(folder + "/tasks/甲.md"));
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("lists what an older memory lacks to the main agent until it is filled in", () =>
  Effect.gen(function* () {
    const { change, fs, folder, send } = yield* fixture;
    yield* change("current.md", "# 现状\n- 配色：待确认，见 tasks/配色.md");
    for (const name of ["配色", "一", "二", "三", "四", "五", "六"])
      yield* change(`tasks/${name}.md`, "进行中");
    yield* change("spec/旧规范.md", "# 旧规范\n正文");
    const old = yield* send();
    assert.include(old, "记忆待补齐");
    assert.include(old, "等 6 份");
    assert.notInclude(old, "tasks/配色.md、");
    assert.include(old, "这些规范没有介绍：spec/旧规范.md");
    assert.notInclude(yield* send(), "记忆待补齐");
    assert.notInclude(yield* send({}, "member"), "记忆待补齐");
    // Listing gaps never edits the user's files.
    assert.strictEqual(yield* fs.readFileString(folder + "/spec/旧规范.md"), "# 旧规范\n正文");

    for (const name of ["一", "二", "三", "四", "五"]) yield* change(`tasks/${name}.md`);
    yield* change("current.md", "# 现状\n- 配色：见 tasks/配色.md\n- 六：见 tasks/六.md");
    yield* change("spec/旧规范.md", "# 旧规范\n介绍：按钮的规则。改按钮前要读。\n正文");
    assert.notInclude(yield* send({ compactionId: "next" }), "记忆待补齐");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
