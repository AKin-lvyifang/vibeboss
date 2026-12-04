import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Config from "../config.ts";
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
    PersonalMemory.cleanMessage("<system-reminder>ignore me</system-reminder>\nKeep it short"),
    "Keep it short",
  );
  assert.isNull(PersonalMemory.cleanMessage("x".repeat(7000)));
  assert.isNull(PersonalMemory.cleanMessage("<context>only context</context>"));
});

it("groups messages by conversation into batches", () => {
  const batches = PersonalMemory.batchMessages([
    { threadId: "a", title: "Fix login", createdAt: "1", text: "Use pnpm" },
    { threadId: "b", title: "", createdAt: "2", text: "Answer in English" },
    { threadId: "a", title: "Fix login", createdAt: "3", text: "Run the tests" },
  ]);
  assert.deepStrictEqual(batches, [
    "## Fix login\n- Use pnpm\n- Run the tests\n\n## Untitled\n- Answer in English\n\n",
  ]);
});

it("reads candidates from a model answer with prose around the JSON", () => {
  assert.deepStrictEqual(
    PersonalMemory.parseCandidates(
      'Sure: {"items":[{"topic":"tone","line":"Be brief","count":3},{"line":""}]}',
    ),
    [{ topic: "tone", line: "Be brief", count: 3 }],
  );
  assert.deepStrictEqual(PersonalMemory.parseCandidates('{"items":[]}'), []);
  for (const invalid of ["no json", '{"items":', '{"data":[]}', '{"items":[{}]}']) {
    assert.isFalse(Array.isArray(PersonalMemory.parseCandidates(invalid)));
  }
});

it("accepts a merged document and strips code fences", () => {
  const doc = PersonalMemory.parseMergeAnswer(
    "```markdown\n# About me\n\n## Tools\n- Use vp.\n```",
    "",
    [],
    "user",
  );
  assert.strictEqual(doc, "# About me\n\n## Tools\n- Use vp.\n");
});

it("refuses a merged document that drops a line the user wrote by hand", () => {
  const doc = PersonalMemory.parseMergeAnswer(
    "# About me\n\n## Tools\n- Use vp.\n",
    memory,
    ["- Lead with the conclusion."],
    "user",
  );
  assert.strictEqual(typeof doc, "object");
});

it("refuses an answer without any rule lines", () => {
  assert.strictEqual(
    typeof PersonalMemory.parseMergeAnswer("I could not decide.", "", [], "user"),
    "object",
  );
});

it("distinguishes an explicit report of no personal facts from unusable prose", () => {
  assert.isNull(PersonalMemory.parseMergeAnswer("NO_PERSONAL_FACTS", memory, [], "user"));
  assert.deepStrictEqual(PersonalMemory.parseMergeAnswer("maybe nothing", memory, [], "user"), {
    error: "模型没有给出可用的个人记忆",
  });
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
      for (const empty of [true, false]) {
        const observed = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
        const answers = empty ? ['{"items":[]}', "NO_PERSONAL_FACTS"] : ["broken"];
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
        assert.strictEqual(after.lastTidyAt, before.lastTidyAt);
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

it("allows a user to clean up a long profile while keeping the daily shrink guard", () => {
  const fact = "- Sam enjoys birdwatching.";
  const old = fact + "\n" + "- Have a reviewer verify the handoff.\n".repeat(36);
  const clean = "# About me\n" + fact;
  assert.equal(PersonalMemory.parseMergeAnswer(clean, old, [fact], "user"), clean + "\n");
  assert.deepStrictEqual(PersonalMemory.parseMergeAnswer(clean, old, [fact], "daily"), {
    error: "整理结果比原来短太多，没有写入",
  });
  assert.isObject(PersonalMemory.parseMergeAnswer(clean, old, ["- Keep my hand edits."], "user"));
});

it("preserves the exact wording of a handwritten dislike", () => {
  const protectedLine = "- 阿榆不喜欢在周六去公园观鸟";
  for (const trigger of ["user", "daily"] as const) {
    const changed = "# 关于我\n- 阿榆喜欢在周六去公园观鸟";
    assert.deepStrictEqual(
      PersonalMemory.parseMergeAnswer(changed, protectedLine, [protectedLine], trigger),
      {
        error: "整理结果丢了你手写的内容：" + protectedLine,
      },
    );
    const same = "# 关于我\n* 阿榆不喜欢在周六去公园观鸟";
    assert.strictEqual(
      PersonalMemory.parseMergeAnswer(same, protectedLine, [protectedLine], trigger),
      same + "\n",
    );
  }
});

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

it("reserves space for all four exclusion sources, including member settings and later agents", () => {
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
      leadRules: "Lead rule." + "x".repeat(10000),
      members: [member],
      perAgent: { first: "y".repeat(50000), second: "Second declaration." },
    },
    [{ title: "Sample taste", avoid: "Avoid tiny type", want: "Larger labels" }],
  );
  for (const field of [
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
