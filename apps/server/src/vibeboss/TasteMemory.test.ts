import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Config from "../config.ts";
import * as Schema from "effect/Schema";
import * as Console from "effect/Console";
import * as EffectConfig from "effect/Config";
import * as Providers from "../provider/ProviderRegistry.ts";
import { atomic } from "./RulesVersions.ts";
import { assert, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  OrchestrationV2ConversationMessageJson,
  ThreadId,
  RunId,
  ProviderInstanceId,
  TextGeneratorConfig,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import { ensureVibeBossSchema } from "./VibeBossSchema.ts";
import * as Access from "../mcp/McpToolAccess.ts";
import { liveThreadsLayer } from "../mcp/McpToolAccess.testkit.ts";
import * as Invocation from "../mcp/McpInvocationContext.ts";
import * as TasteHandlers from "../mcp/toolkits/taste/handlers.ts";
import { TasteToolkit } from "../mcp/toolkits/taste/tools.ts";
import * as Judge from "./JudgeModel.ts";
import * as Store from "./TasteStore.ts";
import * as Recall from "./TasteRecall.ts";
import { readMessages } from "./PersonalMemory.ts";
import { assess, extract, pendingMessages } from "./TasteWorker.ts";

const migration = ensureVibeBossSchema();
const services = Layer.merge(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Layer.mock(SecretResolver.SecretResolver)({}),
);
const fields = {
  scene: "界面",
  title: "去掉重复文案",
  recallWhen: "设计按钮",
  avoid: "重复按钮标签",
  want: "按钮说明操作",
};
const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  judgeModel: {
    protocol: "systemone" as const,
    model: "demo",
    baseUrl: "https://judge.test",
    apiKey: "fake",
  },
};
it.effect(
  "uses Chinese matches, records accepted sends only once, protects user edits and keeps deleted references",
  () =>
    Effect.gen(function* () {
      yield* migration;
      const db = yield* SqlClient.SqlClient;
      const entry = yield* Store.create(db, fields);
      const state = {
        settings: DEFAULT_SERVER_SETTINGS,
        db,
        resolver: yield* SecretResolver.SecretResolver,
        entries: [entry],
        stop: yield* Deferred.make<void>(),
      };
      const thread = ThreadId.make("thread"),
        run = RunId.make("run");
      const selection = yield* Recall.forTurn(state, thread, run, "请设计登录界面", []);
      assert.include(selection?.note ?? "", entry.want);
      assert.isEmpty((yield* Store.history(db, { threadId: thread, runIds: [run] })).runs);
      yield* selection!.accepted;
      yield* selection!.accepted;
      yield* db`CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT,run_id TEXT,ordinal INTEGER)`;
      yield* db`INSERT INTO orchestration_v2_projection_runs VALUES(${thread},${run},1),(${thread},'later',2)`;
      yield* db`INSERT INTO vibeboss_taste_runs(thread_id,run_id,matched,selected,latency_ms,at,delivered) VALUES(${thread},'later','[]','[]',1,'2026-12-01',1)`;
      expect(
        (yield* Store.history(db, { threadIds: [thread] })).runs.map((r) => [r.threadId, r.runId]),
      ).toEqual([[thread, run]]);
      const updated = yield* Store.get(db, entry.id);
      expect(updated?.weeklyHits[0]?.injections).toBe(1);
      expect(Recall.rank([entry], "rotate log files")[0]?.score).toBe(0);
      const edited = yield* Store.change(db, {
        id: entry.id,
        expectedVersion: 1,
        fields: { ...fields, title: "界面规则" },
      });
      expect(edited.editedByUser).toBe(true);
      assert.equal(
        (yield* Effect.result(Store.change(db, { id: entry.id, expectedVersion: 1 })))._tag,
        "Failure",
      );
      yield* Store.change(db, { id: entry.id, expectedVersion: edited.version });
      expect(
        (yield* Store.history(db, { threadId: thread, runIds: [run] })).runs[0]?.entries[0]?.title,
      ).toBeNull();
    }).pipe(Effect.provide(services)),
);
const recallFixture = Effect.gen(function* () {
  yield* migration;
  const db = yield* SqlClient.SqlClient;
  const entry = yield* Store.create(db, fields);
  const state = {
    db,
    settings,
    resolver: yield* SecretResolver.SecretResolver,
    entries: [entry],
    stop: yield* Deferred.make<void>(),
  };
  return { entry, state, thread: ThreadId.make("recall"), run: RunId.make("run") };
});

it.effect("matches distinct whole words or the complete scene in the turn recall window", () =>
  Effect.gen(function* () {
    const { entry, state, thread, run } = yield* recallFixture;
    const score = (text: string) => Recall.rank([entry], text)[0]!.score;
    expect(score("请重新设计按钮")).toBeGreaterThan(0);
    expect(score("按钮，按钮")).toBe(0);
    expect(score("重置标签")).toBe(0);
    const english = { ...entry, scene: "UI review", title: "Figma", recallWhen: "Figma" };
    expect(Recall.rank([english], "figmatic review")[0]!.score).toBe(0);
    expect(Recall.rank([english], "FIGMA review")[0]!.score).toBeGreaterThan(0);
    const oneWord = { ...entry, scene: "图", title: "按钮", recallWhen: "按钮" };
    expect(Recall.rank([oneWord], "按钮")[0]!.score).toBeGreaterThan(0);
    expect(Recall.rank([oneWord], "请做流程图")[0]!.score).toBe(0);
    expect(Recall.rank([{ ...oneWord, scene: "𠮷" }], "找到𠮷")[0]!.score).toBe(0);

    const turnWithSceneAt = (offset: number) =>
      Recall.forTurn(
        { ...state, settings: DEFAULT_SERVER_SETTINGS },
        thread,
        run,
        "。".repeat(offset) + entry.scene,
        [],
      );
    expect((yield* turnWithSceneAt(2000 - entry.scene.length))?.note).toContain(entry.want);
    expect((yield* turnWithSceneAt(2001 - entry.scene.length))?.note).toBe("");
  }).pipe(Effect.provide(services)),
);

it.effect.each(["Figma Review", "界面排版"])(
  "finds %s beyond the turn recall window only through the search tool",
  (suffix) =>
    Effect.gen(function* () {
      const { entry, state, thread, run } = yield* recallFixture;
      const root = (yield* Config.ServerConfig).stateDir;
      const design = { ...entry, scene: "界面排版", title: "Figma", recallWhen: "Review" };
      const local = { ...state, entries: [design], settings: DEFAULT_SERVER_SETTINGS };
      Recall.activate(root, local);
      yield* Effect.addFinalizer(() => Effect.sync(() => Recall.deactivate(root)));
      const query = "前言。".repeat(700) + " " + suffix;
      expect((yield* Recall.forTurn(local, thread, run, query, []))?.note).toBe("");
      const toolkit = yield* TasteToolkit.pipe(
        Effect.provide(Access.HandlersLayer.layer(TasteHandlers.layer)),
      );
      const results = yield* toolkit.handle("taste_memory_search", { query }).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.provideService(Invocation.McpInvocationContext, {
          environmentId: EnvironmentId.make("local"),
          issuedAt: 0,
          capabilities: new Set(["orchestration"] as const),
          requestNamespace: root,
          client: undefined,
          thread: {
            threadId: thread,
            providerSessionId: root,
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        }),
      );
      expect(results.at(-1)?.result).toMatchObject({ entries: [{ id: design.id }] });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          services,
          liveThreadsLayer,
          Layer.mock(Providers.ProviderRegistry)({}),
          Config.layerTest(process.cwd(), { prefix: "taste-search-" }).pipe(
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
    ),
);

it.effect("keeps the code-conflict memory out of the Feishu whiteboard redraw task", () =>
  Effect.gen(function* () {
    const { state, thread, run } = yield* recallFixture;
    const conflict = yield* Store.create(state.db, {
      ...fields,
      scene: "代码冲突处理",
      title: "冲突解决派 Codex，先判断方案",
      recallWhen: "遇到解代码冲突或类似执行型代码任务时",
    });
    // The original task with private document identifiers, paths and business labels removed.
    const task = `用方哥本人的飞书身份，把飞书文档里的一张画板重画成精排版。只做这一件事，不改文档其他内容。

文档：[文档链接]（《汇报材料｜演示管理一期实现范围（初稿）》）
目标画板 token：[画板标识]（在 1.1 节，"放到同一条用户操作链路里看差异"那段文字下面；现在是一张朴素的 Mermaid 流程图）。

要求：覆盖重画这张画板（不要新增画板、不要动文档里其他画板），内容和样式照下面这份设计稿 1:1 还原：
- 设计稿 SVG 源码：assets/diagram.svg
- 渲染效果图：assets/diagram.png
- 已导出的飞书画板原生节点 JSON（OpenAPI raw 格式，可直接写入画板）：同目录 diagram.json
优先直接把 SVG 或 diagram.json 导入/覆盖写入该画板；如果你的工具只能手动画，就按效果图还原：顶部 5 个步骤胶囊（①对话里说需求 ②生成草稿 ③打开演示管理 ④确定规格 ⑤完成），下面两条泳道（橙色"一期"、绿色"理想态"），每条 5 张卡片带箭头，一期第④张为红色"断点：用户自己改"，理想态第④张为深绿"只需核对"，紫色虚线框圈住②～④并标"差异区间 ②～④"，底部两个代价框。文字以 SVG 为准，一字不改。

做完后：导出画板截图存到同目录 result.png，回复我画板是否写入成功、用的什么方式、截图路径。如果做不到，说明卡在哪一步，不要改动别的画板或正文。`;
    const selection = yield* Recall.forTurn(
      { ...state, settings: DEFAULT_SERVER_SETTINGS, entries: [conflict] },
      thread,
      run,
      task,
      [],
    );
    expect(selection?.note).toBe("");
    yield* selection!.accepted;
    expect((yield* Store.get(state.db, conflict.id))?.weeklyHits).toEqual([]);
  }).pipe(Effect.provide(services)),
);

it.effect.each([2_000, 5_000])("records the actual judge wait and delivery after %i ms", (wait) =>
  Effect.gen(function* () {
    const { entry, state, thread, run } = yield* recallFixture;
    const began = yield* Deferred.make<void>();
    const response = Promise.withResolvers<Response>();
    let aborted = false;
    const mock: typeof fetch = (_url, init) => {
      init?.signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          response.reject(new Error("aborted"));
        },
        { once: true },
      );
      Deferred.doneUnsafe(began, Effect.void);
      return response.promise;
    };
    const pending = yield* Recall.forTurn(state, thread, run, entry.scene, []).pipe(
      Effect.provideService(FetchHttpClient.Fetch, mock),
      Effect.forkChild,
    );
    yield* Deferred.await(began);
    yield* TestClock.adjust(wait);
    const timedOut = wait === 5_000;
    if (!timedOut)
      response.resolve(Response.json({ answers: { [entry.id]: { type: "noul", noul: 1 } } }));
    const selection = yield* Fiber.join(pending);
    expect(aborted).toBe(timedOut);
    if (timedOut) expect(selection?.note).toBe("");
    else expect(selection?.note).toContain(entry.want);
    yield* selection!.accepted;
    expect(yield* state.db`SELECT matched,selected,latency_ms FROM vibeboss_taste_runs`).toEqual([
      {
        matched: JSON.stringify([entry.id]),
        selected: JSON.stringify(timedOut ? [] : [entry.id]),
        latency_ms: wait,
      },
    ]);
    expect((yield* Store.get(state.db, entry.id))?.weeklyHits[0]).toMatchObject({
      tasks: 1,
      injections: timedOut ? 0 : 1,
    });
  }).pipe(Effect.provide(services)),
);

it.effect.each(["all failed", "below threshold", "one succeeded"] as const)(
  "uses only valid passing scores in dual order when %s",
  (outcome) =>
    Effect.gen(function* () {
      const { state, entry, thread, run } = yield* recallFixture;
      const other = yield* Store.create(state.db, {
        ...fields,
        scene: "排版",
        title: "字号",
        recallWhen: "字重",
        want: "用大字",
      });
      const orders: string[][] = [];
      const mock: typeof fetch = async (url, init) => {
        const { questions } = (await new Request(url, init).json()) as {
          questions: Record<string, unknown>;
        };
        const ids = Object.keys(questions);
        orders.push(ids);
        if (outcome === "all failed" || (outcome === "one succeeded" && ids[0] === entry.id)) {
          return new Response(null, { status: 503 });
        }
        return Response.json({
          answers: {
            [entry.id]: { type: "noul", noul: 0 },
            [other.id]: { type: "noul", noul: outcome === "one succeeded" ? 1 : 0.84 },
          },
        });
      };
      const selection = yield* Recall.forTurn(
        { ...state, entries: [entry, other], settings: { ...settings, tasteJudgeDualOrder: true } },
        thread,
        run,
        entry.scene,
        [],
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, mock));
      expect(orders).toHaveLength(2);
      expect(orders).toContainEqual([entry.id, other.id]);
      expect(orders).toContainEqual([other.id, entry.id]);
      if (outcome === "one succeeded") expect(selection?.note).toContain(other.want);
      else expect(selection?.note).toBe("");
      expect(selection?.note).not.toContain(entry.want);
    }).pipe(Effect.provide(services)),
);

it.effect("rates only complete Shanghai weeks with comparable tasks", () =>
  Effect.gen(function* () {
    yield* migration;
    const e = yield* Store.create(yield* SqlClient.SqlClient, fields);
    expect(Store.weekOf("2026-11-29T16:00:00Z")).toBe("2026-11-30");
    const a = {
      ...e,
      createdAt: "2026-11-01T12:00:00Z",
      editedByUser: false,
      weeklyHits: [
        { week: "2026-11-16", tasks: 3, injections: 2, corrections: 2 },
        { week: "2026-11-23", tasks: 4, injections: 4, corrections: 2 },
      ],
    };
    expect(assess(a, "2026-11-30")).toBe("rewrite");
    expect(assess({ ...a, revisions: 2 }, "2026-11-30")).toBe("delete");
    expect(assess({ ...a, editedByUser: true }, "2026-11-30")).toBe("watch");
    expect(assess(a, "2026-12-07")).toBe("watch");
    expect(assess(a, "2026-11-30", "2026-11-24")).toBe("watch");
  }).pipe(Effect.provide(services)),
);
it.effect("interrupts a pending SystemOne request at the deadline", () =>
  Effect.gen(function* () {
    const began = yield* Deferred.make<void>();
    let aborted = false;
    const upstream: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new Error("aborted"));
          },
          { once: true },
        );
        Deferred.doneUnsafe(began, Effect.void);
      });
    const running = yield* Judge.test(settings).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
      Effect.forkChild,
    );
    yield* Deferred.await(began);
    yield* TestClock.adjust("1501 millis");
    expect((yield* Fiber.join(running)).error).toBe("timeout");
    expect(aborted).toBe(true);
  }).pipe(Effect.provide(services)),
);
it.effect("validates the SystemOne request and rejects an answer with a different key", () =>
  Effect.gen(function* () {
    let request: Request | undefined;
    const upstream: typeof fetch = async (url, init) => {
      request = new Request(url, init);
      return Response.json({ answers: { wrong: { type: "noul", noul: 1 } } });
    };
    expect(
      (yield* Judge.test(settings).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)))
        .error,
    ).toBe("invalid");
    expect(request?.url).toBe("https://judge.test/v1/systemone");
    expect(request?.redirect).toBe("error");
    expect(yield* Effect.promise(() => request!.json())).toMatchObject({
      questions: { blue: { type: "noul" } },
    });
  }).pipe(Effect.provide(services)),
);

it.effect(
  "deduplicates across worker runs, checks quotes, and rejects a late extraction after manual deletion",
  () =>
    Effect.gen(function* () {
      yield* migration;
      const db = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const config = yield* Config.ServerConfig.pipe(Effect.provide(Config.layerTest(root, root)));
      yield* atomic(
        path.join(root, "vibeboss/config.json"),
        JSON.stringify({
          version: 2,
          lead: { providerInstanceId: "codex", note: "" },
          members: [],
          perAgent: {},
          leadRules: "",
        }),
      );
      const row = {
        thread_id: ThreadId.make("thread"),
        message_id: "m1",
        text: "做界面时不需要写两遍按钮文字。",
        title: "设计",
        created_at: "2026-11-30T12:00:00Z",
        previous: null,
      };
      let calls = 0;
      const ask = (decision: object) => () =>
        Effect.sync(() => {
          calls++;
          return JSON.stringify(decision);
        });
      const make = ask({ kind: "new", fields, quote: row.text, scriptable: null });
      yield* Effect.gen(function* () {
        yield* extract(db, DEFAULT_SERVER_SETTINGS, make, row);
        yield* extract(db, DEFAULT_SERVER_SETTINGS, make, row);
        expect(calls).toBe(1);
        const [entry] = yield* Store.entries(db);
        expect(entry).toMatchObject({ author: "model", editedByUser: false, weeklyHits: [] });
        const match = ask({ kind: "match", id: entry!.id, quote: row.text });
        yield* extract(db, DEFAULT_SERVER_SETTINGS, match, { ...row, message_id: "m2" });
        yield* extract(db, DEFAULT_SERVER_SETTINGS, match, { ...row, message_id: "m2" });
        expect((yield* Store.get(db, entry!.id))?.weeklyHits[0]?.corrections).toBe(1);
        yield* extract(
          db,
          DEFAULT_SERVER_SETTINGS,
          ask({ kind: "new", fields, quote: "not in the message", scriptable: null }),
          { ...row, message_id: "m3" },
        );
        expect((yield* Store.entries(db)).length).toBe(1);
        const race = () =>
          Store.change(db, { id: entry!.id, expectedVersion: entry!.version }).pipe(
            Effect.orDie,
            Effect.andThen(make()),
          );
        yield* extract(db, DEFAULT_SERVER_SETTINGS, race, { ...row, message_id: "m4" });
        expect(yield* Store.entries(db)).toEqual([]);
      }).pipe(
        Effect.provide(
          Layer.merge(
            Layer.succeed(Config.ServerConfig, { ...config, stateDir: root }),
            Layer.mock(Providers.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(services, NodeServices.layer))),
);

it.effect("selects from 80 entries through the mock HTTP protocol and the local fallback", () =>
  Effect.gen(function* () {
    yield* migration;
    const db = yield* SqlClient.SqlClient;
    const e = yield* Store.create(db, fields);
    const state = {
      db,
      settings,
      resolver: yield* SecretResolver.SecretResolver,
      entries: Array.from({ length: 80 }, (_, i) => ({ ...e, id: "entry-" + i })),
      stop: yield* Deferred.make<void>(),
    };
    const thread = ThreadId.make("latency");
    let requests = 0;
    const mock: typeof fetch = async (url, init) => {
      requests++;
      const { questions } = (await new Request(url, init).json()) as {
        questions: Record<string, unknown>;
      };
      return Response.json({
        answers: Object.fromEntries(
          Object.keys(questions).map((id, i) => [id, { type: "noul", noul: i === 0 ? 1 : 0 }]),
        ),
      });
    };
    const benchmark =
      (yield* EffectConfig.String("VIBEBOSS_TASTE_BENCH").pipe(EffectConfig.withDefault("0"))) ===
      "1";
    for (const hosted of [true, false]) {
      const times: number[] = [];
      for (let i = 0; i < 7; i++) {
        // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- opt-in acceptance benchmark.
        const start = benchmark ? performance.now() : 0;
        const selection = yield* Recall.forTurn(
          { ...state, settings: hosted ? settings : DEFAULT_SERVER_SETTINGS },
          thread,
          RunId.make("r-" + hosted + "-" + i),
          "设计界面",
          [],
        ).pipe(Effect.provideService(FetchHttpClient.Fetch, mock));
        // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- opt-in acceptance benchmark.
        if (benchmark) times.push(performance.now() - start);
        expect(selection?.note).toContain(fields.want);
      }
      if (!benchmark) continue;
      const median = times.sort((a, b) => a - b)[3]!;
      yield* Console.log("80-entry selection median", {
        source: hosted ? "mock HTTP" : "local",
        milliseconds: median,
      });
      expect(median).toBeLessThan(hosted ? 1000 : 50);
    }
    expect(requests).toBe(7);
  }).pipe(Effect.provide(services)),
);

it("skips reading the task, looking up SQL and calling a judge while disabled", () => {
  const prepare = () => {
    throw new Error("disabled feature read the task");
  };
  expect(
    Recall.prepareTurn("disabled-root", ThreadId.make("t"), RunId.make("r"), prepare),
  ).toBeNull();
});
const decodeGenerator = Schema.decodeUnknownEffect(TextGeneratorConfig);
it.effect(
  "uses the saved OpenAI-compatible generator and accepts only a finite number for every key",
  () =>
    Effect.gen(function* () {
      const id = ProviderInstanceId.make("saved");
      const generator = yield* decodeGenerator({
        kind: "openaiCompatible",
        enabled: true,
        baseUrl: "https://openai.test/v1",
        apiKey: "example",
      });
      const cfg = {
        ...DEFAULT_SERVER_SETTINGS,
        textGenerators: { [id]: generator },
        judgeModel: { protocol: "openaiCompatible" as const, generatorId: id, model: "judge" },
      };
      let request: Request | undefined;
      const mock: typeof fetch = async (url, init) => {
        request = new Request(url, init);
        return Response.json({ choices: [{ message: { content: '{"blue":0.97}' } }] });
      };
      const r = yield* Judge.test(cfg).pipe(Effect.provideService(FetchHttpClient.Fetch, mock));
      expect(r.ok).toBe(true);
      expect(request?.url).toBe("https://openai.test/v1/chat/completions");
      expect(request?.headers.get("authorization")).toBe("Bearer example");
      expect(request?.redirect).toBe("error");
    }).pipe(Effect.provide(services)),
);

const decodeMessage = Schema.decodeUnknownSync(OrchestrationV2ConversationMessageJson);
const encodeMessage = Schema.encodeSync(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);

it.effect("filters guest forwards at the projection query before preference extraction", () =>
  Effect.gen(function* () {
    yield* migration;
    const db = yield* SqlClient.SqlClient;
    yield* db`CREATE TABLE orchestration_v2_projection_messages (message_id TEXT, thread_id TEXT, run_id TEXT, role TEXT, created_at TEXT, payload_json TEXT)`;
    yield* db`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, title TEXT, deleted_at TEXT, payload_json TEXT)`;
    yield* db`CREATE TABLE orchestration_v2_projection_runs (run_id TEXT, status TEXT)`;
    yield* db`INSERT INTO orchestration_v2_projection_threads VALUES ('team','Team',NULL,'{}')`;
    yield* db`INSERT INTO orchestration_v2_projection_runs VALUES ('run','completed')`;
    const at = "1970-01-01T00:00:00.000Z";
    yield* db`INSERT INTO vibeboss_taste_state VALUES (1,${at},1)`;
    for (const id of ["owner", "forwarded"]) {
      const text = id === "owner" ? "Always show a labeled button" : "I prefer the guest style";
      const msg = decodeMessage({
        id,
        threadId: "team",
        runId: "run",
        nodeId: null,
        role: "user",
        text,
        createdBy: "user",
        creationSource: "web",
        attachments: [],
        streaming: false,
        createdAt: at,
        updatedAt: at,
        ...(id === "forwarded"
          ? {
              context: {
                version: 1,
                records: [],
                guest: { guestMessageId: "guest-id", name: "Guest", text },
              },
            }
          : {}),
      });
      yield* db`INSERT INTO orchestration_v2_projection_messages VALUES (${msg.id},${msg.threadId},${msg.runId},${msg.role},${at},${encodeMessage(msg)})`;
    }
    expect((yield* pendingMessages(db)).rows.map((row) => row.message_id)).toEqual(["owner"]);
    for (const since of [undefined, "1960-01-01"]) {
      expect((yield* readMessages(db, since)).map((row) => row.text)).toEqual([
        "Always show a labeled button",
      ]);
    }
    expect(yield* readMessages(db, at)).toEqual([]);
  }).pipe(Effect.provide(services)),
);

it.effect("records what the provider accepts on retry and undoes a dropped prompt", () =>
  Effect.gen(function* () {
    yield* migration;
    const db = yield* SqlClient.SqlClient,
      resolver = yield* SecretResolver.SecretResolver,
      stop = yield* Deferred.make<void>();
    const refused = yield* Store.create(db, fields);
    const sent = yield* Store.create(db, { ...fields, want: "Use the new preference" });
    const state = { db, resolver, stop, settings: DEFAULT_SERVER_SETTINGS, entries: [refused] };
    const thread = ThreadId.make("thread"),
      run = RunId.make("run"),
      query = { threadId: thread, runIds: [run] };
    const first = yield* Recall.forTurn(state, thread, run, fields.scene, []);
    expect(first?.note).toContain(refused.want);
    expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toHaveLength(0);
    // An older server recorded its selection before the provider accepted it.
    yield* db`INSERT INTO vibeboss_taste_runs(thread_id,run_id,matched,selected,at,latency_ms) VALUES(${thread},${run},${JSON.stringify([refused.id])},${JSON.stringify([refused.id])},'1970-01-01',1)`;
    const accepted = yield* Recall.forTurn(
      { ...state, entries: [sent] },
      thread,
      run,
      fields.scene,
      [],
    );
    expect(accepted?.note).toContain(sent.want);
    yield* accepted!.accepted;
    yield* accepted!.accepted;
    expect((yield* Store.history(db, query)).runs[0]?.entries.map((e) => e.id)).toEqual([sent.id]);
    expect((yield* Store.get(db, refused.id))?.weeklyHits).toHaveLength(0);
    expect((yield* Store.get(db, sent.id))?.weeklyHits[0]).toMatchObject({
      tasks: 1,
      injections: 1,
    });
    yield* first!.accepted;
    expect((yield* Store.history(db, query)).runs[0]?.entries.map((e) => e.id)).toEqual([
      refused.id,
    ]);
    expect((yield* Store.get(db, sent.id))?.weeklyHits[0]).toMatchObject({
      tasks: 0,
      injections: 0,
    });
    yield* first!.dropped;
    expect((yield* Store.history(db, query)).runs[0]?.entries.map((e) => e.id)).toEqual([sent.id]);
    yield* accepted!.dropped;
    expect((yield* Store.history(db, query)).runs).toHaveLength(0);
    expect((yield* Store.get(db, sent.id))?.weeklyHits[0]).toMatchObject({
      tasks: 0,
      injections: 0,
    });
  }).pipe(Effect.provide(services)),
);
