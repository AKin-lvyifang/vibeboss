import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it, vi } from "@effect/vitest";
import { EnvironmentId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2ConversationMessageJson } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, TextGeneratorConfig } from "@t3tools/contracts/settings";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as EffectConfig from "effect/Config";
import * as Console from "effect/Console";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Config from "../config.ts";
import * as Invocation from "../mcp/McpInvocationContext.ts";
import { liveThreadsLayer } from "../mcp/McpToolAccess.testkit.ts";
import * as Access from "../mcp/McpToolAccess.ts";
import * as TasteHandlers from "../mcp/toolkits/taste/handlers.ts";
import { TasteToolkit } from "../mcp/toolkits/taste/tools.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreReadError } from "../orchestration-v2/ProjectionStore.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as SettingsService from "../serverSettings.ts";
import * as Generation from "../textGeneration/TextGeneration.ts";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import { CLASSIFY, RELATED } from "./TastePrompts.ts";
import * as Judge from "./JudgeModel.ts";
import { readMessages } from "./PersonalMemory.ts";
import { atomic } from "./RulesVersions.ts";
import type { TurnContext } from "./TasteContext.ts";
import { supplements } from "./TasteDesign.ts";
import * as Links from "./TasteLinks.ts";
import { packPicks, packWithRelations } from "./TastePicks.ts";
import { backfillQuestions } from "./TasteQuestions.ts";
import * as Recall from "./TasteRecall.ts";
import * as Store from "./TasteStore.ts";
import { assess, makeRound, extract, pendingMessages, settle, start } from "./TasteWorker.ts";
import * as TurnMemory from "./TurnMemory.ts";
import { ensureVibeBossSchema } from "./VibeBossSchema.ts";

const migration = ensureVibeBossSchema();
const services = Layer.merge(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  Layer.mock(SecretResolver.SecretResolver)({}),
);
const fields = {
  scene: "uiCopy" as const,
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
const readSearch = Schema.decodeUnknownOption(
  TasteToolkit.tools.taste_memory_search.parametersSchema,
);
const readEdit = Schema.decodeUnknownOption(
  TasteToolkit.tools.taste_memory_update.parametersSchema,
);
it("validates the MCP search and edit output types at the tool boundary", () => {
  expect(readSearch({})._tag).toBe("Some");
  expect(readSearch({ scene: "uiCopy" })._tag).toBe("Some");
  for (const scene of [null, "界面"]) {
    expect(readSearch({ scene })._tag).toBe("None");
    for (const kind of ["add", "update"]) {
      expect(
        readEdit({ change: { kind, id: "id", expectedVersion: 1, fields: { ...fields, scene } } })
          ._tag,
      ).toBe("None");
    }
  }
});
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
      const selection = yield* Recall.forTurn(state, thread, run, "请设计登录按钮");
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

it.effect("reuses only scoring across native recovery and rejudges changed inputs", () =>
  Effect.gen(function* () {
    const { state, entry, thread, run } = yield* recallFixture;
    const task = {
      previousUser: null,
      previousAssistant: null,
      delegatedTasks: [],
      currentEvent: "user",
    };
    const target = {
      providerThreadId: "pt",
      nativeThreadId: "first",
      attemptId: "sent",
      compactionId: null,
      resetRunId: null,
    };
    let calls = 0;
    const mock: typeof fetch = async (url, init) => {
      const { questions } = (await new Request(url, init).json()) as {
        questions: Record<string, unknown>;
      };
      calls++;
      return Response.json({
        answers: Object.fromEntries(
          Object.keys(questions).map((id) => [
            id,
            { type: "noul", noul: calls <= 2 && id === "entry:" + entry.id ? 1 : 0 },
          ]),
        ),
      });
    };
    const early = yield* Recall.prefetch(state, "做界面", Effect.succeed(task)).pipe(
      Effect.provideService(FetchHttpClient.Fetch, mock),
    );
    expect(calls).toBe(2);
    expect(yield* state.db`select 1 from vibeboss_taste_runs`).toEqual([]);
    const finish = (context: TurnContext) =>
      Recall.forTurn(state, thread, run, "做界面", Effect.succeed(context), { early }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, mock),
      );
    const first = yield* finish({ ...task, target });
    expect(first?.note).toContain(entry.want);
    yield* first!.accepted;
    const previous = { ...task, priorAttempts: { [run]: "sent" }, target };
    expect((yield* finish(previous))?.note).toBe("");
    expect(
      (yield* finish({ ...previous, target: { ...target, nativeThreadId: "new" } }))?.note,
    ).toContain(entry.want);
    expect(
      (yield* finish({ ...previous, target: { ...target, compactionId: "new" } }))?.note,
    ).toContain(entry.want);
    expect(calls).toBe(2);
    expect((yield* finish({ ...task, previousAssistant: "刚刚完成" }))?.note).toBe("");
    expect(calls).toBe(4);
    state.settings = { ...settings, judgeModel: { ...settings.judgeModel } };
    expect((yield* finish(task))?.note).toContain(entry.want);
    expect(calls).toBe(4);
    state.settings = { ...settings, judgeModel: { ...settings.judgeModel, model: "changed" } };
    expect((yield* finish(task))?.note).toBe("");
    expect(calls).toBe(6);
    state.settings = settings;
    state.entries = [{ ...entry, version: 2, want: "准确" }];
    expect((yield* finish(task))?.note).toBe("");
    expect(calls).toBe(8);
    state.entries = [entry];
    yield* backfillQuestions(state.db, () =>
      Effect.succeed(JSON.stringify({ questions: [{ id: entry.id, question: "在做按钮吗？" }] })),
    );
    expect((yield* finish(task))?.note).toBe("");
    expect(calls).toBe(12);
    Deferred.doneUnsafe(state.stop, Effect.void);
    expect(yield* finish(task)).toBeNull();
    expect(calls).toBe(12);
  }).pipe(Effect.provide(services)),
);

it.effect("reuses entry words until the entries are refreshed or recall is disabled", () =>
  Effect.gen(function* () {
    const { state, entry } = yield* recallFixture;
    const root = "test-recall-word-cache";
    Recall.activate(root, state);
    yield* Effect.addFinalizer(() => Effect.sync(() => Recall.deactivate(root)));
    using segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    const score = (query: string) => Recall.rank(state.entries, query)[0]!.score;
    expect(score(entry.recallWhen)).toBeGreaterThan(0);
    expect(score(entry.recallWhen)).toBeGreaterThan(0);
    expect(
      segment.mock.calls.filter(([text]) => text === [entry.title, entry.recallWhen].join(" ")),
    ).toHaveLength(1);
    yield* Store.change(state.db, {
      id: entry.id,
      expectedVersion: entry.version,
      fields: { ...fields, title: "kernel", recallWhen: "kernel" },
    });
    yield* Recall.refresh(root);
    expect(score(entry.recallWhen)).toBe(0);
    expect(score("kernel")).toBeGreaterThan(0);
    Recall.deactivate(root);
    expect(Recall.active(root)).toBeUndefined();
    expect(score("kernel")).toBeGreaterThan(0);
    expect(segment.mock.calls.filter(([text]) => text === "kernel kernel")).toHaveLength(2);
  }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect("matches distinct whole words from the preference in the turn recall window", () =>
  Effect.gen(function* () {
    const { entry, state, thread, run } = yield* recallFixture;
    const score = (text: string) => Recall.rank([entry], text)[0]!.score;
    expect(score("请重新设计按钮")).toBeGreaterThan(0);
    expect(score("按钮，按钮")).toBe(0);
    expect(score("重置标签")).toBe(0);
    const english = { ...entry, title: "Figma", recallWhen: "Figma" };
    expect(Recall.rank([english], "figmatic review")[0]!.score).toBe(0);
    expect(Recall.rank([english], "FIGMA review")[0]!.score).toBeGreaterThan(0);
    const oneWord = { ...entry, title: "按钮", recallWhen: "按钮" };
    expect(Recall.rank([oneWord], "按钮")[0]!.score).toBeGreaterThan(0);
    expect(Recall.rank([oneWord], "请做流程图")[0]!.score).toBe(0);
    expect(Recall.rank([oneWord], "uiCopy")[0]!.score).toBe(0);

    const turnWithWordsAt = (offset: number) =>
      Recall.forTurn(
        { ...state, settings: DEFAULT_SERVER_SETTINGS },
        thread,
        run,
        "。".repeat(offset) + entry.recallWhen,
      );
    expect((yield* turnWithWordsAt(2000 - entry.recallWhen.length))?.note).toContain(entry.want);
    expect((yield* turnWithWordsAt(5600))?.note).toContain(entry.want);
  }).pipe(Effect.provide(services)),
);

it.effect.each(["Figma Review", "界面排版"])(
  "finds %s beyond 2000 characters during recall and tool search",
  (suffix) =>
    Effect.gen(function* () {
      const { entry, state, thread, run } = yield* recallFixture;
      const root = (yield* Config.ServerConfig).stateDir;
      const design = {
        ...entry,
        title: "Figma 界面",
        recallWhen: "Review 排版",
        exception: "原样引用",
      };
      const local = {
        ...state,
        entries: [{ ...design, id: "legacy", scene: null }, design],
        settings: DEFAULT_SERVER_SETTINGS,
      };
      Recall.activate(root, local);
      yield* Effect.addFinalizer(() => Effect.sync(() => Recall.deactivate(root)));
      const query = "前言。".repeat(700) + " " + suffix;
      expect((yield* Recall.forTurn(local, thread, run, query))?.note).toContain(design.exception);
      const toolkit = yield* TasteToolkit.pipe(
        Effect.provide(Access.HandlersLayer.layer(TasteHandlers.layer)),
      );
      const search = (input: { query?: string; scene?: "uiCopy" | "code" }) =>
        toolkit.handle("taste_memory_search", input).pipe(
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
      for (const input of [{ query }, {}, { scene: "uiCopy" as const }]) {
        expect((yield* search(input)).at(-1)?.result).toMatchObject({
          entries: [{ id: design.id, exception: design.exception }],
        });
      }
      expect((yield* search({ scene: "code" })).at(-1)?.result).toEqual({ entries: [] });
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
      scene: "code",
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
    );
    expect(selection?.note).toBe("");
    yield* selection!.accepted;
    expect((yield* Store.get(state.db, conflict.id))?.weeklyHits).toEqual([]);
  }).pipe(Effect.provide(services)),
);

it.effect.each([6_000, 8_000])("records the actual judge wait and delivery after %i ms", (wait) =>
  Effect.gen(function* () {
    const { entry, state, thread, run } = yield* recallFixture;
    yield* backfillQuestions(state.db, () =>
      Effect.succeed(JSON.stringify({ questions: [{ id: entry.id, question: "设计按钮？" }] })),
    );
    const began = yield* Deferred.make<void>();
    const replies: PromiseWithResolvers<void>[] = [];
    const signals: AbortSignal[] = [];
    const mock: typeof fetch = async (url, init) => {
      const body = (await new Request(url, init).json()) as { questions: Record<string, unknown> };
      const signal = init!.signal!;
      signals.push(signal);
      const response = Promise.withResolvers<void>();
      replies.push(response);
      signal.addEventListener("abort", () => response.reject(new Error("aborted")), { once: true });
      if (signals.length === 4) Deferred.doneUnsafe(began, Effect.void);
      await response.promise;
      return Response.json({
        answers: Object.fromEntries(
          Object.keys(body.questions).map((id) => [id, { type: "noul", noul: 1 }]),
        ),
      });
    };
    const pending = yield* Recall.forTurn(state, thread, run, entry.recallWhen).pipe(
      Effect.provideService(FetchHttpClient.Fetch, mock),
      Effect.forkChild,
    );
    yield* Deferred.await(began);
    yield* TestClock.adjust(wait);
    const timedOut = wait === 8_000;
    if (!timedOut) for (const response of replies) response.resolve();
    const selection = yield* Fiber.join(pending);
    expect(signals.filter((s) => s.aborted)).toHaveLength(timedOut ? 4 : 0);
    if (timedOut) expect(selection?.note).toBe("");
    else expect(selection?.note).toContain(entry.want);
    yield* selection!.accepted;
    expect(yield* state.db`SELECT matched,selected,latency_ms FROM vibeboss_taste_runs`).toEqual([
      {
        matched: JSON.stringify(timedOut ? [] : [entry.id]),
        selected: JSON.stringify(timedOut ? [] : [entry.id]),
        latency_ms: wait,
      },
    ]);
    const [row] = yield* state.db<{
      selection_meta: string;
    }>`SELECT selection_meta FROM vibeboss_taste_runs`;
    expect(JSON.parse(row!.selection_meta)).toMatchObject({
      strategy: "judge",
      status: timedOut ? "timeout" : "selected",
      validJudgments: timedOut ? 0 : 4,
      sources: timedOut ? {} : { [entry.id]: ["original", "prepared"] },
      keywordHits: 1,
      selectedCount: timedOut ? 0 : 1,
      noteChars: selection!.note.length,
    });
    const weeks = (yield* Store.get(state.db, entry.id))?.weeklyHits;
    if (timedOut) expect(weeks).toEqual([]);
    else expect(weeks?.[0]).toMatchObject({ tasks: 1, injections: 1 });
  }).pipe(Effect.provide(services)),
);

it.effect.each(["all failed", "below threshold", "one succeeded", "split orders"] as const)(
  "uses only valid passing scores in dual order when %s",
  (outcome) =>
    Effect.gen(function* () {
      const { state, entry, thread, run } = yield* recallFixture;
      const other = yield* Store.create(state.db, {
        ...fields,
        scene: "ui",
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
        if (
          outcome === "all failed" ||
          (outcome === "one succeeded" && ids[0]?.startsWith("scene:"))
        ) {
          return new Response(null, { status: 503 });
        }
        return Response.json({
          answers: {
            "scene:uiCopy": { type: "noul", noul: 0 },
            "scene:ui": {
              type: "noul",
              noul: 0,
            },
            [`entry:${entry.id}`]: { type: "noul", noul: 1 },
            [`entry:${other.id}`]: {
              type: "noul",
              noul:
                outcome === "one succeeded" ||
                (outcome === "split orders" && ids[0]?.startsWith("scene:"))
                  ? 1
                  : 0.39,
            },
          },
        });
      };
      const selection = yield* Recall.forTurn(
        { ...state, entries: [entry, other], settings: { ...settings, tasteJudgeDualOrder: true } },
        thread,
        run,
        entry.recallWhen + " 字号 字重",
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, mock));
      expect(orders).toHaveLength(2);
      expect(orders[0]).toHaveLength(4);
      expect(orders[0]).toContain("scene:ui");
      expect(orders[0]).toEqual([...orders[1]!].reverse());
      const complete = outcome === "below threshold" || outcome === "split orders";
      expect(selection?.note.includes(entry.want)).toBe(complete);
      expect(selection?.note.includes(other.want)).toBe(outcome === "split orders");
      yield* selection!.accepted;
      expect((yield* Store.get(state.db, entry.id))?.weeklyHits[0]?.tasks ?? 0).toBe(
        complete ? 1 : 0,
      );
      const tasks = (yield* Store.get(state.db, other.id))?.weeklyHits[0]?.tasks ?? 0;
      expect(tasks).toBe(outcome === "split orders" ? 1 : 0);
    }).pipe(Effect.provide(services)),
);

it.effect.each(["both", "original", "prepared"] as const)(
  "applies only complete pairs with full context, regardless of category scores (%s)",
  (complete) =>
    Effect.gen(function* () {
      const { entry, state, thread, run } = yield* recallFixture;
      const second = yield* Store.create(state.db, {
        ...fields,
        title: "标题",
        want: "第二项",
        exception: "排除原样抄录",
      });
      yield* backfillQuestions(state.db, () =>
        Effect.succeed(
          JSON.stringify({
            questions: [
              { id: entry.id, question: "本轮是否在设计按钮？" },
              { id: second.id, question: "本轮是否在编辑标题，且排除原样抄录？" },
            ],
          }),
        ),
      );
      const text = "<project_memory>" + "全文".repeat(1400) + "</project_memory> 请修改";
      const context = {
        previousUser: "设计标题",
        previousAssistant: "这是前一版",
        delegatedTasks: [],
        currentEvent: "user",
      };
      const packets: { state: string; questions: Record<string, { instructions: string }> }[] = [];
      const mock: typeof fetch = async (url, init) => {
        const body = (await new Request(url, init).json()) as (typeof packets)[number];
        packets.push(body);
        const ids = Object.keys(body.questions);
        const original = ids.includes("scene:uiCopy");
        const forward = original ? ids[0] === "scene:uiCopy" : ids[0] === "entry:" + entry.id;
        if (!forward && complete === (original ? "prepared" : "original"))
          return new Response(null, { status: 503 });
        return Response.json({
          answers: Object.fromEntries(
            ids.map((id) => {
              const score =
                original && id === "entry:" + entry.id
                  ? forward
                    ? 0.7
                    : 0.1
                  : !original && id === "entry:" + second.id
                    ? 0.6
                    : 0;
              return [id, { type: "noul", noul: score }];
            }),
          ),
        });
      };
      const sel = yield* Recall.forTurn(
        { ...state, entries: [entry, second] },
        thread,
        run,
        text,
        Effect.succeed(context),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, mock));
      expect(packets).toHaveLength(4);
      for (const packet of packets)
        expect(JSON.parse(packet.state)).toEqual({ ...context, currentMessage: text });
      const v4 = packets.filter((p) => !("scene:uiCopy" in p.questions));
      expect(Object.keys(v4[0]!.questions)).toEqual(Object.keys(v4[1]!.questions).reverse());
      expect(v4[0]!.questions["entry:" + second.id]?.instructions).toContain("排除原样抄录");
      expect(sel?.note.includes(entry.want)).toBe(complete !== "prepared");
      expect(sel?.note.includes("例外：排除原样抄录")).toBe(complete !== "original");
      yield* sel!.accepted;
      const [row] = yield* state.db<{
        selection_meta: string;
      }>`SELECT selection_meta FROM vibeboss_taste_runs`;
      expect(row!.selection_meta).not.toContain("这是前一版");
      expect(JSON.parse(row!.selection_meta).validJudgments).toBe(complete === "both" ? 4 : 2);
    }).pipe(Effect.provide(services)),
);

it.effect("uses prepared questions outside the first eighty and excludes stale questions", () =>
  Effect.gen(function* () {
    const { entry, state, thread, run } = yield* recallFixture;
    yield* backfillQuestions(state.db, () =>
      Effect.succeed(JSON.stringify({ questions: [{ id: entry.id, question: "编辑标题？" }] })),
    );
    const others = Array.from({ length: 80 }, (_, i) => ({
      ...entry,
      id: "earlier-" + i,
      want: "其他",
    }));
    const query = fields.recallWhen;
    const candidate = { ...entry, title: "标题", recallWhen: "标题" };
    const batches: string[][] = [];
    const mock: typeof fetch = async (url, init) => {
      const body = (await new Request(url, init).json()) as { questions: Record<string, unknown> };
      const keys = Object.keys(body.questions);
      batches.push(keys);
      return Response.json({
        answers: Object.fromEntries(
          keys.map((id) => [id, { type: "noul", noul: id === "entry:" + entry.id ? 1 : 0 }]),
        ),
      });
    };
    const select = (version: number) =>
      Recall.forTurn(
        { ...state, entries: [...others, { ...candidate, version }] },
        thread,
        run,
        query,
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, mock));
    expect((yield* select(entry.version))?.note).toContain(entry.want);
    expect(batches.map((keys) => keys.length).sort()).toEqual([1, 1, 81, 81]);
    expect((yield* select(entry.version + 1))?.note).toBe("");
    expect(batches).toHaveLength(6);
  }).pipe(Effect.provide(services)),
);

it.effect("does not send credentials from task history to the external judge", () =>
  Effect.gen(function* () {
    const { state, thread, run } = yield* recallFixture;
    const send = vi.fn<typeof fetch>();
    const result = yield* Recall.forTurn(
      state,
      thread,
      run,
      fields.recallWhen,
      Effect.succeed({
        currentEvent: "user",
        previousAssistant: null,
        previousUser: '{"api_key":"testing12345"}',
        delegatedTasks: [],
      }),
    ).pipe(Effect.provideService(FetchHttpClient.Fetch, send));
    expect(send).not.toHaveBeenCalled();
    expect(result?.note).toBe("");
    yield* result!.accepted;
    const [row] = yield* state.db<{
      selection_meta: string;
    }>`SELECT selection_meta FROM vibeboss_taste_runs`;
    expect(row!.selection_meta).toContain("sensitive");
    expect(row!.selection_meta).not.toContain("testing12345");
  }).pipe(Effect.provide(services)),
);

it.effect("deduplicates confirmed sends only in their receiving context and version", () =>
  Effect.gen(function* () {
    const { state, entry, thread } = yield* recallFixture;
    const destination = {
      providerThreadId: "provider",
      nativeThreadId: "native",
      compactionId: null,
      resetRunId: null,
    };
    const pick = (
      run: string,
      change: Partial<NonNullable<TurnContext["target"]>> = {},
      priorAttempts: Record<string, string> = { one: "a-one" },
      version = 1,
    ) =>
      Recall.forTurn(
        { ...state, settings: DEFAULT_SERVER_SETTINGS, entries: [{ ...entry, version }] },
        thread,
        RunId.make(run),
        fields.recallWhen,
        Effect.succeed({
          previousUser: null,
          previousAssistant: null,
          delegatedTasks: [],
          currentEvent: "user",
          target: { ...destination, attemptId: "a-" + run, ...change },
          priorAttempts,
        }),
      );
    const first = yield* pick("one");
    expect((yield* pick("two"))?.note).toContain(entry.want);
    yield* first!.accepted;
    const same = yield* pick("two");
    expect(same?.note).toBe("");
    yield* same!.accepted;
    const [row] = yield* state.db<{
      selected: string;
      matched: string;
      selection_meta: string;
    }>`SELECT selected,matched,selection_meta FROM vibeboss_taste_runs WHERE run_id='two'`;
    expect(row).toMatchObject({ selected: "[]", matched: JSON.stringify([entry.id]) });
    expect(JSON.parse(row!.selection_meta).present).toEqual([entry.id]);
    expect((yield* Store.get(state.db, entry.id))?.weeklyHits[0]).toMatchObject({
      tasks: 2,
      injections: 1,
    });
    for (const change of [
      { compactionId: "new" },
      { resetRunId: "reset" },
      { nativeThreadId: "recovered" },
      { nativeThreadId: null },
      { providerThreadId: "new" },
    ]) {
      expect((yield* pick("three", change))?.note).toContain(entry.want);
    }
    expect((yield* pick("three", {}, { one: "another-attempt" }))?.note).toContain(entry.want);
    expect((yield* pick("three", {}, undefined, 2))?.note).toContain(entry.want);
    yield* first!.dropped;
    expect((yield* pick("three", {}, { one: "a-one", two: "a-two" }))?.note).toContain(entry.want);
  }).pipe(Effect.provide(services)),
);

it.effect(
  "keeps whole memory blocks within the remaining space and records only what was sent",
  () =>
    Effect.gen(function* () {
      const { state, entry, thread, run } = yield* recallFixture;
      const preferences = { ...state, settings: DEFAULT_SERVER_SETTINGS };
      const select = (remainingChars: number) =>
        Recall.forTurn(preferences, thread, run, fields.recallWhen, undefined, { remainingChars });
      const taste = (yield* select(2000))!;
      expect(taste.note).toContain(entry.want);
      let allowed = true;
      const receipts = new Set<string>();
      const points = {
        current: () => allowed,
        note: "## 知识点\n- 取消率。例外见合同附件。（来源 A）",
        accepted: Effect.sync(() => {
          receipts.add("point");
        }),
        dropped: Effect.sync(() => {
          receipts.delete("point");
        }),
      } satisfies TurnMemory.Selection;
      const limit = taste.note.length + 2 + points.note.length;
      const exact = TurnMemory.budget(limit);
      const joined = exact.finalize(taste, points)!;
      expect(joined.note).toBe(taste.note + "\n\n" + points.note);
      expect(receipts.size).toBe(0);
      expect(yield* state.db`SELECT selected FROM vibeboss_taste_runs`).toEqual([]);
      yield* joined.accepted;
      expect(receipts.has("point")).toBe(true);
      expect(yield* state.db`SELECT selected FROM vibeboss_taste_runs`).toEqual([
        { selected: JSON.stringify([entry.id]) },
      ]);
      allowed = false;
      // The old send still owns both rollbacks even after a toggle.
      yield* joined.dropped;
      expect(receipts.size).toBe(0);
      expect(yield* state.db`SELECT selected FROM vibeboss_taste_runs`).toEqual([]);
      expect(exact.finalize(taste, points)?.note).toBe(taste.note);
      allowed = true;
      const smaller = TurnMemory.budget(limit - 1);
      const retry = smaller.finalize(yield* select(limit - 1), points)!;
      expect(retry.note).toBe(taste.note);
      yield* retry.accepted;
      expect(receipts.size).toBe(0);
      const noRoom = yield* select(taste.note.length - 1);
      expect(noRoom?.note).toBe("");
      expect(smaller.finalize(noRoom, points)?.note).toBe(points.note);
      const full = TurnMemory.budget();
      expect(full.knowledge("甲".repeat(2000))).toBe(1598);
      expect(full.finalize(null, { ...points, note: "乙".repeat(1601) })).toBeNull();
      yield* Deferred.succeed(state.stop, undefined);
      const knowledgeOnly = full.finalize(taste, points)!;
      expect(knowledgeOnly.note).toBe(points.note);
      yield* knowledgeOnly.accepted;
      expect(receipts.has("point")).toBe(true);
      yield* knowledgeOnly.dropped;
      expect(yield* state.db`SELECT selected FROM vibeboss_taste_runs`).toEqual([
        { selected: JSON.stringify([entry.id]) },
      ]);
    }).pipe(Effect.provide(services)),
);

it.effect("retains the send budget and delivers the fitting entry when history fails", () =>
  Effect.gen(function* () {
    const { state, entry, thread, run } = yield* recallFixture;
    const large = yield* Store.create(state.db, { ...fields, want: "甲".repeat(300) });
    const preferences = { ...state, settings: DEFAULT_SERVER_SETTINGS, entries: [entry, large] };
    const failed = Effect.fail(new ProjectionStoreReadError({ threadId: thread }));
    const select = (remainingChars: number) =>
      Recall.forTurn(preferences, thread, run, fields.recallWhen, failed, { remainingChars });
    const expected = packPicks([{ entry }], new Set()).note;
    const points = {
      note: "知识点（来源甲）",
      current: () => true,
      accepted: Effect.void,
      dropped: Effect.void,
    };
    const limit = expected.length + 2 + points.note.length;
    const taste = yield* select(limit);
    const joined = TurnMemory.budget(limit).finalize(taste, points)!;
    expect(joined.note).toBe(expected + "\n\n" + points.note);
    yield* joined.accepted;
    expect(yield* state.db`SELECT selected FROM vibeboss_taste_runs`).toEqual([
      { selected: JSON.stringify([entry.id]) },
    ]);
    expect((yield* select(0))?.note).toBe("");
  }).pipe(Effect.provide(services)),
);

it.effect("limits keyword seeds to five and skips a whole oversized entry before the next", () =>
  Effect.gen(function* () {
    const { state, entry, thread, run } = yield* recallFixture;
    const entries = Array.from({ length: 7 }, (_, i) => ({
      ...entry,
      id: "index-" + i,
      want: "item-" + i,
    }));
    entries[0]!.want = "甲".repeat(2000);
    const selected = yield* Recall.forTurn(
      { ...state, settings: DEFAULT_SERVER_SETTINGS, entries },
      thread,
      run,
      fields.recallWhen,
    );
    expect(selected?.note).not.toContain("甲");
    expect(selected?.note).toContain("item-1");
    expect(selected?.note).not.toContain("item-5");
    expect(selected!.note.length).toBeLessThanOrEqual(2000);
    yield* selected!.accepted;
    const [row] = yield* state.db<{
      matched: string;
      selected: string;
      selection_meta: string;
    }>`SELECT matched,selected,selection_meta FROM vibeboss_taste_runs`;
    expect(JSON.parse(row!.matched)).toHaveLength(5);
    expect(JSON.parse(row!.selected)).toHaveLength(4);
    expect(JSON.parse(row!.selection_meta).overBudget).toEqual(["index-0"]);
  }).pipe(Effect.provide(services)),
);

it.effect(
  "keeps both direct instructions but only the best scoring optional reminder per subject",
  () =>
    Effect.gen(function* () {
      const { entry } = yield* recallFixture;
      const a = { ...entry, id: "a", want: "显示来源", avoid: "隐藏来源" };
      const b = { ...entry, id: "b", want: a.avoid, avoid: a.want };
      const both = [{ entry: a }, { entry: b }];
      const { note, selected } = packPicks(both, new Set());
      expect(selected).toEqual(["a", "b"]);
      expect(note).toContain("以下是用户过去的偏好；本轮用户明确要求与之不同时，以本轮要求为准。");
      expect(packPicks(both, new Set(), note.length - 1).selected).toEqual(["a"]);
      expect(supplements(both, [], (e) => (e.id === "b" ? 0.3 : 0.2))).toEqual([{ entry: b }]);
      expect(supplements([{ entry: b }], [a], () => 1)).toEqual([]);
    }).pipe(Effect.provide(services)),
);

const linkedFixture = Effect.gen(function* () {
  const { state, entry, thread } = yield* recallFixture;
  const make = (name: string, exception?: string) =>
    Store.create(state.db, {
      scene: "doc",
      title: name,
      recallWhen: name,
      want: "显示" + name,
      avoid: "隐藏" + name,
      ...(exception ? { exception } : {}),
    });
  const peer = yield* make("来源");
  const third = yield* make("日期");
  const conditional = yield* make("单位", "原样引用");
  const link = (a: string, b: string, connected = true) =>
    Links.setRelation(state.db, {
      id: a,
      relatedId: b,
      expectedVersion: 1,
      expectedRelatedVersion: 1,
      connected,
    });
  yield* link(peer.id, third.id);
  yield* link(conditional.id, entry.id);
  const local = { ...state, entries: [entry, peer, third, conditional] };
  return { local, entry, thread, peer, third, conditional, link };
});

it.effect("keeps saved relations but sends only independent keyword hits by default", () =>
  Effect.gen(function* () {
    const { local, entry, thread, peer, third, link } = yield* linkedFixture;
    yield* link(entry.id, peer.id);
    const state = { ...local, settings: { ...DEFAULT_SERVER_SETTINGS, tasteMemoryEnabled: true } };
    const pick = (text: string) => Recall.forTurn(state, thread, RunId.make("off"), text);
    const direct = (yield* pick(entry.recallWhen))!;
    expect(direct.note).toContain(entry.want);
    expect(direct.note).not.toContain(peer.want);
    expect(direct.recheck).toBeNull();
    yield* direct.accepted;
    const [row] = yield* local.db<{
      matched: string;
      selected: string;
      selection_meta: string;
    }>`SELECT matched,selected,selection_meta FROM vibeboss_taste_runs`;
    expect(JSON.parse(row!.matched)).toEqual([entry.id]);
    expect(JSON.parse(row!.selected)).toEqual([entry.id]);
    expect(JSON.parse(row!.selection_meta).sources).toEqual({ [entry.id]: ["keyword"] });
    const both = (yield* pick(entry.recallWhen + "，" + peer.recallWhen))!;
    expect(both.note).toContain(entry.want);
    expect(both.note).toContain(peer.want);
    expect(both.note).not.toContain(third.want);
    const { relations } = yield* Links.detail(local.db, peer.id, true);
    expect(relations.map((r) => r.id).sort()).toEqual([entry.id, third.id].sort());
    state.settings.tasteRelationRecallEnabled = true;
    const enabled = (yield* pick(entry.recallWhen))!;
    expect(enabled.note).toContain(peer.want);
    state.settings.tasteRelationRecallEnabled = false;
    expect(enabled.current()).toBe(false);
    const rechecked = yield* enabled.recheck!;
    expect(rechecked?.note).toContain(entry.want);
    expect(rechecked?.note).not.toContain(peer.want);
    expect(rechecked?.current()).toBe(true);
  }).pipe(Effect.provide(services)),
);

it.effect(
  "uses a present keyword hit as a seed, sends one peer once and never follows an indirect edge",
  () =>
    Effect.gen(function* () {
      const { local, entry, thread, peer, third, conditional, link } = yield* linkedFixture;
      const run = (
        name: string,
        priorAttempts: Record<string, string> = {},
        text = entry.recallWhen,
      ) =>
        Recall.forTurn(
          { ...local, settings: { ...DEFAULT_SERVER_SETTINGS, tasteRelationRecallEnabled: true } },
          thread,
          RunId.make(name),
          text,
          Effect.succeed({
            previousUser: null,
            previousAssistant: null,
            delegatedTasks: [],
            currentEvent: "user",
            priorAttempts,
            target: {
              providerThreadId: "pt",
              nativeThreadId: "native",
              attemptId: name,
              resetRunId: null,
              compactionId: null,
            },
          }),
        );
      const opposite = yield* Store.create(local.db, {
        ...fields,
        title: "局部特例",
        recallWhen: "指定范围",
        want: entry.avoid,
        avoid: entry.want,
      });
      local.entries.push(opposite);
      yield* link(entry.id, opposite.id);
      const first = yield* run("first");
      expect(first?.note).toContain(entry.want);
      expect(first?.note).not.toContain(opposite.title);
      expect(first?.note).not.toContain(conditional.want);
      yield* first!.accepted;
      yield* link(peer.id, entry.id);
      const second = yield* run("second", { first: "first" });
      expect(second?.note).not.toContain(entry.want);
      expect(second?.note).toContain(peer.want);
      expect(second?.note).not.toContain(third.want);
      yield* second!.accepted;
      const [row] = yield* local.db<{
        selection_meta: string;
        selected: string;
      }>`SELECT selection_meta,selected FROM vibeboss_taste_runs WHERE run_id='second'`;
      expect(JSON.parse(row!.selected)).toEqual([peer.id]);
      expect(JSON.parse(row!.selection_meta)).toMatchObject({
        present: [entry.id],
        sources: { [peer.id]: ["related:" + entry.id] },
      });
      expect((yield* run("third", { first: "first", second: "second" }))?.note).toBe("");
      const reverse = yield* run("reverse", {}, peer.recallWhen);
      expect(reverse?.note).toContain(entry.want);
      expect(reverse?.note).toContain(third.want);
      expect(
        (yield* run("opposite", {}, entry.recallWhen + "，这次不要" + peer.want))?.note,
      ).not.toContain(peer.want);
      yield* link(entry.id, peer.id, false);
      expect((yield* run("disconnected"))?.note).not.toContain(peer.want);
    }).pipe(Effect.provide(services)),
);

it.effect(
  "shares four judge calls with related vetoes and rereads blocked, stale and retired peers",
  () =>
    Effect.gen(function* () {
      const { local, entry, thread, peer, third, conditional, link } = yield* linkedFixture;
      yield* link(entry.id, peer.id);
      yield* backfillQuestions(local.db, () =>
        Effect.succeed(
          JSON.stringify({
            questions: local.entries.map((e) => ({ id: e.id, question: "本轮涉及此项吗？" })),
          }),
        ),
      );
      const run = Effect.fn(function* (mode: "pass" | "veto" | "lost" | "both" | "unlink") {
        let calls = 0;
        const entered = yield* Deferred.make<void>();
        const release = Promise.withResolvers<void>();
        const mock: typeof fetch = async (url, init) => {
          const { questions } = (await new Request(url, init).json()) as {
            questions: Record<string, unknown>;
          };
          calls++;
          const original = "scene:doc" in questions;
          if (!original && mode === "lost") return new Response(null, { status: 503 });
          if (!original && mode === "unlink") {
            Deferred.doneUnsafe(entered, Effect.void);
            await release.promise;
          }
          return Response.json({
            answers: Object.fromEntries(
              Object.keys(questions).map((id) => [
                id,
                {
                  type: "noul",
                  noul:
                    id === "entry:" + entry.id ||
                    (mode === "both" && id === "entry:" + peer.id) ||
                    (mode === "veto" && id === "relatedConflict:" + peer.id)
                      ? 1
                      : 0,
                },
              ]),
            ),
          });
        };
        const pending = yield* Recall.forTurn(local, thread, RunId.make(mode), "做份新说明").pipe(
          Effect.provideService(FetchHttpClient.Fetch, mock),
          Effect.forkChild,
        );
        if (mode === "unlink") {
          yield* Deferred.await(entered);
          yield* link(entry.id, peer.id, false);
          release.resolve();
        }
        const sel = yield* Fiber.join(pending);
        expect(calls).toBe(4);
        expect(sel?.note).toContain(entry.want);
        expect(sel?.note).not.toContain(conditional.want);
        return sel!.note;
      });
      expect(yield* run("pass")).not.toContain(peer.want);
      const direct = yield* run("both");
      expect(direct).toContain(peer.want);
      expect(direct).not.toContain(third.want);
      local.settings = { ...local.settings, tasteRelationRecallEnabled: true };
      const once = yield* run("pass");
      expect(once).toContain(peer.want);
      expect(once).not.toContain(third.want);
      expect(yield* run("veto")).not.toContain(peer.want);
      expect(yield* run("lost")).not.toContain(peer.want);
      const both = yield* run("both");
      expect(both.split(peer.want)).toHaveLength(2);
      expect(both).toContain(third.want);
      expect(yield* run("unlink")).not.toContain(peer.want);
      yield* link(entry.id, peer.id);
      yield* local.db`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.version',2) WHERE id=${peer.id}`;
      expect(yield* run("pass")).not.toContain(peer.want);
      yield* local.db`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.version',1,'$.supersededBy','other') WHERE id=${peer.id}`;
      expect(yield* run("pass")).not.toContain(peer.want);
    }).pipe(Effect.provide(services)),
);

it.effect(
  "keeps direct and assigned design hits ahead of relations, without expanding overflow or design alone",
  () =>
    Effect.gen(function* () {
      const { entry, peer, third, conditional } = yield* linkedFixture;
      const picks = [
        { entry, sources: ["original"] },
        { entry: peer, sources: ["designMember"] },
      ];
      const budget = packPicks(picks, new Set()).note.length;
      const edges = new Map([
        [entry.id, [third]],
        [peer.id, [conditional]],
      ]);
      const packed = packWithRelations(picks, edges, new Set(), new Map(), () => true, budget);
      expect(packed.selected).toEqual([entry.id, peer.id]);
      expect(packed.overBudget).toEqual([third.id]);
      const huge = { ...entry, want: "字".repeat(2000) };
      const short = packWithRelations(
        [{ entry: huge, sources: ["prepared"] }, picks[1]!],
        edges,
        new Set(),
        new Map(),
        () => true,
      );
      expect(short.selected).toEqual([peer.id]);
      expect(short.overBudget).toEqual([entry.id]);
      const overlap = packWithRelations(
        [
          { entry, sources: ["original"] },
          { entry: peer, sources: ["prepared"] },
        ],
        new Map([
          [entry.id, [third]],
          [peer.id, [third]],
        ]),
        new Set(),
        new Map(),
        () => true,
      );
      expect(overlap.selected).toEqual([entry.id, peer.id, third.id]);
    }).pipe(Effect.provide(services)),
);

it.effect("does not flag a deduplicated week as a selection failure", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-18T04:00:00Z"));
    const { state, entry, thread, run } = yield* recallFixture;
    const local = { ...state, settings: DEFAULT_SERVER_SETTINGS };
    const context = {
      previousUser: null,
      previousAssistant: null,
      delegatedTasks: [],
      currentEvent: "user",
      target: {
        providerThreadId: "provider",
        nativeThreadId: "native",
        compactionId: null,
        resetRunId: null,
        attemptId: "first",
      },
    };
    const first = yield* Recall.forTurn(
      local,
      thread,
      run,
      fields.recallWhen,
      Effect.succeed(context),
    );
    yield* first!.accepted;
    yield* TestClock.setTime(Date.parse("2026-11-25T04:00:00Z"));
    const next = yield* Recall.forTurn(
      local,
      thread,
      RunId.make("next"),
      fields.recallWhen,
      Effect.succeed({
        ...context,
        target: { ...context.target, attemptId: "next" },
        priorAttempts: { [run]: "first" },
      }),
    );
    expect(next?.note).toBe("");
    yield* next!.accepted;
    yield* TestClock.setTime(Date.parse("2026-12-01T04:00:00Z"));
    yield* settle(state.db);
    const current = yield* Store.get(state.db, entry.id);
    expect(current?.weeklyHits[1]).toMatchObject({ tasks: 1, injections: 0 });
    expect(current?.selectionProblem).toBe(false);
    expect(current?.status).toBe("ok");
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
    const observed = { id: e.id, version: e.version, tasks: 4, in_context: 4 };
    const noCorrections = {
      ...a,
      weeklyHits: [{ week: "2026-11-23", tasks: 4, corrections: 0, injections: 0 }],
    };
    expect(assess(noCorrections, "2026-11-30", a.createdAt, observed)).toBe("ok");
    expect(assess(noCorrections, "2026-11-30", a.createdAt, { ...observed, in_context: 0 })).toBe(
      "selection",
    );
    expect(assess(noCorrections, "2026-11-30", a.createdAt, { ...observed, tasks: 3 })).toBe(
      "watch",
    );
    expect(assess(a, "2026-11-30", a.createdAt, observed)).toBe("watch");
    expect(assess({ ...a, revisions: 2 }, "2026-11-30")).toBe("watch");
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

const extractionServices = Layer.mergeAll(
  services,
  Layer.mock(Providers.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
  Config.layerTest(process.cwd(), { prefix: "taste-extract-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  ),
);
const extractionFixture = Effect.gen(function* () {
  yield* migration;
  const db = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;
  const root = (yield* Config.ServerConfig).stateDir;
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
  return { db, row };
});

const epoch = "1970-01-01T00:00:00.000Z";
const projection = Effect.gen(function* () {
  const { db, row } = yield* extractionFixture;
  const root = (yield* Config.ServerConfig).stateDir;
  yield* db`CREATE TABLE orchestration_v2_projection_messages (message_id TEXT, thread_id TEXT, run_id TEXT, role TEXT, created_at TEXT, payload_json TEXT)`;
  yield* db`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, title TEXT, deleted_at TEXT, payload_json TEXT,project_id TEXT)`;
  yield* db`CREATE TABLE orchestration_v2_projection_runs (run_id TEXT, status TEXT,payload_json TEXT,completed_at TEXT)`;
  yield* db`INSERT INTO orchestration_v2_projection_threads(thread_id,title,payload_json,project_id) VALUES ('team','Team','{}','p')`;
  yield* db`INSERT INTO orchestration_v2_projection_runs VALUES ('run','completed','{"rootNodeId":"root"}',${epoch})`;
  yield* db`INSERT INTO vibeboss_taste_state VALUES (1,${epoch},1)`;
  const add = (id: string, text = row.text, at = epoch) =>
    db`INSERT INTO orchestration_v2_projection_messages VALUES (${id},'team','run','user',${at},${JSON.stringify({ text, createdBy: "user" })})`;
  return {
    db,
    row,
    root,
    add,
    seen: db`SELECT message_id FROM vibeboss_taste_messages ORDER BY message_id`,
  };
});
const workerServices = Layer.mergeAll(
  extractionServices,
  SettingsService.layerTest({ tasteMemoryEnabled: true }),
  Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
);
type Packet = { messages: { n: number; user: string; previous: string | null }[] };
const packet = (prompt: string) => JSON.parse(prompt.split("\n")[1]!) as Packet;
const emptyBatch = '{"results":[]}';
const unavailable = new VibeBossError({ detail: "No credit" });

it.effect("batches three messages on the ten-minute timer without another completion", () =>
  Effect.gen(function* () {
    const { add, root, db } = yield* projection;
    for (const id of ["1", "2", "3"]) yield* add(id, "Message " + id);
    yield* db`UPDATE orchestration_v2_projection_runs SET completed_at='1970-01-01T01:00:00.000Z'`;
    const calls: Packet[] = [];
    const called = yield* Deferred.make<void>();
    yield* start().pipe(
      Effect.provide(
        Layer.mock(Generation.TextGeneration)({
          generateTranscriptionPostProcessing: ({ prompt }) =>
            Effect.gen(function* () {
              calls.push(packet(prompt));
              yield* Deferred.succeed(called, undefined);
              return { transcription: emptyBatch };
            }),
        }),
      ),
    );
    yield* TestClock.adjust("1 hour");
    yield* Recall.refresh(root);
    yield* TestClock.adjust("9 minutes");
    expect(calls).toHaveLength(0);
    yield* TestClock.adjust("1 minute");
    yield* Deferred.await(called);
    expect(calls.map((c) => c.messages.map((m) => m.user))).toEqual([
      ["Message 1", "Message 2", "Message 3"],
    ]);
  }).pipe(Effect.scoped, Effect.provide(workerServices)),
);

it.effect("drains 80 corrections as 60 and 20 without another waiting period", () =>
  Effect.gen(function* () {
    const { db, root, add, seen } = yield* projection;
    for (let i = 0; i < 80; i++) yield* add(String(i), "Message " + i);
    const sizes: number[] = [];
    const tick = makeRound(db, root, (prompt) =>
      Effect.sync(() => {
        sizes.push(packet(prompt).messages?.length ?? 1);
        return emptyBatch;
      }),
    );
    yield* TestClock.adjust("9 minutes");
    yield* tick(DEFAULT_SERVER_SETTINGS);
    expect(sizes).toEqual([]);
    yield* TestClock.adjust("1 minute");
    yield* tick(DEFAULT_SERVER_SETTINGS);
    expect(sizes).toEqual([60, 20]);
    expect(yield* seen).toHaveLength(80);
  }).pipe(Effect.provide(extractionServices)),
);

it.effect("counts previous text in the batch limit and sends an oversized message intact", () =>
  Effect.gen(function* () {
    const { db, row } = yield* extractionFixture;
    const users = ["a".repeat(59_999), "b", "c".repeat(60_001) + "仅限本次", "d"];
    const sent: Packet["messages"][] = [];
    yield* extract(
      db,
      DEFAULT_SERVER_SETTINGS,
      (prompt) =>
        Effect.sync(() => {
          sent.push(packet(prompt).messages);
          return emptyBatch;
        }),
      users.map((text, i) => ({
        ...row,
        text,
        message_id: String(i),
        previous: i === 0 ? "a" : null,
      })),
    );
    expect(sent.map((batch) => batch.map(({ user }) => user))).toEqual(users.map((user) => [user]));
    expect(sent[0]![0]).toMatchObject({ previous: "a", n: 1 });
  }).pipe(Effect.provide(extractionServices)),
);

it.effect("retries the entire stale catalog after ten minutes even for an empty answer", () =>
  Effect.gen(function* () {
    const { db, root, add, seen } = yield* projection;
    yield* add("one");
    yield* add("two");
    let calls = 0;
    const tick = makeRound(db, root, (prompt) =>
      Effect.gen(function* () {
        if (!prompt.includes('"messages":')) return yield* unavailable;
        if (++calls === 1) yield* Store.create(db, fields).pipe(Effect.orDie);
        else expect(prompt).toContain(fields.title);
        return emptyBatch;
      }),
    )(DEFAULT_SERVER_SETTINGS);
    yield* TestClock.adjust("10 minutes");
    yield* tick;
    yield* TestClock.adjust("9 minutes");
    yield* tick;
    expect(calls).toBe(1);
    expect(yield* seen).toEqual([]);
    yield* TestClock.adjust("1 minute");
    yield* tick;
    expect(calls).toBe(2);
    expect(yield* seen).toHaveLength(2);
  }).pipe(Effect.provide(extractionServices)),
);

it.effect("isolates rejected changes but rolls back the batch on database failure", () =>
  Effect.gen(function* () {
    const { db, root, row, add, seen } = yield* projection;
    const old = yield* Store.create(
      db,
      { ...fields, exception: "长".repeat(400) },
      { threadId: row.thread_id, threadTitle: row.title, at: epoch, quote: "原要求" },
    );
    yield* add("a", "第一条");
    yield* add("b", "再追加一个例外");
    yield* add("c", "第三条");
    const result = (n: number, title: string) => ({
      n,
      kind: "new",
      fields: { ...fields, title },
      quote: title,
      scriptable: null,
    });
    const answer = JSON.stringify({
      results: [
        result(1, "第一条"),
        { n: 2, kind: "merge", id: old.id, quote: "再追加一个例外", exception: "再追加一个例外" },
        result(3, "第三条"),
      ],
    });
    const tick = makeRound(db, root, (prompt) =>
      prompt.includes('"messages":') ? Effect.succeed(answer) : Effect.fail(unavailable),
    )(DEFAULT_SERVER_SETTINGS);
    yield* db`CREATE TRIGGER broken_outbox BEFORE INSERT ON vibeboss_memory_outbox
      WHEN (SELECT count(*) FROM vibeboss_memory_outbox)=1 BEGIN SELECT RAISE(ABORT,'write failed'); END`;
    yield* TestClock.adjust("10 minutes");
    yield* tick;
    expect(yield* seen).toEqual([]);
    expect(yield* Store.entries(db)).toEqual([old]);
    expect(yield* db`SELECT id FROM vibeboss_memory_proposals`).toEqual([]);
    expect(yield* db`SELECT id FROM vibeboss_memory_outbox`).toEqual([]);
    yield* db`DROP TRIGGER broken_outbox`;
    yield* TestClock.adjust("30 minutes");
    yield* tick;
    expect(yield* seen).toHaveLength(3);
    expect(yield* Store.get(db, old.id)).toEqual(old);
    expect(yield* Store.entries(db)).toHaveLength(3);
    expect(yield* db`SELECT id FROM vibeboss_memory_outbox`).toHaveLength(2);
  }).pipe(Effect.provide(extractionServices)),
);

const rejectScreen: typeof fetch = async () =>
  Response.json({ answers: { correction: { type: "noul", noul: 0.1 } } });
it.effect("marks screened and excluded messages once without calling the memory model", () =>
  Effect.gen(function* () {
    const { db, root, add, seen } = yield* projection;
    for (const [i, text] of [" ", "/help", "帮我梳理主控规则", "谢谢", "继续"].entries())
      yield* add(String(i), text);
    const { tracer, requests } = captureRequests();
    const screen = vi.fn(rejectScreen);
    const ask = vi.fn(() => Effect.succeed(emptyBatch));
    const tick = makeRound(
      db,
      root,
      ask,
    )(settings).pipe(
      Effect.provideService(FetchHttpClient.Fetch, screen),
      Effect.withTracer(tracer),
    );
    yield* TestClock.adjust("10 minutes");
    yield* tick;
    yield* TestClock.adjust("10 minutes");
    yield* tick;
    expect(screen).toHaveBeenCalledTimes(2);
    expect(requests().map((r) => r.remainingMs)).toEqual([8000, 8000]);
    expect(ask).not.toHaveBeenCalled();
    expect(yield* seen).toHaveLength(5);
  }).pipe(Effect.provide(extractionServices)),
);

it.effect(
  "retries young messages after the oldest was screened out and resets the backoff on success",
  () =>
    Effect.gen(function* () {
      const { db, root, add, seen } = yield* projection;
      yield* db`INSERT INTO orchestration_v2_projection_runs VALUES ('later','completed','{}','1970-01-01T00:09:00.000Z')`;
      yield* add("old", "继续");
      yield* add("young", "以后都要标单位", "1970-01-01T00:09:00.000Z");
      yield* db`UPDATE orchestration_v2_projection_messages SET run_id='later' WHERE message_id='young'`;
      const screen = vi.fn(rejectScreen);
      const calls: string[] = [];
      const tick = makeRound(db, root, (prompt) => {
        calls.push(prompt);
        if (calls.length === 1 || calls.length === 4) return Effect.fail(unavailable);
        return Effect.succeed(calls.length === 2 ? "{}" : emptyBatch);
      })(settings).pipe(Effect.provideService(FetchHttpClient.Fetch, screen));
      yield* TestClock.adjust("10 minutes");
      yield* tick;
      expect(yield* seen).toEqual([{ message_id: "old" }]);
      yield* add("new", "继续");
      yield* TestClock.adjust("29 minutes");
      for (let i = 0; i < 5; i++) yield* tick;
      expect(calls).toHaveLength(1);
      expect(screen).toHaveBeenCalledTimes(1);
      yield* TestClock.adjust("1 minute");
      yield* tick;
      expect(calls).toHaveLength(2);
      expect(screen).toHaveBeenCalledTimes(2);
      yield* TestClock.adjust("59 minutes");
      yield* tick;
      expect(calls).toHaveLength(2);
      yield* TestClock.adjust("1 minute");
      yield* tick;
      expect(calls).toHaveLength(3);
      expect(yield* seen).toHaveLength(3);
      yield* add("later", "以后保持单层展示");
      yield* db`UPDATE orchestration_v2_projection_runs SET completed_at='1970-01-01T01:40:00.000Z'`;
      yield* TestClock.adjust("9 minutes");
      yield* tick;
      expect(calls).toHaveLength(3);
      yield* TestClock.adjust("1 minute");
      yield* tick;
      yield* TestClock.adjust("30 minutes");
      yield* tick;
      expect(calls).toHaveLength(5);
      expect(yield* seen).toHaveLength(4);
    }).pipe(Effect.provide(extractionServices)),
);

it.effect.each(["classification", "questions", "links"] as const)(
  "stops at a failed %s request for six hours without pausing extraction",
  (kind) =>
    Effect.gen(function* () {
      const { db, root, add } = yield* projection;
      for (let i = 0; i < 2; i++) yield* Store.create(db, { ...fields, title: String(i) });
      if (kind === "classification") yield* db`UPDATE vibeboss_taste_entries SET scene_checked=0`;
      if (kind === "links")
        yield* db`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.judgment',json('{"entryVersion":1,"ruleVersion":1,"question":"Writing labels?"}'))`;
      const calls: string[] = [];
      const tick = makeRound(db, root, (prompt) => {
        if (prompt.includes('"messages":')) {
          calls.push("extract");
          return Effect.succeed(emptyBatch);
        }
        calls.push(
          prompt.startsWith(CLASSIFY)
            ? "classification"
            : prompt.startsWith(RELATED)
              ? "links"
              : "questions",
        );
        return Effect.fail(unavailable);
      })(DEFAULT_SERVER_SETTINGS);
      yield* TestClock.adjust("10 minutes");
      yield* tick;
      expect(calls).toEqual([kind]);
      yield* add("late");
      yield* TestClock.adjust("30 minutes");
      yield* tick;
      yield* TestClock.adjust("329 minutes");
      yield* tick;
      expect(calls).toEqual([kind, "extract"]);
      yield* TestClock.adjust("1 minute");
      yield* tick;
      expect(calls).toEqual([kind, "extract", kind]);
    }).pipe(Effect.provide(extractionServices)),
);
it.effect("adds both exceptions in message order and drops stale questions and links", () =>
  Effect.gen(function* () {
    const { db, root, row, add, seen } = yield* projection;
    const entry = yield* Store.create(db, fields, {
      threadId: row.thread_id,
      threadTitle: row.title,
      at: epoch,
      quote: "原要求",
    });
    const peer = yield* Store.create(db, { ...fields, title: "字号" });
    const exceptions = ["无障碍标签", "登录按钮"];
    for (const [i, text] of exceptions.entries()) yield* add(String(i), text + "除外");
    const tick = makeRound(db, root, (prompt) => {
      if (!prompt.includes('"messages":')) return Effect.fail(unavailable);
      return Effect.succeed(
        JSON.stringify({
          results: exceptions
            .map((exception, i) => ({
              n: i + 1,
              kind: "merge",
              id: entry.id,
              quote: exception + "除外",
              exception,
              question: "排除" + exception + "吗？",
              generalUi: false,
              related: [{ id: peer.id, reason: "字号" }],
            }))
            .reverse(),
        }),
      );
    })(DEFAULT_SERVER_SETTINGS);
    yield* TestClock.adjust("10 minutes");
    yield* tick;
    expect(yield* Store.get(db, entry.id)).toMatchObject({
      exception: "无障碍标签；登录按钮",
      version: 3,
      weeklyHits: [{ corrections: 2 }],
    });
    expect(
      yield* db`SELECT json_extract(body,'$.judgment') q,json_extract(body,'$.linksChecked') l FROM vibeboss_taste_entries WHERE id=${entry.id}`,
    ).toEqual([{ q: null, l: null }]);
    expect(yield* Links.connected(db, entry.id)).toEqual([]);
    expect(yield* db`SELECT id FROM vibeboss_memory_outbox`).toHaveLength(2);
    expect(yield* seen).toHaveLength(2);
  }).pipe(Effect.provide(extractionServices)),
);

it.effect("retries only malformed and duplicate numbers once, without losing good rows", () =>
  Effect.gen(function* () {
    const { db, root, add, seen } = yield* projection;
    for (const id of ["a", "b", "c", "d"]) yield* add(id, "按钮" + id);
    const calls: string[][] = [];
    const tick = makeRound(db, root, (prompt) => {
      const { messages } = packet(prompt);
      if (!messages) return Effect.succeed(emptyBatch);
      calls.push(messages.map((m) => m.user));
      const results = messages.flatMap(({ n, user }): object[] => {
        const good = {
          n,
          kind: "new",
          quote: user,
          scriptable: null,
          fields,
          question: "设计按钮吗？",
          related: [],
        };
        if (user === "按钮b") return [{ ...good, fields: undefined }];
        if (user === "按钮c") return [good, good];
        if (user === "按钮d") return [{ ...good, quote: "按钮a" }];
        return [good];
      });
      return Effect.succeed(JSON.stringify({ results: [{ n: 999, kind: "new" }, ...results] }));
    })(DEFAULT_SERVER_SETTINGS);
    yield* TestClock.adjust("10 minutes");
    yield* tick;
    expect(yield* seen).toEqual([{ message_id: "a" }, { message_id: "d" }]);
    expect(yield* Store.entries(db)).toHaveLength(1);
    yield* TestClock.adjust("10 minutes");
    yield* tick;
    expect(yield* seen).toHaveLength(4);
    yield* TestClock.adjust("10 minutes");
    yield* tick;
    expect(calls).toEqual([
      ["按钮a", "按钮b", "按钮c", "按钮d"],
      ["按钮b", "按钮c"],
    ]);
    expect(yield* db`SELECT id FROM vibeboss_memory_proposals`).toHaveLength(1);
  }).pipe(Effect.provide(extractionServices)),
);

it.effect(
  "caps backoff at six hours and never charges a transport failure as a malformed reply",
  () =>
    Effect.gen(function* () {
      const { db, root, add, seen } = yield* projection;
      yield* add("one");
      yield* Store.create(db, fields);
      const ask = vi.fn(() => Effect.fail(unavailable));
      const tick = makeRound(db, root, ask)(DEFAULT_SERVER_SETTINGS);
      yield* TestClock.adjust("10 minutes");
      yield* tick;
      let attempts = 1;
      for (const minutes of [30, 60, 120, 240, 360, 360]) {
        yield* TestClock.adjust((minutes - 1) * 60_000);
        yield* tick;
        expect(ask).toHaveBeenCalledTimes(attempts);
        yield* TestClock.adjust("1 minute");
        yield* tick;
        expect(ask).toHaveBeenCalledTimes(++attempts);
      }
      expect(yield* seen).toEqual([]);
    }).pipe(Effect.provide(extractionServices)),
);

it.effect("shrinks unreadable batches until the backlog with a bad 40th message is drained", () =>
  Effect.gen(function* () {
    const { db, root, add, seen } = yield* projection;
    for (let i = 1; i <= 90; i++) yield* add(String(i).padStart(2, "0"), i === 40 ? "bad" : "good");
    const sizes: number[] = [];
    let singles = 0;
    const tick = makeRound(db, root, (prompt) => {
      const { messages } = packet(prompt);
      sizes.push(messages.length);
      if (!messages.some((m) => m.user === "bad")) return Effect.succeed(emptyBatch);
      if (messages.length === 1 && ++singles === 2) return Effect.fail(unavailable);
      return Effect.succeed("{");
    })(DEFAULT_SERVER_SETTINGS);
    for (const count of [0, 30, 30, 37, 37, 39, 39, 90]) {
      yield* TestClock.adjust("6 hours");
      yield* tick;
      expect(yield* seen).toHaveLength(count);
    }
    expect(sizes).toEqual([60, 30, 30, 15, 7, 7, 3, 1, 1, 1, 1, 1, 50]);
    for (let i = 1; i <= 60; i++) yield* add("fresh" + i, "good");
    yield* TestClock.adjust("10 minutes");
    yield* tick;
    expect(sizes.at(-1)).toBe(60);
  }).pipe(Effect.provide(extractionServices)),
);

it.effect(
  "restores full batches and the ten-minute wait after the last bad message is skipped",
  () =>
    Effect.gen(function* () {
      const { db, root, add, seen } = yield* projection;
      yield* add("bad");
      const sizes: number[] = [];
      const tick = makeRound(db, root, (prompt) => {
        const { messages } = packet(prompt);
        sizes.push(messages.length);
        return Effect.succeed(messages.length === 1 ? "{" : emptyBatch);
      })(DEFAULT_SERVER_SETTINGS);
      yield* TestClock.adjust("10 minutes");
      yield* tick;
      yield* TestClock.adjust("30 minutes");
      yield* tick;
      expect(yield* seen).toHaveLength(1);
      for (let i = 1; i <= 60; i++) yield* add("fresh" + i, "good");
      yield* db`UPDATE orchestration_v2_projection_runs SET completed_at='1970-01-01T00:40:00.000Z'`;
      yield* tick;
      expect(sizes).toEqual([1, 1]);
      yield* TestClock.adjust("10 minutes");
      yield* tick;
      expect(sizes).toEqual([1, 1, 60]);
      expect(yield* seen).toHaveLength(61);
    }).pipe(Effect.provide(extractionServices)),
);

it.effect("defers busy screens for ten minutes but still extracts on service errors", () =>
  Effect.gen(function* () {
    const { db, root, add, seen } = yield* projection;
    for (let i = 1; i <= 101; i++) yield* add(String(i).padStart(3, "0"), "继续" + i);
    const screen = vi.fn(rejectScreen).mockResolvedValueOnce(new Response(null, { status: 503 }));
    const sent: string[][] = [];
    const tick = makeRound(db, root, (prompt) =>
      Effect.sync(() => {
        sent.push(packet(prompt).messages.map((m) => m.user));
        return emptyBatch;
      }),
    )({ ...settings, judgeModel: { ...settings.judgeModel, apiKey: "busy-test" } }).pipe(
      Effect.provideService(FetchHttpClient.Fetch, screen),
    );
    yield* TestClock.adjust("10 minutes");
    const next = yield* tick;
    expect(sent).toEqual([["继续1"]]);
    expect(yield* seen).toHaveLength(100);
    expect(next).toBe(20 * 60_000);
    yield* TestClock.adjust("9 minutes");
    yield* tick;
    expect(screen).toHaveBeenCalledTimes(100);
    yield* TestClock.adjust("1 minute");
    yield* tick;
    expect(screen).toHaveBeenCalledTimes(101);
    expect(yield* seen).toHaveLength(101);
    expect(sent).toHaveLength(1);
  }).pipe(Effect.provide(extractionServices)),
);

it.effect("wakes a paused extraction immediately only when the memory model changes", () =>
  Effect.gen(function* () {
    const { add } = yield* projection;
    yield* add("one");
    yield* TestClock.adjust("10 minutes");
    const first = yield* Deferred.make<void>(),
      second = yield* Deferred.make<void>();
    let calls = 0;
    yield* start().pipe(
      Effect.provide(
        Layer.mock(Generation.TextGeneration)({
          generateTranscriptionPostProcessing: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(++calls === 1 ? first : second, undefined);
              return { transcription: calls === 1 ? "{" : emptyBatch };
            }),
        }),
      ),
    );
    yield* Deferred.await(first);
    const service = yield* SettingsService.ServerSettingsService;
    yield* service.updateSettings({ tasteRelationRecallEnabled: true });
    yield* TestClock.adjust("1 minute");
    expect(calls).toBe(1);
    yield* service.updateSettings({
      memoryModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "different" },
    });
    yield* TestClock.adjust("1 second");
    yield* Deferred.await(second);
    expect(calls).toBe(2);
  }).pipe(Effect.scoped, Effect.provide(workerServices)),
);

type ExtractArgs = Parameters<typeof extract>;
const extractOne = (
  db: ExtractArgs[0],
  settings: ExtractArgs[1],
  ask: ExtractArgs[2],
  row: ExtractArgs[3][number],
) => extract(db, settings, ask, [row]);
const singleResult = (decision: object) =>
  "kind" in decision && decision.kind === "skip"
    ? emptyBatch
    : JSON.stringify({ results: [{ n: 1, ...decision }] });

it.effect("only treats an invalid category as final when every other new field is valid", () =>
  Effect.gen(function* () {
    const { db, row } = yield* extractionFixture;
    yield* TestClock.setTime(Date.parse(row.created_at));
    const valid = { kind: "new", fields, quote: row.text, scriptable: null };
    for (const reply of ["{", "{}", "null", "[]", '{"results":{}}']) {
      const result = yield* Effect.result(
        extractOne(db, DEFAULT_SERVER_SETTINGS, () => Effect.succeed(reply), row),
      );
      expect(result._tag).toBe("Failure");
    }
    const malformed = {
      "unknown kind": singleResult({ kind: "other" }),
      "missing fields": singleResult({ ...valid, fields: undefined }),
      ...Object.fromEntries(
        ["title", "avoid", "want", "recallWhen"].map((key) => [
          "missing " + key,
          singleResult({ ...valid, fields: { ...fields, [key]: undefined } }),
        ]),
      ),
      "missing new quote": singleResult({ ...valid, quote: undefined }),
      "missing scriptable": singleResult({ ...valid, scriptable: undefined }),
      "bad scene and missing want": singleResult({
        ...valid,
        fields: { ...fields, scene: "other", want: undefined },
      }),
      "missing match id": singleResult({ kind: "match", quote: row.text }),
      "missing match quote": singleResult({ kind: "match", id: "entry" }),
    };
    for (const [id, reply] of Object.entries(malformed)) {
      yield* extractOne(db, DEFAULT_SERVER_SETTINGS, () => Effect.succeed(reply), {
        ...row,
        message_id: id,
      });
    }
    expect(yield* db`SELECT message_id FROM vibeboss_taste_messages`).toEqual([]);
    for (const scene of [undefined, null, "design"]) {
      const reply = singleResult({ ...valid, fields: { ...fields, scene } });
      const id = "invalid-scene-" + String(scene);
      yield* extractOne(db, DEFAULT_SERVER_SETTINGS, () => Effect.succeed(reply), {
        ...row,
        message_id: id,
      });
      expect(yield* db`SELECT 1 FROM vibeboss_taste_messages WHERE message_id=${id}`).toHaveLength(
        1,
      );
    }
    expect(yield* Store.entries(db)).toHaveLength(0);
    yield* TestClock.adjust("10 minutes");
    yield* extractOne(db, DEFAULT_SERVER_SETTINGS, () => Effect.succeed(singleResult(valid)), {
      ...row,
      message_id: "missing want",
    });
    expect(
      yield* db`SELECT 1 FROM vibeboss_taste_messages WHERE message_id='missing want'`,
    ).toHaveLength(1);
    expect(yield* Store.entries(db)).toHaveLength(1);
  }).pipe(Effect.provide(extractionServices)),
);

it.effect(
  "deduplicates across worker runs, checks quotes, and rejects a late extraction after manual deletion",
  () =>
    Effect.gen(function* () {
      const { db, row: message } = yield* extractionFixture;
      const row = {
        ...message,
        project_id: ProjectId.make("example"),
        node_id: NodeId.make("root"),
        run_id: RunId.make("run"),
      };
      let calls = 0;
      const ask = (decision: object) => () =>
        Effect.sync(() => {
          calls++;
          return singleResult(decision);
        });
      const make = ask({ kind: "new", fields, quote: row.text, scriptable: null });
      yield* extractOne(db, DEFAULT_SERVER_SETTINGS, make, row);
      yield* extractOne(db, DEFAULT_SERVER_SETTINGS, make, row);
      expect(calls).toBe(1);
      const [entry] = yield* Store.entries(db);
      const traces = db<{
        id: string;
      }>`SELECT id FROM vibeboss_memory_proposals WHERE thread_id=${row.thread_id}`;
      expect(yield* traces).toHaveLength(1);
      expect(entry).toMatchObject({ author: "model", editedByUser: false, weeklyHits: [] });
      const match = ask({ kind: "match", id: entry!.id, quote: row.text });
      yield* extractOne(db, DEFAULT_SERVER_SETTINGS, match, { ...row, message_id: "m2" });
      yield* extractOne(db, DEFAULT_SERVER_SETTINGS, match, { ...row, message_id: "m2" });
      expect(yield* Store.get(db, entry!.id)).toMatchObject({
        version: 1,
        weeklyHits: [],
        sources: entry!.sources,
      });
      yield* extractOne(db, DEFAULT_SERVER_SETTINGS, ask({ kind: "skip" }), {
        ...row,
        message_id: "skip",
      });
      expect(yield* traces).toHaveLength(1);
      yield* extractOne(
        db,
        DEFAULT_SERVER_SETTINGS,
        ask({ kind: "new", fields, quote: "not in the message", scriptable: null }),
        { ...row, message_id: "m3" },
      );
      expect((yield* Store.entries(db)).length).toBe(1);
      const old = { ...entry!, id: "old", scene: "code" };
      yield* db`INSERT INTO vibeboss_taste_entries(id,body) VALUES('old',${JSON.stringify(old)})`;
      const pretendMatch = (prompt: string) =>
        Effect.sync(() => {
          expect(prompt.split("\n").at(-1)).not.toContain('"id":"old"');
          return singleResult({ kind: "match", id: "old", quote: row.text });
        });
      yield* extractOne(db, DEFAULT_SERVER_SETTINGS, pretendMatch, {
        ...row,
        message_id: "legacy-match",
      });
      expect((yield* Store.get(db, "old"))?.weeklyHits).toEqual([]);
      yield* extractOne(db, DEFAULT_SERVER_SETTINGS, make, {
        ...row,
        message_id: "new-with-legacy",
      });
      // Even if the model labels the same rule "new", do not duplicate the active entry.
      expect(yield* Store.entries(db)).toHaveLength(2);
      yield* extractOne(
        db,
        DEFAULT_SERVER_SETTINGS,
        ask({
          kind: "new",
          fields: { ...fields, title: "不同的规则", want: "突出按钮" },
          quote: row.text,
          scriptable: null,
        }),
        { ...row, message_id: "different-with-legacy" },
      );
      expect(yield* Store.entries(db)).toHaveLength(3);
      for (const item of yield* Store.entries(db)) {
        if (item.id !== entry!.id)
          yield* Store.change(db, { id: item.id, expectedVersion: item.version });
      }
      const race = () =>
        Store.change(db, { id: entry!.id, expectedVersion: entry!.version }).pipe(
          Effect.orDie,
          Effect.andThen(make()),
        );
      expect(
        yield* Effect.result(
          extractOne(db, DEFAULT_SERVER_SETTINGS, race, { ...row, message_id: "m4" }),
        ),
      ).toMatchObject({ _tag: "Failure", failure: "catalogChanged" });
      expect(yield* db`SELECT 1 FROM vibeboss_taste_messages WHERE message_id='m4'`).toHaveLength(
        0,
      );
      expect(yield* Store.entries(db)).toEqual([]);
    }).pipe(Effect.provide(extractionServices)),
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
          Object.keys(questions).map((id) => [
            id,
            { type: "noul", noul: id === "scene:uiCopy" || id === "entry:entry-0" ? 1 : 0 },
          ]),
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
          "设计按钮",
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
    expect(requests).toBe(14);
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
    yield* db`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, title TEXT, deleted_at TEXT, payload_json TEXT,project_id TEXT)`;
    yield* db`CREATE TABLE orchestration_v2_projection_runs (run_id TEXT, status TEXT,payload_json TEXT,completed_at TEXT)`;
    yield* db`INSERT INTO orchestration_v2_projection_threads(thread_id,title,deleted_at,payload_json) VALUES ('team','Team',NULL,'{}')`;
    yield* db`INSERT INTO orchestration_v2_projection_runs(run_id,status) VALUES ('run','completed')`;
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
    const first = yield* Recall.forTurn(state, thread, run, fields.recallWhen);
    expect(first?.note).toContain(refused.want);
    expect(yield* db`SELECT 1 FROM vibeboss_taste_runs`).toHaveLength(0);
    // An older server recorded its selection before the provider accepted it.
    yield* db`INSERT INTO vibeboss_taste_runs(thread_id,run_id,matched,selected,at,latency_ms) VALUES(${thread},${run},${JSON.stringify([refused.id])},${JSON.stringify([refused.id])},'1970-01-01',1)`;
    const accepted = yield* Recall.forTurn(
      { ...state, entries: [sent] },
      thread,
      run,
      fields.recallWhen,
    );
    expect(accepted?.note).toContain(sent.want);
    const read = db<{
      selection_meta: string;
      delivery_id: string;
    }>`SELECT selection_meta,delivery_id FROM vibeboss_taste_runs`;
    yield* accepted!.accepted;
    const original = yield* read;
    expect(JSON.parse(original[0]!.selection_meta)).toEqual({
      schemaVersion: 2,
      sources: { [sent.id]: ["keyword"] },
      outcomes: {},
      present: [],
      overBudget: [],
      deliveryId: original[0]!.delivery_id,
      strategy: "keyword",
      status: "selected",
      keywordHits: 1,
      selectedCount: 1,
      noteChars: accepted!.note.length,
      validJudgments: 0,
      entryVersions: { [sent.id]: sent.version },
    });
    yield* accepted!.accepted;
    expect(yield* read).toEqual(original);
    expect((yield* Store.history(db, query)).runs[0]?.entries.map((e) => e.id)).toEqual([sent.id]);
    expect((yield* Store.get(db, refused.id))?.weeklyHits).toHaveLength(0);
    expect((yield* Store.get(db, sent.id))?.weeklyHits[0]).toMatchObject({
      tasks: 1,
      injections: 1,
    });
    yield* first!.accepted;
    const [replacement] = yield* read;
    expect(replacement!.delivery_id).not.toBe(original[0]!.delivery_id);
    expect(JSON.parse(replacement!.selection_meta)).toMatchObject({
      deliveryId: replacement!.delivery_id,
      entryVersions: { [refused.id]: refused.version },
    });
    expect((yield* Store.history(db, query)).runs[0]?.entries.map((e) => e.id)).toEqual([
      refused.id,
    ]);
    expect((yield* Store.get(db, sent.id))?.weeklyHits[0]).toMatchObject({
      tasks: 0,
      injections: 0,
    });
    yield* first!.dropped;
    expect(yield* read).toEqual(original);
    expect((yield* Store.get(db, sent.id))?.weeklyHits[0]).toMatchObject({
      tasks: 1,
      injections: 1,
    });
    expect((yield* Store.get(db, refused.id))?.weeklyHits[0]).toMatchObject({
      tasks: 0,
      injections: 0,
    });
    expect((yield* Store.history(db, query)).runs[0]?.entries.map((e) => e.id)).toEqual([sent.id]);
    yield* accepted!.dropped;
    expect((yield* Store.history(db, query)).runs).toHaveLength(0);
    expect((yield* Store.get(db, sent.id))?.weeklyHits[0]).toMatchObject({
      tasks: 0,
      injections: 0,
    });
  }).pipe(Effect.provide(services)),
);

function captureRequests() {
  const spans: Tracer.Span[] = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  return {
    tracer,
    spans,
    requests: () =>
      spans
        .filter((s) => s.name === "VibeBossJudge.ask")
        .map((s) => Object.fromEntries(s.attributes)),
  };
}

it.effect("separates transport failures without exposing prompts, endpoints or keys in spans", () =>
  Effect.gen(function* () {
    const { tracer, spans, requests } = captureRequests();
    const text = "/home/user/private-prompt";
    for (const [status, error, reason] of [
      [429, "busy", "remote_429"],
      [529, "busy", "remote_529"],
      [401, "auth", "auth"],
      [200, "invalid", "format"],
      [0, "unavailable", "network"],
    ] as const) {
      const result = yield* Judge.judge(
        settings,
        text,
        { privateQuestion: "private-body" },
        false,
        5000,
        "reverse",
      ).pipe(
        Effect.provideService(FetchHttpClient.Fetch, async () => {
          if (!status) throw new Error(text);
          return new Response(text, { status });
        }),
        Effect.withTracer(tracer),
      );
      expect(result).toEqual({ error });
      expect(requests().at(-1)).toEqual({
        order: "reverse",
        purpose: "recall",
        protocol: "systemone",
        questionCount: 1,
        inputChars: text.length,
        remainingMs: 5000,
        elapsedMs: 0,
        sent: true,
        status: reason,
      });
    }
    expect(spans.map((s) => s.name)).not.toContain("http.client");
    expect(JSON.stringify(spans.map((s) => [s.name, ...s.attributes]))).not.toMatch(
      /private|judge\.test|fake|\/home\//,
    );
  }).pipe(Effect.provide(services)),
);

it.effect(
  "distinguishes locally throttled screening from cancellation and timeout after dispatch",
  () =>
    Effect.gen(function* () {
      const { tracer, requests } = captureRequests();
      const isolated = {
        ...settings,
        judgeModel: { ...settings.judgeModel, apiKey: "limit-test" },
      };
      const began = yield* Deferred.make<void>();
      let sends = 0;
      const ask = Judge.judge(isolated, "test", { q: "test" }, true).pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          (_url, init) =>
            new Promise<Response>((_, reject) => {
              init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
                once: true,
              });
              if (++sends === 6) Deferred.doneUnsafe(began, Effect.void);
            }),
        ),
        Effect.withTracer(tracer),
      );
      const fibers = yield* Effect.forEach([1, 2, 3, 4, 5, 6], () => Effect.forkChild(ask));
      yield* Deferred.await(began);
      expect(yield* ask).toEqual({ error: "busy" });
      expect(requests().at(-1)).toMatchObject({
        purpose: "screen",
        status: "local_limit",
        sent: false,
      });
      yield* Fiber.interrupt(fibers[0]!);
      yield* TestClock.adjust(1500);
      for (const f of fibers.slice(1)) expect(yield* Fiber.join(f)).toEqual({ error: "timeout" });
      expect(requests().filter((r) => r.status === "cancelled" && r.sent)).toHaveLength(1);
      expect(
        requests().filter((r) => r.status === "timeout" && r.sent && r.elapsedMs === 1500),
      ).toHaveLength(5);
      expect(sends).toBe(6);
    }).pipe(Effect.provide(services)),
);

it.effect.each(["systemone", "openaiCompatible"] as const)(
  "distinguishes disconnects before and after HTTP 200 from malformed JSON on %s",
  (protocol) =>
    Effect.gen(function* () {
      const id = ProviderInstanceId.make("saved");
      const generator = yield* decodeGenerator({
        kind: "openaiCompatible",
        enabled: true,
        baseUrl: "https://openai.test/v1",
        apiKey: "example",
      });
      const cfg =
        protocol === "systemone"
          ? settings
          : {
              ...DEFAULT_SERVER_SETTINGS,
              textGenerators: { [id]: generator },
              judgeModel: { protocol, generatorId: id, model: "judge" },
            };
      const { tracer, requests } = captureRequests();
      for (const [failure, status] of [
        ["connect", "network"],
        ["invalid-json", "format"],
        ["reset", "network"],
      ] as const) {
        const result = yield* Judge.judge(cfg, "test", { q: "test" }).pipe(
          Effect.provideService(FetchHttpClient.Fetch, async () => {
            if (failure === "connect") throw new Error("offline");
            if (failure === "invalid-json") return new Response("{");
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new TypeError("terminated", { cause: new Error("ECONNRESET") }));
                },
              }),
              { status: 200 },
            );
          }),
          Effect.withTracer(tracer),
        );
        const error = protocol === "systemone" && failure !== "connect" ? "invalid" : "unavailable";
        expect(result).toEqual({ error });
        expect(requests().at(-1)).toMatchObject({ protocol, sent: true, status });
      }
    }).pipe(Effect.provide(services)),
);

it.effect("conflicting correction is retried once against the new catalog", () =>
  Effect.gen(function* () {
    const { db, row } = yield* extractionFixture;
    const existing = yield* Store.create(db, fields);
    const reply = singleResult({
      kind: "new",
      fields: { ...fields, title: "Another rule" },
      quote: row.text,
      scriptable: null,
    });
    const stale = yield* Effect.result(
      extractOne(
        db,
        DEFAULT_SERVER_SETTINGS,
        () =>
          Store.change(db, {
            id: existing.id,
            expectedVersion: 1,
            fields: { ...fields, title: "Hand edit" },
          }).pipe(Effect.orDie, Effect.as(reply)),
        row,
      ),
    );
    expect(stale).toMatchObject({ _tag: "Failure", failure: "catalogChanged" });
    expect(yield* db`SELECT message_id FROM vibeboss_taste_messages`).toEqual([]);
    const retry = extractOne(db, DEFAULT_SERVER_SETTINGS, () => Effect.succeed(reply), row);
    yield* retry;
    yield* retry;
    expect((yield* Store.entries(db)).map((e) => e.title)).toEqual(["Another rule", "Hand edit"]);
    expect(yield* db`SELECT message_id FROM vibeboss_taste_messages`).toEqual([
      { message_id: row.message_id },
    ]);
  }).pipe(Effect.provide(extractionServices)),
);

it.effect.each(["skip", "match"] as const)(
  "retries a stale %s after an unrelated candidate changes",
  (kind) =>
    Effect.gen(function* () {
      const { db, row } = yield* extractionFixture;
      const a = yield* Store.create(db, fields);
      const b = yield* Store.create(db, { ...fields, title: "Another" });
      let attempts = 0;
      const run = extractOne(
        db,
        DEFAULT_SERVER_SETTINGS,
        () =>
          Effect.gen(function* () {
            if (++attempts === 1) {
              yield* Store.change(db, {
                id: b.id,
                expectedVersion: 1,
                fields: { ...fields, title: "Changed" },
              }).pipe(Effect.orDie);
              return singleResult({ kind, id: a.id, quote: row.text });
            }
            return singleResult({ kind: "match", id: b.id, quote: row.text });
          }),
        row,
      );
      expect(yield* Effect.result(run)).toMatchObject({
        _tag: "Failure",
        failure: "catalogChanged",
      });
      expect(yield* db`SELECT 1 FROM vibeboss_taste_messages`).toHaveLength(0);
      yield* run;
      yield* run;
      expect(attempts).toBe(2);
      expect((yield* Store.get(db, a.id))?.sources).toEqual([]);
      expect((yield* Store.get(db, b.id))?.sources).toMatchObject([{ quote: row.text }]);
    }).pipe(Effect.provide(extractionServices)),
);

it.effect.each(["return", "failed_return"])(
  "sends structured tasks without internal wake metadata on %s",
  (currentEvent) =>
    Effect.gen(function* () {
      const { state, thread, run } = yield* recallFixture;
      const delegatedTasks = [
        { prompt: "核查订单界面", status: "completed", result: "已完成核查" },
      ];
      const packets: unknown[] = [];
      const mock: typeof fetch = async (url, init) => {
        const body = (await new Request(url, init).json()) as { state: string };
        packets.push(JSON.parse(body.state));
        return new Response(null, { status: 503 });
      };
      yield* Recall.forTurn(
        state,
        thread,
        run,
        "Delegated task internal-id (internal title) in child thread private-id: 已完成核查",
        Effect.succeed({
          currentEvent,
          delegatedTasks,
          previousUser: "此前任务",
          previousAssistant: "此前结果",
        }),
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, mock));
      expect(packets.length).toBeGreaterThan(0);
      for (const input of packets) expect(input).toEqual({ currentEvent, delegatedTasks });
    }).pipe(Effect.provide(services)),
);

it.effect("long correction keeps the final qualifier past 1200 and 6000 characters", () =>
  Effect.gen(function* () {
    const { db, row } = yield* extractionFixture;
    const tails: string[] = [];
    for (const n of [1500, 6500]) {
      const text = row.text + "文".repeat(n) + "仅限本次，<按钮>里的字不要改。";
      yield* extractOne(
        db,
        DEFAULT_SERVER_SETTINGS,
        (prompt) =>
          Effect.sync(() => {
            tails.push(packet(prompt).messages[0]!.user.slice(-16));
            return singleResult({ kind: "skip" });
          }),
        { ...row, text, message_id: String(n) },
      );
    }
    expect(tails).toEqual(Array(2).fill("仅限本次，<按钮>里的字不要改。"));
  }).pipe(Effect.provide(extractionServices)),
);

it.effect("rechecks a changed match before crediting its new version", () =>
  Effect.gen(function* () {
    const { db, row } = yield* extractionFixture;
    const existing = yield* Store.create(db, fields);
    const match = singleResult({ kind: "match", id: existing.id, quote: row.text });
    const stale = yield* Effect.result(
      extractOne(
        db,
        DEFAULT_SERVER_SETTINGS,
        () =>
          Store.change(db, {
            id: existing.id,
            expectedVersion: 1,
            fields: { ...fields, title: "Changed" },
          }).pipe(Effect.orDie, Effect.as(match)),
        row,
      ),
    );
    expect(stale).toMatchObject({ _tag: "Failure", failure: "catalogChanged" });
    expect(yield* db`SELECT 1 FROM vibeboss_taste_messages`).toHaveLength(0);
    expect((yield* Store.get(db, existing.id))?.sources).toEqual([]);
    yield* extractOne(
      db,
      DEFAULT_SERVER_SETTINGS,
      (prompt) =>
        Effect.sync(() => {
          expect(prompt).toContain("Changed");
          return match;
        }),
      row,
    );
    expect(yield* Store.get(db, existing.id)).toMatchObject({
      version: 2,
      sources: [{ quote: row.text }],
      weeklyHits: [],
    });
  }).pipe(Effect.provide(extractionServices)),
);

it.effect("keeps backfill running on a new turn, cancels on disable and resumes on enable", () =>
  Effect.gen(function* () {
    const { db, root, add } = yield* projection;
    const entry = yield* Store.create(db, fields);
    const first = yield* Deferred.make<void>(),
      stopped = yield* Deferred.make<void>(),
      resumed = yield* Deferred.make<void>(),
      extracted = yield* Deferred.make<Packet>();
    let calls = 0;
    yield* start().pipe(
      Effect.provide(
        Layer.mock(Generation.TextGeneration)({
          generateTranscriptionPostProcessing: ({ prompt }) =>
            Effect.gen(function* () {
              if (prompt.includes("The messages array")) {
                yield* Deferred.succeed(extracted, packet(prompt));
                return { transcription: emptyBatch };
              }
              if (++calls === 1) {
                yield* Deferred.succeed(first, undefined);
                return yield* Effect.never.pipe(
                  Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
                );
              }
              yield* Deferred.succeed(resumed, undefined);
              return {
                transcription: JSON.stringify({
                  questions: [{ id: entry.id, question: "Writing labels?" }],
                }),
              };
            }),
        }),
      ),
    );
    yield* Deferred.await(first);
    yield* add("new");
    yield* Recall.refresh(root);
    yield* TestClock.adjust("1 minute");
    expect(yield* Deferred.isDone(stopped)).toBe(false);
    expect(calls).toBe(1);
    const service = yield* SettingsService.ServerSettingsService;
    yield* service.updateSettings({ tasteMemoryEnabled: false });
    yield* Deferred.await(stopped);
    expect(Recall.active(root)).toBeUndefined();
    expect(
      yield* db`SELECT 1 FROM vibeboss_taste_entries WHERE json_extract(body,'$.judgment') IS NOT NULL`,
    ).toHaveLength(0);
    yield* service.updateSettings({ tasteMemoryEnabled: true });
    yield* Deferred.await(resumed);
    expect(calls).toBe(2);
    yield* add("later", "Message", "1970-01-01T00:05:00.000Z");
    yield* Recall.refresh(root);
    yield* TestClock.adjust("10 minutes");
    expect((yield* Deferred.await(extracted)).messages.map((m) => m.user)).toEqual(["Message"]);
  }).pipe(Effect.scoped, Effect.provide(workerServices)),
);

it.effect(
  "downgrades unsafe replacements without retiring the old rule and drops one-off matches",
  () =>
    Effect.gen(function* () {
      const { db, row } = yield* extractionFixture;
      const original = {
        scene: "ui" as const,
        title: "禁止嵌套卡片",
        avoid: "嵌套卡片",
        want: "单层展示",
        recallWhen: "设计卡片",
      };
      const changed = {
        ...original,
        title: "允许嵌套卡片",
        want: original.avoid,
        avoid: original.want,
      };
      const old = yield* Store.create(db, original, {
        threadId: row.thread_id,
        threadTitle: row.title,
        at: row.created_at,
        quote: original.title,
      });
      const send = Effect.fn(function* (text: string, proposal: object) {
        yield* extractOne(
          db,
          DEFAULT_SERVER_SETTINGS,
          () => Effect.succeed(singleResult({ id: old.id, quote: text, ...proposal })),
          { ...row, message_id: text + JSON.stringify(proposal), text },
        );
        expect((yield* Store.get(db, old.id))?.supersededBy).toBeUndefined();
      });
      const flip = {
        kind: "supersede",
        fields: changed,
        scriptable: null,
        subject: original.avoid,
      };
      for (const kind of ["duplicate", "match"]) yield* send("这张图先用子卡片", { kind });
      yield* send("以后允许嵌套卡片。只限本轮，后续照旧", flip);
      yield* send("文档写着「默认允许嵌套卡片」，帮我翻译成英文。", flip);
      expect(yield* Store.get(db, old.id)).toEqual(old);
      expect(yield* db`SELECT id FROM vibeboss_memory_proposals`).toHaveLength(0);
      yield* send("以后继续禁止嵌套卡片，保持单层展示", flip);
      yield* send("以后绝对不要取消禁止嵌套卡片这条规则", flip);
      expect((yield* Store.get(db, old.id))?.sources).toHaveLength(3);
      yield* send("以后移动端允许嵌套卡片，其他平台照旧", flip);
      expect(yield* Store.get(db, old.id)).toMatchObject({ exception: "移动端", version: 2 });
      yield* send("以后允许嵌套列表，嵌套卡片不变", {
        ...flip,
        subject: "嵌套",
        fields: { ...changed, title: "允许嵌套列表", want: "嵌套列表", avoid: "单层列表" },
      });
      expect((yield* Store.list(db, true, true)).entries.map((e) => e.title).sort()).toEqual(
        [original.title, "允许嵌套列表"].sort(),
      );
      const outcomes = yield* db<{
        kind: string;
      }>`SELECT json_extract(body,'$.card.items[0].tasteResult.kind') kind FROM vibeboss_memory_proposals ORDER BY rowid`;
      expect(outcomes.map((r) => r.kind)).toEqual(["duplicate", "duplicate", "merge", "new"]);
      const retired = new Map([[old.id, [old.title, changed.title, changed.title]]]);
      const note = packPicks([{ entry: old }], new Set(), 2000, retired).note;
      expect(note).not.toContain("「" + old.title + "」");
      expect(note.split(changed.title)).toHaveLength(2);
      expect(note).toContain("同名要求以本条为准");
    }).pipe(Effect.provide(extractionServices)),
);

it.effect(
  "checks scope, exact evidence, version and hand edits before replacing a live preference",
  () =>
    Effect.gen(function* () {
      const { db, row } = yield* extractionFixture;
      const target = {
        ...fields,
        title: "禁止嵌套卡片",
        avoid: "嵌套卡片",
        want: "单层展示",
        recallWhen: "设计卡片",
        scene: "ui" as const,
      };
      const old = yield* Store.create(db, target);
      const quote = "以后取消禁止嵌套卡片这条规则";
      const flip = {
        kind: "supersede",
        id: old.id,
        subject: "嵌套卡片",
        quote,
        fields: { ...target, title: "使用子卡片", avoid: "单层展示", want: "嵌套卡片" },
        scriptable: null,
      };
      const cases = [
        { text: "这张图先用子卡片", answer: { ...flip, quote: "这张图先用子卡片" } },
        { text: quote + "。" + "甲".repeat(6100) + "仅限本次", answer: flip },
        { text: "引用「" + quote + "」", answer: flip },
        { text: quote + "？", answer: flip },
        { text: quote + "，只有手机上这样", answer: flip },
        { text: quote, answer: { ...flip, subject: "对话框" } },
        { text: quote, answer: { ...flip, id: "invented" } },
        { text: quote, answer: { ...flip, fields: { ...flip.fields, recallWhen: "手机界面" } } },
        { text: "以后允许嵌套卡片", answer: { ...flip, quote: "以后允许嵌套卡片" } },
        { text: quote, answer: { ...flip, quote: "以后要改用嵌套卡片" } },
      ];
      for (const [i, { text, answer }] of cases.entries())
        yield* extractOne(db, DEFAULT_SERVER_SETTINGS, () => Effect.succeed(singleResult(answer)), {
          ...row,
          text,
          message_id: String(i),
        });
      expect(yield* Store.entries(db)).toEqual([old]);
      const correction = {
        ...row,
        text: quote,
        project_id: ProjectId.make("p"),
        node_id: NodeId.make("n"),
        run_id: RunId.make("r"),
      };
      yield* TestClock.setTime(Date.parse(row.created_at) + 1000);
      const hand = yield* Store.change(db, {
        id: old.id,
        expectedVersion: 1,
        fields: { ...target, recallWhen: "设计卡片和列表" },
      });
      yield* extractOne(
        db,
        DEFAULT_SERVER_SETTINGS,
        () =>
          Effect.succeed(
            singleResult({ ...flip, fields: { ...flip.fields, recallWhen: hand.recallWhen } }),
          ),
        { ...row, text: quote, message_id: "before-edit" },
      );
      expect(yield* Store.entries(db)).toEqual([hand]);
      yield* Store.change(db, { id: old.id, expectedVersion: 2, fields: target });
      correction.created_at = "2026-11-30T12:00:02.000Z";
      const fetch = vi.fn<typeof globalThis.fetch>();
      const later = { ...correction, message_id: "after-swap", text: "以后打印预览除外" };
      yield* extract(
        db,
        settings,
        (prompt) =>
          Effect.sync(() => {
            expect(prompt).toContain(old.recallWhen);
            return JSON.stringify({
              results: [
                {
                  n: 1,
                  ...flip,
                  related: [
                    { id: old.id, reason: "same" },
                    { id: "fake", reason: "not real" },
                  ],
                },
                { n: 2, kind: "merge", id: old.id, quote: later.text, exception: "打印预览" },
              ],
            });
          }),
        [correction, later],
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      expect(
        yield* db`SELECT 1 FROM vibeboss_taste_messages WHERE message_id=${later.message_id}`,
      ).toHaveLength(0);
      expect(fetch).not.toHaveBeenCalled();
      const [active] = (yield* Store.list(db, true, true)).entries;
      expect(active).toMatchObject({ title: flip.fields.title, version: 1, editedByUser: false });
      expect(yield* Store.get(db, old.id)).toMatchObject({ supersededBy: active!.id, version: 4 });
      expect(yield* Links.detail(db, active!.id, true)).toMatchObject({ relations: [] });
      expect(Recall.rank(yield* Store.entries(db), "设计卡片").map((r) => r.entry.id)).toEqual([
        active!.id,
      ]);
      const [card] = yield* db<{ body: string }>`SELECT body FROM vibeboss_memory_outbox`;
      expect(JSON.parse(card!.body)).toMatchObject({
        card: {
          origin: "auto",
          items: [
            {
              state: "saved",
              revision: 0,
              changeKind: "replace",
              allowedActions: ["undo"],
              tasteResult: { kind: "supersede", entryId: active!.id, title: flip.fields.title },
            },
          ],
        },
      });
      const message = "以后取消使用子卡片";
      yield* extractOne(
        db,
        DEFAULT_SERVER_SETTINGS,
        () =>
          Effect.succeed(
            singleResult({
              ...flip,
              quote: message,
              subject: "子卡片",
              id: active!.id,
              fields: target,
            }),
          ),
        { ...row, created_at: "2026-11-29T00:00:00Z", text: message, message_id: "late" },
      );
      expect((yield* Store.list(db, true, true)).entries).toEqual([active]);
    }).pipe(Effect.provide(extractionServices)),
);

it.effect(
  "keeps duplicates out of correction counts, appends exceptions verbatim, protects edited text and records all results",
  () =>
    Effect.gen(function* () {
      const { db, row } = yield* extractionFixture;
      const send = (message_id: string, text: string, answer: object) =>
        extractOne(
          db,
          DEFAULT_SERVER_SETTINGS,
          () => Effect.succeed(singleResult({ ...answer, quote: text })),
          {
            ...row,
            message_id,
            text,
            project_id: ProjectId.make("p"),
            run_id: RunId.make("r"),
            node_id: NodeId.make("n"),
          },
        );
      yield* send("new", row.text, {
        kind: "new",
        fields: { ...fields, exception: "原样照抄" },
        scriptable: null,
        related: [],
        question: "在做按钮吗？",
      });
      const [entry] = yield* Store.entries(db);
      const id = entry!.id;
      for (let i = 0; i < 6; i++)
        yield* send("duplicate" + i, "不要重复" + i, { kind: "duplicate", id });
      yield* send("repeat", "不要重复5", { kind: "duplicate", id });
      expect(yield* Store.get(db, id)).toMatchObject({ version: 1, weeklyHits: [] });
      expect((yield* Store.get(db, id))?.sources.map((s) => s.quote)).toEqual(
        [1, 2, 3, 4, 5].map((i) => "不要重复" + i),
      );
      expect(
        yield* db`SELECT json_extract(body,'$.judgment.question') q FROM vibeboss_taste_entries`,
      ).toEqual([{ q: "在做按钮吗？" }]);
      yield* send("merge", "无障碍标签除外", {
        kind: "merge",
        id,
        exception: "无障碍标签",
        question: "是否设计按钮且排除照抄和无障碍标签？",
        related: [],
      });
      expect(yield* Store.get(db, id)).toMatchObject({
        ...fields,
        version: 2,
        editedByUser: false,
        exception: "原样照抄；无障碍标签",
        weeklyHits: [{ corrections: 1 }],
      });
      expect(
        yield* db`SELECT json_extract(body,'$.judgment.entryVersion') v FROM vibeboss_taste_entries`,
      ).toEqual([{ v: 2 }]);
      expect(
        yield* db`SELECT json_extract(body,'$.card.items[0].tasteResult.kind') kind,count(*) n FROM vibeboss_memory_outbox GROUP BY kind ORDER BY kind`,
      ).toEqual([
        { kind: "duplicate", n: 6 },
        { kind: "merge", n: 1 },
        { kind: "new", n: 1 },
      ]);
      yield* Store.change(db, { id, expectedVersion: 2, fields: { ...fields, want: "手写规则" } });
      yield* send("hand", "登录除外", { kind: "merge", id, exception: "登录" });
      expect(yield* Store.get(db, id)).toMatchObject({
        version: 3,
        want: "手写规则",
        exception: "原样照抄；无障碍标签",
        editedByUser: true,
      });
    }).pipe(Effect.provide(extractionServices)),
);

it.effect(
  "disabling memory interrupts a pending relation batch and resumes only unchecked versions",
  () =>
    Effect.gen(function* () {
      const { db } = yield* projection;
      for (let i = 0; i < 9; i++) yield* Store.create(db, { ...fields, title: "Button " + i });
      yield* db`UPDATE vibeboss_taste_entries SET body=json_set(body,'$.judgment',json('{"entryVersion":1,"ruleVersion":1,"question":"Writing labels?"}'))`;
      const pending = yield* Deferred.make<void>(),
        stopped = yield* Deferred.make<void>(),
        resumed = yield* Deferred.make<void>();
      const batches: string[][] = [];
      const service = yield* SettingsService.ServerSettingsService;
      yield* start().pipe(
        Effect.provide(
          Layer.mock(Generation.TextGeneration)({
            generateTranscriptionPostProcessing: ({ prompt }) =>
              Effect.gen(function* () {
                const packet = JSON.parse(prompt.split("\n")[1]!) as { batch: { id: string }[] };
                batches.push(packet.batch.map((row) => row.id));
                if (batches.length === 2) {
                  yield* Deferred.succeed(pending, undefined);
                  return yield* Effect.never.pipe(
                    Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
                  );
                }
                if (batches.length === 3) yield* Deferred.succeed(resumed, undefined);
                return {
                  transcription: JSON.stringify({
                    results: packet.batch.map(({ id }) => ({ id, related: [] })),
                  }),
                };
              }),
          }),
        ),
      );
      yield* Deferred.await(pending);
      yield* service.updateSettings({ tasteMemoryEnabled: false });
      yield* Deferred.await(stopped);
      expect(
        yield* db`SELECT id FROM vibeboss_taste_entries WHERE json_extract(body,'$.linksChecked.version')=1`,
      ).toHaveLength(8);
      yield* service.updateSettings({ tasteMemoryEnabled: true });
      yield* Deferred.await(resumed);
      expect(batches.map((ids) => ids.length)).toEqual([8, 1, 1]);
      expect(batches[1]).toEqual(batches[2]);
    }).pipe(Effect.scoped, Effect.provide(workerServices)),
);
