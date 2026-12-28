import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../config.ts";
import * as Memory from "./ProjectMemory.ts";
import { read } from "./ProjectMemoryRead.ts";
import { specIntro, specList, taskList, taskProgress, withHeader } from "./ProjectMemoryText.ts";
import { parseTidyAnswer, tidy } from "./ProjectMemoryTidy.ts";
import type { AgentWrite } from "./ProjectMemoryWrite.ts";

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "memory-delivery-" });
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "memory-meta-" });
  const config = Effect.provideService(ServerConfig.ServerConfig, {
    stateDir,
  } as ServerConfig.ServerConfig["Service"]);
  const threadId = ThreadId.make("main");
  const change = (path: string, content?: string) =>
    content === undefined
      ? Memory.archiveTask(root, path, { author: "user", source: "", threadId }).pipe(config)
      : Memory.writeFile(root, { path, content }, { author: "user", source: "", threadId }).pipe(
          config,
        );
  const write = (input: AgentWrite) =>
    Memory.writeFile(root, input, { author: "agent", threadId, source: "" }).pipe(config);
  let seq = 0;
  const prepare = (
    target: Partial<Memory.NoteTarget> = {},
    role: Memory.MemoryRole = "main",
    id: string = role,
    maxBytes = Infinity,
  ) => {
    const runId = String(++seq);
    return Memory.promptNote({
      root,
      role,
      threadId: id,
      source: "",
      first: seq === 1,
      maxBytes,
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
    write,
    prepare,
    send,
    meta: Memory.readMeta(root).pipe(config),
  };
});

it.effect(
  "delivers the spec list to main and member on changes of context, without spurious native id refresh",
  () =>
    Effect.gen(function* () {
      const { change, send, meta } = yield* fixture;
      const path = "spec/布局/卡片.md";
      yield* change(path, "# 卡片\n> 旧版说明。下一句。");
      yield* change("spec/index.md", "# 目录\n## 子目录\n```\n示例\n```\n- 旧文件正文。");
      yield* change("current.md", "现状内容");
      const first = yield* send({ nativeThreadId: null });
      assert.include(first, "卡片 · 旧版说明。");
      assert.include(first, "目录 · 旧文件正文。");
      assert.strictEqual(first.split(path + "：").length, 2);
      assert.notInclude(yield* send(), "现状内容");
      assert.strictEqual((yield* meta).delivered?.main?.nativeThreadId, "native");
      assert.include(yield* send({ nativeThreadId: "other" }), "现状内容");
      assert.include(yield* send({ nativeThreadId: "other", resetRunId: "reset" }), "现状内容");
      yield* change(path, "# 卡片\n\n> 介绍: 修改卡片前读");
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
          assert.notInclude(short, "现状内容");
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

it("reads hand-written progress and replaces only a line that names a state", () => {
  const progress = (line: string) => taskProgress(`# 甲\n${line}\n正文`);
  const long = progress("进度：暂停｜" + "长".repeat(81));
  assert.strictEqual(long.state, "暂停");
  assert.strictEqual(long.summary, "长".repeat(79) + "…");
  assert.deepStrictEqual(progress("进度: 等你定 | 选一版"), { state: "等你定", summary: "选一版" });
  assert.deepStrictEqual(progress("进度：等实测"), { state: "等实测", summary: "" });
  assert.isNull(progress("进度：暂停中｜等回复").state);

  const next = "进度：进行中｜整理反馈";
  const old = "进度：已收齐三份反馈，附件编号 12345。";
  const first = withHeader(`# 甲\n\n${old}\n正文`, "甲", "task", next);
  assert.strictEqual(first, `# 甲\n${next}\n\n${old}\n正文`);
  assert.strictEqual(
    withHeader(first, "甲", "task", "进度：暂停｜等回复"),
    first.replace(next, "进度：暂停｜等回复"),
  );
  assert.strictEqual(withHeader(`${old}\n正文`, "甲", "task", next), `# 甲\n${next}\n${old}\n正文`);
});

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
  assert.isTrue(lines.every((line) => line.endsWith("…")));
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
      assert.deepStrictEqual(after.delivered?.main, receipt);
      assert.isDefined(after.members?.member0);
      assert.isUndefined(after.members?.member1);
      assert.strictEqual(Object.keys(after.members!).length, 200);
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
    assert.include(old, "共 7 份");
    assert.include(old, "配色：待确认");
    assert.include(old, "读后补 intro：spec/旧规范.md");
    assert.notInclude(yield* send(), "记忆待补齐");
    assert.notInclude(yield* send({}, "member"), "记忆待补齐");
    // Listing gaps never edits the user's files.
    assert.strictEqual(yield* fs.readFileString(folder + "/spec/旧规范.md"), "# 旧规范\n正文");

    for (const name of ["一", "二", "三", "四", "五"]) yield* change(`tasks/${name}.md`);
    yield* change("current.md", "# 现状\n- 配色：见 tasks/配色.md\n- 六：见 tasks/六.md");
    yield* change("spec/旧规范.md", "# 旧规范\n介绍：按钮的规则。改按钮前要读。\n正文");
    for (const name of ["配色", "六"])
      yield* change(`tasks/${name}.md`, "# 标题\n进度：等你定｜待确认");
    assert.notInclude(yield* send({ compactionId: "next" }), "记忆待补齐");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps both concurrent edits and decision appends", () =>
  Effect.gen(function* () {
    const { root, config } = yield* fixture;
    yield* Memory.writeFile(
      root,
      { path: "current.md", content: "# 现状\n\n## 正在做\n\n## 下一步\n" },
      { author: "user", source: "" },
    ).pipe(config);
    yield* Effect.forEach(
      ["正在做", "下一步"],
      (name, i) =>
        Effect.gen(function* () {
          const by = { author: "agent" as const, source: name, threadId: String(i) };
          yield* Memory.writeFile(
            root,
            { path: "current.md", oldText: name, newText: "新" + name },
            by,
          );
          yield* Memory.writeFile(root, { path: "decisions.md", append: name }, by);
        }).pipe(config),
      { concurrency: 2 },
    );
    const result = [
      (yield* Memory.readFile(root, "current.md")).content,
      (yield* Memory.readFile(root, "decisions.md")).content,
    ];
    for (const name of ["正在做", "下一步"]) {
      assert.include(result[0]!, "新" + name);
      assert.include(result[1]!, name);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("uses managed headers, preserves manual edits and retries partial delivery", () =>
  Effect.gen(function* () {
    const { root, send, write, change, config } = yield* fixture;
    const path = "tasks/甲.md";
    const user = { author: "user" as const, source: "" };
    const create = Memory.writeFile(root, { path, content: "", createOnly: true }, user).pipe(
      config,
    );
    yield* create;
    assert.include((yield* Memory.readFile(root, path)).content, "# 甲");
    yield* write({ path, state: "进行中", summary: "开始" });
    yield* write({ path, state: "暂停", summary: "稍后再做" });
    yield* create;
    yield* write({
      path: "tasks/乙.md",
      content: "进度：进行中｜初稿\n正文",
      state: "等实测",
      summary: "待验证",
    });
    assert.strictEqual(
      (yield* read(root, { path: "tasks/乙.md" })).text,
      "# 乙\n进度：等实测｜待验证\n正文",
    );
    const saved = yield* read(root, { path });
    assert.strictEqual(saved.text, "# 甲\n进度：暂停｜稍后再做\n\n");
    yield* write({ path: "spec/甲.md", content: "正文", intro: "改前读" });
    yield* write({ path: "spec/甲.md", intro: "发版前读" });
    assert.strictEqual(
      (yield* read(root, { path: "spec/甲.md" })).text,
      "# 甲\n介绍：发版前读\n正文",
    );
    yield* write({ path: "spec/甲.md", oldText: "正文", newText: "Release Notes 新正文" });
    assert.include((yield* read(root, { path: "spec/甲.md" })).text, "介绍：发版前读\nRelease");
    yield* change("archive/旧.md", "release notes 旧正文");
    const hits = (yield* read(root, { query: "正文 RELEASE" })).text;
    assert.isBelow(hits.indexOf("spec/甲.md:3"), hits.indexOf("archive/旧.md:1"));
    const short = yield* send({}, "main", "main", 200);
    assert.include(short, "未送全");
    assert.include(short, "project_memory_read()");
    assert.isAtMost(Buffer.byteLength(short), 200);
    const full = yield* send();
    assert.include(full, "稍后再做");
    assert.notInclude(full, "开始");
    assert.notInclude(full, "压缩后");
    assert.notInclude(yield* send(), "压缩后");
    yield* change("current.md", "字".repeat(4001));
    yield* change(path, "# 甲\n状态：已删除。下一句。");
    const state = yield* Memory.getState(root).pipe(config);
    assert.deepStrictEqual(state.files.find((f) => f.path === path)?.progress, {
      state: null,
      summary: "已删除。",
    });
    assert.include(yield* send({ compactionId: "one" }), "没写进度");
    yield* change(path);
    const next = yield* send({ compactionId: "two" });
    assert.notInclude(next, path);
    assert.notInclude(next, "archive/甲.md");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("rejects invalid writes without mutating files or logs", () =>
  Effect.gen(function* () {
    const { root, write, change, config } = yield* fixture;
    const path = "tasks/甲.md",
      spec = "spec/甲.md",
      current = "current.md";
    for (const file of [path, spec, current]) yield* change(file, "原文\r\n原文");
    const version = (yield* read(root, { path: current })).version!;
    yield* write({ path: current, content: "原文\n原文", expectedVersion: version });
    const old = yield* Memory.getLog(root).pipe(config);
    const invalid: [AgentWrite, string][] = [
      [{ path, summary: "开始" }, "state"],
      [{ path, state: "已完成", summary: "结束" }, "state"],
      [{ path, state: "进行中" }, "0 字"],
      [{ path, state: "暂停", summary: "😀".repeat(81) }, "81 字"],
      [{ path, state: "暂停", summary: "甲\n乙" }, "单行"],
      [{ path: spec }, "请提供"],
      [{ path: spec, oldText: "原文\r\n", newText: "" }, "0 字"],
      [{ path: spec, intro: "字".repeat(61) }, "61 字"],
      [{ path: spec, intro: "读", oldText: "原文\r\n", newText: "文".repeat(22000) }, "65536"],
      [{ path: current, oldText: "原文\n", newText: "文".repeat(3999) }, "4001 字"],
      [{ path: current, content: "覆盖" }, "已存在"],
      [{ path: current, content: "覆盖", expectedVersion: version }, "版本已变化"],
      [{ path: current, oldText: "原文", newText: "替换" }, "多次"],
      [{ path: current, oldText: "缺失", newText: "替换" }, "未找到"],
      [{ path: current, content: "全文", oldText: "原文", newText: "替换" }, "不能同时"],
      [{ path: "decisions.md", content: "错误" }, "追加"],
    ];
    for (const [input, hint] of invalid) {
      const before = yield* Memory.readFile(root, input.path);
      assert.include((yield* write(input).pipe(Effect.flip)).detail, hint);
      assert.deepStrictEqual(yield* Memory.readFile(root, input.path), before);
    }
    assert.deepStrictEqual(yield* Memory.getLog(root).pipe(config), old);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("pages long decisions and search hits, rejects stale cursors and undoes an append", () =>
  Effect.gen(function* () {
    const { root, write, change, config } = yield* fixture;
    const path = "decisions.md";
    const text = '关键字😀"\\\n'.repeat(6000);
    yield* change(path, text);
    const append = yield* write({ path, append: "新增" });
    const first = yield* read(root, { path }, true);
    assert.include(first.hint, "还没读完");
    for (const proxy of [true, false]) {
      let content = "",
        cursor: string | undefined;
      do {
        const page = yield* read(root, { path, ...(cursor ? { cursor } : {}) }, proxy);
        assert.isAtMost(Buffer.byteLength(JSON.stringify(page)), proxy ? 8000 : 20000);
        assert.isTrue(page.text.isWellFormed());
        cursor = page.nextCursor;
        content += page.text;
      } while (cursor);
      assert.strictEqual(content, text + "新增\n");
    }
    const hits = yield* read(root, { query: "关键字" }, true);
    assert.include(hits.text, "decisions.md:11");
    assert.isDefined(hits.nextCursor);
    assert.notStrictEqual(
      (yield* read(root, { query: "关键字", cursor: hits.nextCursor! }, true)).text,
      hits.text,
    );
    yield* Memory.undo(root, append.logId!).pipe(config);
    assert.strictEqual((yield* Memory.readFile(root, path)).content, text);
    assert.include(
      (yield* read(root, { path, cursor: first.nextCursor! }).pipe(Effect.flip)).detail,
      "cursor",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("excludes links from lists, search, direct reads and writes", () =>
  Effect.gen(function* () {
    const { root, folder, fs, change, write } = yield* fixture;
    yield* change("spec/正常.md", "可读取");
    yield* fs.writeFileString(root + "/外部.md", "不应读取");
    yield* fs.symlink(root + "/外部.md", folder + "/spec/链接.md");
    yield* fs.symlink(root, folder + "/archive");
    for (const path of ["spec/链接.md", "archive/外部.md", "../外部.md"]) {
      yield* read(root, { path }).pipe(Effect.flip);
      yield* write({ path, content: "越界", intro: "介绍" }).pipe(Effect.flip);
    }
    assert.notInclude((yield* read(root, {})).text, "不应读取");
    assert.notInclude((yield* read(root, { query: "不应读取" })).text, "不应读取");
    assert.strictEqual(yield* fs.readFileString(root + "/外部.md"), "不应读取");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("protects pending tasks from tidy even if the answer lists every name", () =>
  Effect.gen(function* () {
    const { root, write, change, config, folder, fs } = yield* fixture;
    const names = ["暂停", "等你定", "等实测", "进行中"];
    yield* change("current.md", "# 现状\n版本");
    yield* change("tasks/旧任务.md", "尚未完成");
    for (const state of names)
      yield* write({ path: `tasks/${state}.md`, content: "已完成", state, summary: "已完成" });
    yield* tidy(
      root,
      () => Effect.succeed(JSON.stringify({ current: "# 现状\n版本", done: names })),
      "整理",
    ).pipe(config);
    yield* change("current.md", "版本\ntasks/旧任务.md 等回复");
    const refusal = yield* tidy(
      root,
      () =>
        Effect.succeed(
          JSON.stringify({ current: "版本", expired: "tasks/旧任务.md 等回复", done: [] }),
        ),
      "整理",
    ).pipe(config, Effect.flip);
    assert.include(refusal.detail, "旧任务");
    assert.include((yield* Memory.readFile(root, "current.md")).content, "等回复");
    // Archived tasks rarely say 已完成, so a task without a state is still the model's call.
    yield* tidy(
      root,
      () =>
        Effect.succeed(
          JSON.stringify({
            current: "版本",
            expired: "tasks/旧任务.md 等回复",
            done: ["旧任务"],
          }),
        ),
      "整理",
    ).pipe(config);
    assert.isFalse(yield* fs.exists(folder + "/tasks/旧任务.md"));
    for (const state of names)
      assert.strictEqual(yield* fs.exists(`${folder}/tasks/${state}.md`), state !== "进行中");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("fits 100 task names while dropping oldest paused and testing details first", () => {
  const files = Array.from({ length: 100 }, (_, i) => ({
    path: `tasks/任务${i}.md`,
    kind: "task" as const,
    title: "任务" + i,
    size: 0,
    modifiedAt: DateTime.formatIso(DateTime.makeUnsafe(Date.UTC(2026, 0, i + 1))),
    progress: {
      state: i < 10 ? ("进行中" as const) : i % 2 ? ("暂停" as const) : ("等实测" as const),
      summary: `进度${i}：` + "文".repeat(74),
    },
  }));
  const text = taskList(files);
  for (const f of files) assert.include(text, f.path);
  assert.isAtMost([...text].length, 4000);
  assert.include(text, "共 100 个任务，省略");
  assert.include(text, "进度0：");
  assert.include(text, "进度99：");
  assert.notInclude(text, "进度10：");
});

it.effect("offers the development spec only on creation, logs user deletion and restores it", () =>
  Effect.gen(function* () {
    const { root, send, config, fs, folder } = yield* fixture;
    const path = "spec/研发记录.md";
    const first = yield* send();
    const spec = (yield* Memory.readFile(root, path)).content;
    const { hasIntro, intro } = specIntro(spec);
    assert.isTrue(hasIntro);
    assert.include(first, path + "：" + intro);
    assert.notInclude(first, "docs/建议/");
    yield* Memory.deleteSpec(root, "decisions.md").pipe(config, Effect.flip);
    yield* Memory.deleteSpec(root, path).pipe(config);
    const entry = (yield* Memory.getLog(root).pipe(config)).entries[0]!;
    assert.strictEqual(entry.author, "user");
    assert.include(entry.summary, "删除");
    yield* Memory.ensure(root, "", "user").pipe(config);
    assert.notInclude(yield* send({ compactionId: "again" }), path);
    assert.isFalse(yield* fs.exists(folder + "/" + path));
    yield* Memory.undo(root, entry.id).pipe(config);
    assert.strictEqual((yield* Memory.readFile(root, path)).content, spec);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.effect(
  "preserves imported specs and refuses a create-only collision during initialization",
  () =>
    Effect.gen(function* () {
      const path = "spec/研发记录.md";
      for (const legacy of [true, false]) {
        const { root, fs, config } = yield* fixture;
        if (legacy) {
          yield* fs.makeDirectory(root + "/.codex-memory/spec", { recursive: true });
          yield* fs.writeFileString(root + "/.codex-memory/" + path, "旧版规范");
        }
        const saved = yield* Memory.writeFile(
          root,
          { path, content: "冲突", createOnly: true },
          { author: "user", source: "" },
        ).pipe(config);
        assert.isNull(saved.logId);
        assert.include(
          (yield* Memory.readFile(root, path)).content,
          legacy ? "旧版规范" : "# 研发记录",
        );
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "changes no file without its log entry, and keeps no entry for a change that failed",
  () =>
    Effect.gen(function* () {
      const { root, folder, stateDir, fs, config, change } = yield* fixture;
      const spec = "spec/流程.md";
      const task = "tasks/任务.md";
      yield* change(spec, "规范原文");
      yield* change(task, "任务原文");
      const state = Effect.gen(function* () {
        return {
          spec: yield* fs.readFileString(folder + "/" + spec),
          task: yield* fs.readFileString(folder + "/" + task),
          archived: yield* fs.exists(folder + "/archive/任务.md"),
          log: (yield* Memory.getLog(root).pipe(config)).entries,
        };
      });
      const before = yield* state;
      // The log folder, then the folder of the last file each change touches.
      for (const [locked, changes] of [
        [
          stateDir + "/vibeboss/memory",
          [Memory.deleteSpec(root, spec).pipe(config), change(task), change(spec, "新内容")],
        ],
        [folder + "/spec", [Memory.deleteSpec(root, spec).pipe(config)]],
        [folder + "/tasks", [change(task)]],
      ] as const) {
        yield* fs.chmod(locked, 0o555);
        for (const attempt of changes) {
          const failed = yield* attempt.pipe(
            Effect.as(false),
            Effect.orElseSucceed(() => true),
          );
          assert.isTrue(failed);
          assert.deepStrictEqual(yield* state, before);
        }
        yield* fs.chmod(locked, 0o755);
      }
      yield* Memory.deleteSpec(root, spec).pipe(config);
      const entry = (yield* Memory.getLog(root).pipe(config)).entries[0]!;
      yield* Memory.undo(root, entry.id).pipe(config);
      assert.strictEqual((yield* state).spec, "规范原文");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
