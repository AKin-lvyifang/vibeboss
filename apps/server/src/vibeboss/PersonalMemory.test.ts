import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Config from "../config.ts";
import * as Facts from "./PersonalMemoryFacts.ts";
import * as PersonalMemory from "./PersonalMemory.ts";
import { atomic } from "./RulesVersions.ts";
import * as TasteStore from "./TasteStore.ts";
import * as Rules from "./VibeBoss.ts";
import { ensureVibeBossSchema } from "./VibeBossSchema.ts";

const memory =
  "# About me\n\n## Communication\n- Answer in English.\n- Lead with the conclusion.\n\n## Tools\n- Use pnpm.\n";

it("adds lines under an existing section", () => {
  const next = PersonalMemory.applyUpdate(memory, {
    section: "Communication",
    add: ["Keep commit messages short"],
  });
  assert.strictEqual(
    next,
    "# About me\n\n## Communication\n- Answer in English.\n- Lead with the conclusion.\n- Keep commit messages short\n\n## Tools\n- Use pnpm.\n",
  );
});

it("creates a missing section at the end and skips lines already there", () => {
  const next = PersonalMemory.applyUpdate(memory, {
    section: "## Design",
    add: ["- No secondary labels", "Use pnpm."],
  });
  assert.isTrue(next.endsWith("- Use pnpm.\n\n## Design\n- No secondary labels\n"));
  assert.strictEqual(next.match(/Use pnpm/g)?.length, 1);
});

it("rewords a line by removing the old one and adding the new one", () => {
  const next = PersonalMemory.applyUpdate(memory, {
    section: "Tools",
    remove: ["- Use pnpm."],
    add: ["Use vp for every script"],
  });
  assert.isFalse(next.includes("Use pnpm."));
  assert.isTrue(next.endsWith("## Tools\n- Use vp for every script\n"));
});

it("refuses to remove a line that is not there", () => {
  assert.throws(
    () => PersonalMemory.applyUpdate(memory, { remove: ["- Use yarn."] }),
    /not in personal memory/,
  );
});

it("starts an empty memory", () => {
  assert.strictEqual(
    PersonalMemory.applyUpdate("", { section: "Communication", add: ["Call me Sam"] }),
    "## Communication\n- Call me Sam\n",
  );
});

it("logs only the lines that came and went", () => {
  assert.deepStrictEqual(
    PersonalMemory.diffLines(memory, memory.replace("- Use pnpm.", "- Use vp.")),
    { added: ["- Use vp."], removed: ["- Use pnpm."] },
  );
});

it("drops injected context and long pastes from user messages", () => {
  assert.strictEqual(
    Facts.cleanMessage("<system-reminder>ignore me</system-reminder>\nKeep it short"),
    "Keep it short",
  );
  assert.isNull(Facts.cleanMessage("x".repeat(7000)));
  assert.isNull(Facts.cleanMessage("<context>only context</context>"));
});

const signal = {
  kind: "inferred",
  category: "domain",
  topic: "travel-ota",
  line: "熟悉在线旅游交易",
};
const message = (threadId: string) => ({
  threadId,
  title: "Same",
  createdAt: "1",
  text: "一起看今天的酒店订单。",
});
function observations(
  batch: ReturnType<typeof Facts.batchMessages>[number],
  evidence: number[],
  overrides: Partial<typeof signal> = {},
) {
  const parsed = Facts.parseCandidates(
    JSON.stringify({ items: [{ ...signal, ...overrides, evidence }] }),
    batch,
  );
  if (!Array.isArray(parsed)) throw new Error(parsed.error);
  return parsed;
}

it("does not infer from ten messages in one conversation or two messages in two conversations", () => {
  const ten = Facts.batchMessages(Array.from({ length: 10 }, () => message("a")))[0]!;
  assert.deepStrictEqual(
    Facts.qualify(
      observations(
        ten,
        Array.from({ length: 10 }, (_, i) => i + 1),
      ),
    ),
    [],
  );
  const parts = Facts.batchMessages(
    Array.from({ length: 10 }, () => message("a")),
    60,
  );
  const split = parts.flatMap((part) => observations(part, [...part.sources.keys()]));
  assert.strictEqual(
    split.reduce((total, row) => total + row.evidence.size, 0),
    10,
  );
  assert.deepStrictEqual(Facts.qualify(split), []);
  const two = Facts.batchMessages([message("a"), message("b")])[0]!;
  assert.deepStrictEqual(Facts.qualify(observations(two, [1, 2])), []);
  assert.deepStrictEqual(
    Facts.qualify([...observations(two, [1, 1, 2, 99]), ...observations(two, [2])]),
    [],
  );
  assert.deepStrictEqual(observations(two, [99], { kind: "stated" }), []);
  assert.deepStrictEqual(
    observations(two, [1], { kind: "stated", line: "我是长发，戴眼镜。" }),
    [],
  );
  assert.strictEqual(
    Facts.qualify(observations(two, [1], { kind: "stated", line: "每周六观鸟。" })).length,
    1,
  );
});

it("unions only batch-local evidence across two conversations with identical titles", () => {
  const batches = Facts.batchMessages([message("a"), message("b"), message("a")], 60);
  assert.strictEqual(batches.length, 2);
  const a = observations(batches[0]!, [1, 2, 3]);
  assert.strictEqual(a[0]?.evidence.size, 2);
  const b = observations(batches[1]!, [3, 3], { topic: "Travel OTA" });
  assert.deepStrictEqual(Facts.qualify([...a, ...b]), [{ ...signal, id: "c1", count: 3 }]);
  assert.deepStrictEqual(
    Facts.qualify([...a, ...observations(batches[1]!, [3], { topic: "travel-writing" })]),
    [],
  );
});

const blank: Facts.MergeInput = { current: "", candidates: [], protectedLines: [], exclusions: "" };
const select = (...ids: string[]) =>
  JSON.stringify({ language: "zh", items: ids.map((id) => ({ id, category: "domain" })) });

it("ignores invented facts, even text attached to valid IDs, and reviews old facts by ID", () => {
  const input = { ...blank, current: "## 旧稿\n- 我做旅游产品\n- 我是长发" };
  const answer = JSON.stringify({
    language: "zh",
    items: [
      { line: "无来源" },
      { id: "fake", category: "domain" },
      { id: "o2", category: "domain", line: "伪造" },
      { id: "o3", category: "domain" },
    ],
  });
  assert.deepStrictEqual(Facts.parseMergeAnswer(answer, input, 16000), {
    text: "## 专业领域\n- 我做旅游产品\n",
    count: 1,
  });
  assert.isNull(Facts.parseMergeAnswer(select("unknown"), input, 16000));
  assert.isNull(Facts.parseMergeAnswer(select(), input, 16000));
  assert.property(Facts.parseMergeAnswer("bad", input, 16000)!, "error");
});

it("keeps all five source categories when the merge proposes different sections or text", () => {
  const batch = Facts.batchMessages([message("a"), message("a"), message("b")])[0]!;
  const candidates = Facts.qualify([
    ...observations(batch, [1], {
      kind: "stated",
      category: "background",
      topic: "dentist",
      line: "我是牙医。",
    }),
    ...observations(batch, [1, 2, 3], {
      category: "domain",
      topic: "hotel",
      line: "熟悉酒店业务。",
    }),
    ...observations(batch, [1, 2, 3], {
      category: "language",
      topic: "numbered-lists",
      line: "常用编号组织问题。",
    }),
    ...observations(batch, [2], {
      kind: "stated",
      category: "name",
      topic: "nickname",
      line: "昵称是阿榆。",
    }),
    ...observations(batch, [3], {
      kind: "stated",
      category: "habits",
      topic: "birdwatching",
      line: "每周六观鸟。",
    }),
  ]);
  const answer = JSON.stringify({
    language: "zh",
    items: candidates.map(({ id, category }) => ({
      id,
      category: category === "domain" ? "background" : "domain",
      line: "由蓝鹊验收。",
    })),
  });
  assert.deepStrictEqual(Facts.parseMergeAnswer(answer, { ...blank, candidates }, 16000), {
    text: [
      "## 称呼\n- 昵称是阿榆。",
      "## 语言与表达\n- 常用编号组织问题。",
      "## 职业与背景\n- 我是牙医。",
      "## 专业领域\n- 熟悉酒店业务。",
      "## 兴趣与习惯\n- 每周六观鸟。\n",
    ].join("\n\n"),
    count: 5,
  });
  const previous = { ...blank, candidates, current: "## 专业领域\n- 我是牙医。" };
  assert.deepStrictEqual(Facts.parseMergeAnswer(select("o2"), previous, 16000), {
    text: "## 职业与背景\n- 我是牙医。\n",
    count: 1,
  });
  assert.isNull(Facts.parseMergeAnswer(select(), previous, 16000));
});

it("keeps an existing profession in its saved section when only the old ID is selected", () => {
  const current = "## 职业与背景\n- 我是牙医。\n";
  assert.deepStrictEqual(Facts.parseMergeAnswer(select("o2"), { ...blank, current }, 16000), {
    text: current,
    count: 1,
  });
});

it("keeps all handwritten lines outside the 12 facts, gives stated facts priority and counts the final newline", () => {
  const protectedLines = Array.from({ length: 15 }, (_, i) => "- 手写 " + i);
  const batch = Facts.batchMessages([message("a"), message("a"), message("b")])[0]!;
  const candidates = Facts.qualify(
    ["domain", "language", "habits"].flatMap((category) =>
      Array.from({ length: 5 }, (_, i) =>
        observations(batch, i === 4 ? [1] : [1, 2, 3], {
          category,
          kind: i === 4 ? "stated" : "inferred",
          topic: category + i,
          line: category + i,
        }),
      ).flat(),
    ),
  );
  const input = { ...blank, protectedLines, candidates };
  const answer = JSON.stringify({
    language: "zh",
    items: candidates.map(({ id, category }) => ({ id, category })),
  });
  const result = Facts.parseMergeAnswer(answer, input, 16000);
  if (!result || "error" in result) throw new Error("Missing profile");
  assert.strictEqual(result.count, 12);
  assert.isTrue(result.text.startsWith(protectedLines.join("\n") + "\n"));
  assert.include(result.text, "- domain4");
  assert.notInclude(result.text, "- domain3");
  assert.isBelow(result.text.indexOf("## 语言与表达"), result.text.indexOf("## 专业领域"));
  assert.property(Facts.parseMergeAnswer(answer, input, result.text.length - 1)!, "error");
});

it.effect(
  "preserves the saved profile and log when a user run has no facts or invalid extraction",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* ensureVibeBossSchema();
      const entry = yield* TasteStore.create(sql, {
        scene: "uiCopy",
        title: "Active button style",
        avoid: "repetition",
        want: "brevity",
        recallWhen: "writing labels",
      });
      yield* sql`INSERT INTO vibeboss_taste_entries(id,body) VALUES('legacy',${JSON.stringify({ ...entry, id: "legacy", title: "Legacy chat tone", scene: "chat" })})`;
      yield* sql`CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, created_at TEXT, payload_json TEXT, role TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, title TEXT, deleted_at TEXT, payload_json TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('a','Example',NULL,'{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES ('a','1','{"createdBy":"user","text":"Assign the review."}','user')`;
      yield* atomic(
        (yield* Rules.resolvePaths).configPath,
        JSON.stringify({
          version: 2,
          lead: { providerInstanceId: "", note: "" },
          leadRules: "",
          members: [],
          perAgent: {},
          sharedRules: memory,
        }),
      );
      for (const empty of [false, true]) {
        const observed = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
        const found = { ...signal, kind: "stated", evidence: [1] };
        const answers = empty ? [JSON.stringify({ items: [found] }), '{"items":[]}'] : ["broken"];
        const prompts: string[] = [];
        const before = yield* PersonalMemory.getState();
        yield* PersonalMemory.start("generate", "user", {
          modelLabel: "test",
          sql,
          providers: Effect.succeed([]),
          ask: (prompt) => {
            prompts.push(prompt);
            return Effect.withFiber((fiber) =>
              Deferred.succeed(observed, fiber).pipe(
                Effect.as(answers.shift() ?? "unexpected call"),
              ),
            );
          },
        });
        yield* Fiber.await(yield* Deferred.await(observed));
        const after = yield* PersonalMemory.getState();
        assert.deepStrictEqual(answers, []);
        if (empty) {
          assert.include(prompts.at(-1), "Active button style");
          assert.notInclude(prompts.at(-1), "Legacy chat tone");
        }
        assert.isNull(after.running);
        assert.strictEqual(
          after.lastNotice,
          empty ? "未发现符合条件的个人事实，已保留原文。" : null,
        );
        assert.strictEqual(
          after.lastError,
          empty ? null : "模型返回的个人事实列表格式有误，已保留原文。",
        );
        assert.deepStrictEqual(after.log, before.log);
        // A failed run leaves its messages unread; one that found nothing has read them.
        if (empty) assert.isNotNull(after.lastTidyAt);
        else assert.strictEqual(after.lastTidyAt, before.lastTidyAt);
        assert.strictEqual((yield* Rules.readConfig()).sharedRules, memory);
      }
    }).pipe(
      Effect.provide(
        Layer.merge(
          NodeSqliteClient.layer({ filename: ":memory:" }),
          Config.layerTest(".", { prefix: "personal-memory-test-" }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
);

it.effect("starts the automatic tidy at most once a day, whether it finds nothing or fails", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* ensureVibeBossSchema();
    yield* sql`CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, created_at TEXT, payload_json TEXT, role TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, title TEXT, deleted_at TEXT, payload_json TEXT)`;
    yield* atomic(
      (yield* Rules.resolvePaths).configPath,
      JSON.stringify({
        version: 2,
        lead: { providerInstanceId: "", note: "" },
        leadRules: "",
        members: [],
        perAgent: {},
        sharedRules: memory,
        memoryAutoTidy: true,
        memoryApi: { generatorId: ProviderInstanceId.make("test"), model: "test" },
      }),
    );
    const addConversations = (...ids: string[]) =>
      Effect.forEach(ids, (id) =>
        Effect.gen(function* () {
          yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES (${id},'Example',NULL,'{}')`;
          yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES (${id},${id},${JSON.stringify({ createdBy: "user", text: "Message " + id })},'user')`;
        }),
      );
    const run = (answer: string) =>
      Effect.gen(function* () {
        const observed = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
        const prompts: string[] = [];
        yield* PersonalMemory.start("tidy", "daily", {
          modelLabel: "test",
          sql,
          providers: Effect.succeed([]),
          ask: (prompt) => {
            prompts.push(prompt);
            return Effect.withFiber((fiber) =>
              Deferred.succeed(observed, fiber).pipe(Effect.as(answer)),
            );
          },
        });
        yield* Fiber.await(yield* Deferred.await(observed));
        return { state: yield* PersonalMemory.getState(), prompts };
      });

    yield* addConversations("a1", "a2", "a3");
    assert.isTrue(yield* PersonalMemory.tidyDue(sql));
    const nothing = yield* run('{"items":[]}');
    assert.isNull(nothing.state.lastError);
    assert.isNotNull(nothing.state.lastTidyAt);
    yield* addConversations("b1", "b2", "b3");
    yield* TestClock.adjust("23 hours");
    assert.isFalse(yield* PersonalMemory.tidyDue(sql));

    yield* TestClock.adjust("1 hour");
    assert.isTrue(yield* PersonalMemory.tidyDue(sql));
    const failed = yield* run("broken");
    assert.isNotNull(failed.state.lastError);
    assert.strictEqual(failed.state.lastTidyAt, nothing.state.lastTidyAt);
    yield* TestClock.adjust("23 hours");
    assert.isFalse(yield* PersonalMemory.tidyDue(sql));

    // The next day retries what the failed run left unread, and nothing older.
    yield* TestClock.adjust("1 hour");
    assert.isTrue(yield* PersonalMemory.tidyDue(sql));
    const retried = yield* run('{"items":[]}');
    assert.include(retried.prompts[0], "Message b1");
    assert.notInclude(retried.prompts[0], "Message a1");
  }).pipe(
    Effect.provide(
      Layer.merge(
        NodeSqliteClient.layer({ filename: ":memory:" }),
        Config.layerTest(".", { prefix: "personal-memory-daily-test-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  ),
);

it("keeps the end of a declaration within the category budget when another agent has no rules", () => {
  const claude = "甲".repeat(2500) + "昵称是阿榆";
  const text = PersonalMemory.exclusions(
    { leadRules: "", members: [], perAgent: { Claude: claude, Codex: "" } },
    [],
  );
  assert.include(text, claude);
});

it("keeps both declarations at realistic lengths, including the final personal facts", () => {
  const claude = "甲".repeat(5000) + "昵称是阿榆";
  const codex = "乙".repeat(3500) + "每周六赏鸟";
  const text = PersonalMemory.exclusions(
    { leadRules: "", members: [], perAgent: { Claude: claude, Codex: codex } },
    [],
  );
  assert.include(text, claude);
  assert.include(text, codex);
});

it("uses the full declaration budget when the two declarations are just over the limit", () => {
  const short = "短".repeat(6000);
  const long = "长".repeat(18023);
  const text = PersonalMemory.exclusions(
    { leadRules: "", members: [], perAgent: { Claude: long, Codex: short } },
    [],
  );
  const declarations = text.split("Agent declarations:\n")[1]!.split("\n\nDesign preferences:")[0]!;
  assert.strictEqual(declarations, ("Codex: " + short + "\nClaude: " + long).slice(0, 24000));
});

it("reserves space for common rules and all other exclusion sources, including member settings and later agents", () => {
  const member = {
    id: "dispatch",
    name: "Dispatch",
    providerInstanceId: "test-agent",
    model: "sample-model",
    effort: "normal",
    speed: "fast",
    note: "triage notes",
  };
  const text = PersonalMemory.exclusions(
    {
      commonRules: "Common rule." + "z".repeat(9000),
      leadRules: "Lead rule." + "x".repeat(10000),
      members: [member],
      perAgent: { first: "y".repeat(50000), second: "Second declaration." },
    },
    [{ title: "Sample taste", avoid: "Avoid tiny type", want: "Larger labels" }],
  );
  for (const field of [
    "Common rule.",
    "Lead rule.",
    ...Object.values(member),
    "Second declaration.",
    "Sample taste",
    "Avoid tiny type",
    "Larger labels",
  ]) {
    assert.include(text, field);
  }
  assert.include(text, ("Lead rule." + "x".repeat(10000)).slice(0, 8000));
  assert.isAtMost(text.length, 40000);
});
