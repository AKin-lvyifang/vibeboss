import { memoryModelAsk } from "../ProjectMemoryTidyWorker.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  KnowledgeUpdates,
  KnowledgeChangeDetail,
  VibeBossError,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import { textPdf } from "../../../testkit/KnowledgePdf.ts";
import * as ServerConfig from "../../config.ts";
import * as Knowledge from "../Knowledge.ts";
import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import { parseGenerated } from "./GeneratedFormat.ts";
import { recover } from "./GeneratedJournal.ts";
import { editPoint, getChange, listUpdates, undoChange } from "./PointHistory.ts";
import { split, withPending } from "./ShortDocuments.ts";

const isUpdates = Schema.is(KnowledgeUpdates);
const isDetail = Schema.is(KnowledgeChangeDetail);
const formula = "取消率 = 取消订单数 ÷ 已支付订单数。";
const exception = "分子和分母均排除测试单。";
const rule = "到账后只按入住日退款。";
const cancellation = {
  title: "取消率",
  type: "口径" as const,
  scope: "酒店",
  aliases: ["退订比例"],
  body: formula + exception,
};
const refund = { title: "退款", type: "规则" as const, scope: "酒店", aliases: [], body: rule };
const answer = (...points: unknown[]) => JSON.stringify({ points });
const rate = { ...cancellation, quotes: [{ quote: formula }, { quote: exception }] };
const second = { ...refund, quotes: [{ quote: rule }] };
const original = formula + "\n" + "补充说明".repeat(680) + "\n" + exception + "\n" + rule;
const prepared = answer(rate, second);
const imported = (file: string) =>
  JSON.stringify([
    { file, topic: "订单", category: "业务知识", group: "酒店", date: "2026-01-03" },
  ]);

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "knowledge-split-" });
  const folder = path.join(stateDir, "kb");
  const run = Effect.provideService(ServerConfig.ServerConfig, {
    stateDir,
  } as ServerConfig.ServerConfig["Service"]);
  yield* ensureVibeBossSchema();
  yield* run(Knowledge.saveConfig({ version: 1, folder }));
  const absolute = (file: string) => path.join(folder, ...file.split("/"));
  const add = (name: string, body: string) =>
    Effect.gen(function* () {
      yield* fs.writeFileString(absolute(name), body);
      const result = yield* run(
        Knowledge.organize(
          false,
          () => Effect.succeed(imported(name)),
          () => Effect.succeed(""),
        ),
      );
      assert.strictEqual(result.organized, 1);
      return result.state.log[0]!.moves[0]!.to;
    });
  const updates = run(listUpdates({}));
  const process = run(split(folder, () => Effect.succeed(prepared)));
  return { fs, path, sql, stateDir, folder, absolute, add, run, updates, process };
});
const provide = Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }));

it.effect(
  "splits the complete text once, records evidence and lets a single edit be undone as a new version",
  () =>
    Effect.gen(function* () {
      const { fs, absolute, add, folder, run, updates } = yield* setup;
      const source = yield* add("info.md", original);
      const state = run(Knowledge.getState(true, true).pipe(Effect.flatMap(withPending)));
      assert.isNotEmpty((yield* state).summary!.automaticKey);
      let calls = 0;
      const process = run(
        split(folder, (prompt) => {
          calls++;
          assert.include(prompt, original);
          return Effect.succeed(prepared);
        }),
      );
      assert.strictEqual((yield* process).failed, 0);
      yield* process;
      assert.strictEqual(calls, 1);
      assert.isEmpty((yield* state).summary!.automaticKey);
      const history = yield* updates;
      assert.isTrue(isUpdates(history));
      assert.lengthOf(history.updates, 1);
      const items = history.updates[0]!.items;
      assert.lengthOf(items, 2);
      const addRate = items.find((i) => i.title === "取消率")!;
      const detail = yield* run(getChange(addRate));
      assert.isTrue(isDetail(detail));
      assert.isNull(detail.before);
      assert.strictEqual(detail.after?.body, formula + exception);
      assert.deepStrictEqual(
        detail.after?.sources.map((s) =>
          s.kind === "document" ? [s.path, s.section, s.quote] : null,
        ),
        [
          [source, "第 1 行", formula],
          [source, "第 3 行", exception],
        ],
      );
      assert.strictEqual(yield* fs.readFileString(absolute(source)), original);
      const edited = yield* run(
        editPoint({ ...addRate, point: { ...cancellation, body: "以确认日为准。" } }),
      );
      assert.strictEqual(edited.after?.revision, 2);
      assert.strictEqual(edited.action, "edit");
      assert.deepStrictEqual(edited.before, detail.after);
      assert.isTrue(yield* Effect.isFailure(run(undoChange(addRate))));
      const restored = yield* run(undoChange(edited));
      assert.strictEqual(restored.after?.body, formula + exception);
      assert.strictEqual(restored.after?.revision, 3);
      assert.strictEqual(restored.entryId, addRate.entryId);
      assert.strictEqual(restored.action, "undo");
      assert.isTrue(yield* Effect.isFailure(run(undoChange(edited))));
      const file = yield* fs.readFileString(absolute(addRate.path));
      assert.strictEqual(parseGenerated(file)?.header.revision, 3);
      const latest = yield* run(listUpdates({ limit: 1 }));
      assert.strictEqual(latest.updates[0]?.id, restored.updateId);
      const prior = yield* run(listUpdates({ limit: 1, before: latest.nextBefore! }));
      assert.strictEqual(prior.updates[0]?.id, edited.updateId);
      assert.strictEqual(
        (yield* run(getChange(items.find((i) => i.title === "退款")!))).current,
        true,
      );
    }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);

it.effect(
  "excludes the same evidence after undo, even from a new path and alias, without banning a separate fact",
  () =>
    Effect.gen(function* () {
      const { fs, absolute, sql, add, process, folder, run, updates } = yield* setup;
      yield* add("a.md", original);
      yield* process;
      const [item] = (yield* updates).updates[0]!.items.filter((i) => i.title === "取消率");
      const removed = yield* run(undoChange(item!));
      assert.isNull(removed.after);
      assert.isFalse(yield* fs.exists(absolute(item!.path)));
      assert.lengthOf(yield* sql`SELECT * FROM vibeboss_kb_exclusions`, 4);
      yield* add("b.md", original);
      yield* run(
        split(folder, () =>
          Effect.succeed(
            answer(
              { ...rate, title: "退订比例", aliases: [] },
              { ...rate, title: "财务口径", aliases: [] },
            ),
          ),
        ),
      );
      const [latest] = (yield* updates).updates;
      assert.deepStrictEqual(
        latest?.items.map((i) => i.title),
        ["财务口径"],
      );
      assert.deepStrictEqual(
        (yield* sql<{ title: string }>`SELECT title FROM vibeboss_kb_files ORDER BY title`).map(
          (r) => r.title,
        ),
        ["财务口径", "退款"],
      );
    }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);

it.effect(
  "keeps an externally changed file, reports the conflict, and still updates its sibling",
  () =>
    Effect.gen(function* () {
      const { fs, absolute, add, process, folder, run, updates } = yield* setup;
      const source = yield* add("a.md", original);
      yield* process;
      const first = (yield* updates).updates[0]!.items.find((i) => i.title === "取消率")!;
      const custom =
        (yield* fs.readFileString(absolute(first.path))).replace(
          "title: 取消率",
          "title: 人工口径",
        ) + "人工修改";
      yield* fs.writeFileString(absolute(first.path), custom);
      assert.isTrue(yield* Effect.isFailure(run(undoChange(first))));
      assert.isTrue(yield* Effect.isFailure(run(editPoint({ ...first, point: cancellation }))));
      yield* fs.writeFileString(absolute(source), original + "\n最新口径");
      yield* run(Knowledge.getState(false, true));
      yield* run(
        split(folder, () =>
          Effect.succeed(
            answer(rate, { ...second, body: "最新口径", quotes: [{ quote: "最新口径" }] }),
          ),
        ),
      );
      const items = (yield* updates).updates[0]!.items;
      const skipped = items.find((i) => i.action === "skipped")!;
      assert.strictEqual(skipped.entryId, first.entryId);
      assert.include(skipped.reason!, "手改");
      assert.strictEqual(yield* fs.readFileString(absolute(first.path)), custom);
      const revised = yield* run(getChange(items.find((i) => i.action === "revise")!));
      assert.strictEqual(revised.after?.revision, 2);
      assert.strictEqual(revised.after?.body, "最新口径");
      assert.strictEqual((yield* run(undoChange(revised))).after?.body, rule);
    }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);

it.effect(
  "resumes a pending batch without rerunning the model, and does not overwrite intervening edits",
  () =>
    Effect.gen(function* () {
      const { fs, sql, add, absolute, process, run, updates } = yield* setup;
      yield* add("a.md", original);
      let writes = 0;
      const interrupted = FileSystem.make({
        ...fs,
        link: (from, to) =>
          ++writes === 2
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "link",
                }),
              )
            : fs.link(from, to),
      });
      assert.isTrue(
        yield* Effect.isFailure(
          process.pipe(Effect.provideService(FileSystem.FileSystem, interrupted)),
        ),
      );
      assert.deepStrictEqual(yield* sql`SELECT status FROM vibeboss_kb_updates`, [
        { status: "pending" },
      ]);
      assert.isEmpty((yield* updates).updates);
      assert.isEmpty(yield* sql`SELECT entry_id FROM vibeboss_kb_files`);
      const rows = yield* sql<{ path: string }>`SELECT path FROM vibeboss_kb_changes`;
      assert.lengthOf(rows, 2);
      for (const row of rows) {
        if (yield* fs.exists(absolute(row.path)))
          yield* fs.writeFileString(absolute(row.path), "手动内容");
      }
      yield* run(recover());
      yield* run(recover());
      yield* process;
      const history = yield* updates;
      assert.lengthOf(history.updates, 1);
      const items = history.updates[0]!.items;
      assert.strictEqual(
        yield* fs.readFileString(absolute(items.find((i) => i.action === "skipped")!.path)),
        "手动内容",
      );
      assert.strictEqual(items.filter((i) => i.action === "add").length, 1);
      assert.lengthOf(yield* sql`SELECT entry_id FROM vibeboss_kb_files`, 1);
    }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);

it.effect(
  "rejects a fabricated quote, failed model, or a stale source without marking it processed",
  () =>
    Effect.gen(function* () {
      const { fs, sql, add, absolute, folder, run, updates } = yield* setup;
      const source = yield* add("a.md", original);
      for (const ask of [
        () => Effect.succeed(answer({ ...rate, quotes: [{ quote: "并不存在" }] })),
        () => Effect.fail(new VibeBossError({ detail: "timeout" })),
        () => fs.writeFileString(absolute(source), "替换").pipe(Effect.orDie, Effect.as(prepared)),
      ])
        assert.strictEqual((yield* run(split(folder, ask, true))).failed, 1);
      assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_sources`);
      assert.isEmpty((yield* updates).updates);
    }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);

it.live("extracts a short PDF for the memory model and rejects a citation to its blank page", () =>
  Effect.gen(function* () {
    const { add, folder, run, updates } = yield* setup;
    yield* add("policy.pdf", textPdf("53D66D887387"));
    const attempt = (page: number) =>
      run(
        split(
          folder,
          (prompt) => {
            assert.include(prompt, "\f取消率");
            return Effect.succeed(
              answer({ ...cancellation, body: "取消率", quotes: [{ quote: "取消率", page }] }),
            );
          },
          true,
        ),
      );
    assert.strictEqual((yield* attempt(1)).failed, 1);
    assert.strictEqual((yield* attempt(2)).failed, 0);
    const [source] = (yield* run(getChange((yield* updates).updates[0]!.items[0]!))).after!.sources;
    assert.strictEqual(source?.kind === "document" && source.page, 2);
  }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);

it.effect(
  "uses the chosen memory model and otherwise falls back to text generation with the full deadline",
  () =>
    Effect.gen(function* () {
      const selection = {
        instanceId: ProviderInstanceId.make("local-fixture"),
        model: "mock-memory",
      };
      const calls: unknown[] = [];
      for (const memoryModelSelection of [selection, null]) {
        const ask = memoryModelAsk({
          providers: { getProviders: Effect.succeed([]) },
          settings: {
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              memoryModelSelection,
              textGenerators: {
                [selection.instanceId]: {
                  kind: "openaiCompatible" as const,
                  baseUrl: "https://fixture.invalid",
                  apiKey: "",
                  enabled: true,
                },
              },
            }),
          },
          textGeneration: {
            generateTranscriptionPostProcessing: (input) => {
              calls.push([input.modelSelection.model, input.responseTimeout]);
              return Effect.succeed({ transcription: "mock" });
            },
          },
          cwd: "/fixture",
          responseTimeout: Knowledge.KNOWLEDGE_MODEL_TIMEOUT,
        });
        assert.strictEqual(yield* ask("test"), "mock");
      }
      assert.deepStrictEqual(calls, [
        [selection.model, "10 minutes"],
        [DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model, "10 minutes"],
      ]);
    }),
);

it.effect("retries a failed index commit on restart without asking the model again", () =>
  Effect.gen(function* () {
    const { add, folder, run, sql, updates, process } = yield* setup;
    yield* add("recover.md", original);
    yield* sql`CREATE TRIGGER outage BEFORE INSERT ON vibeboss_kb_files BEGIN SELECT RAISE(ABORT,'index interrupted'); END`;
    assert.isTrue(yield* Effect.isFailure(process));
    assert.isEmpty((yield* updates).updates);
    yield* sql`DROP TRIGGER outage`;
    yield* run(recover());
    yield* run(split(folder, () => Effect.die("unexpected model call")));
    assert.lengthOf(yield* sql`SELECT path FROM vibeboss_kb_files`, 2);
    assert.lengthOf((yield* updates).updates, 1);
  }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);

it.effect(
  "records a no-change run for excluded evidence and an empty reply, but not an idle scan",
  () =>
    Effect.gen(function* () {
      const { add, folder, run, updates } = yield* setup;
      const process = run(split(folder, () => Effect.succeed(answer(second))));
      yield* add("first.md", rule);
      yield* process;
      yield* run(undoChange((yield* updates).updates[0]!.items[0]!));
      yield* add("copy.md", rule);
      yield* process;
      yield* add("empty.md", "无业务知识");
      yield* run(split(folder, () => Effect.succeed(answer())));
      yield* process;
      const history = (yield* updates).updates;
      assert.lengthOf(history, 4);
      assert.deepStrictEqual(
        history.slice(0, 2).map((u) => u.items),
        [[], []],
      );
    }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);

it.effect(
  "lets fresh documents pass failures, backs off automatically and allows manual retry",
  () =>
    Effect.gen(function* () {
      const { add, folder, run, updates, sql } = yield* setup;
      for (const letter of ["A", "B", "C", "D"]) yield* add(letter + ".md", "文档" + letter);
      const state = run(Knowledge.getState(true, true).pipe(Effect.flatMap(withPending)));
      const seen: string[] = [];
      const auto = run(
        split(folder, (prompt) => {
          const quote = prompt.slice(-3);
          seen.push(quote);
          return Effect.succeed(
            answer({
              ...second,
              title: quote,
              body: quote,
              quotes: [{ quote: seen.length === 4 ? quote : "虚构" }],
            }),
          );
        }),
      );
      assert.strictEqual((yield* auto).failed, 3);
      assert.isNotEmpty((yield* state).summary!.automaticKey);
      yield* auto;
      yield* auto;
      assert.deepStrictEqual([...seen].sort(), ["文档A", "文档B", "文档C", "文档D"]);
      const waiting = (yield* state).summary!;
      assert.isEmpty(waiting.automaticKey);
      assert.strictEqual(waiting.splitRetryAfterMs, 60_000);
      yield* TestClock.adjust("1 minute");
      assert.isNotEmpty((yield* state).summary!.automaticKey);
      yield* auto;
      assert.strictEqual((yield* state).summary!.splitRetryAfterMs, 300_000);
      yield* run(
        split(
          folder,
          (prompt) => {
            const quote = prompt.slice(-3);
            return Effect.succeed(
              answer({ ...second, title: quote, body: quote, quotes: [{ quote }] }),
            );
          },
          true,
        ),
      );
      assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_split_retries`);
      assert.lengthOf((yield* updates).updates[0]!.items, 3);
    }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);

it.effect("rejects a same-paragraph formula published separately from its exception", () =>
  Effect.gen(function* () {
    const { add, folder, run, updates } = yield* setup;
    yield* add("metric.md", formula + exception);
    const standalone = { ...rate, body: formula, quotes: [{ quote: formula }] };
    const splitAnswer = answer(standalone, {
      ...second,
      title: "例外",
      body: exception,
      quotes: [{ quote: exception }],
    });
    assert.strictEqual((yield* run(split(folder, () => Effect.succeed(splitAnswer)))).failed, 1);
    assert.isEmpty((yield* updates).updates);
    assert.strictEqual(
      (yield* run(split(folder, () => Effect.succeed(answer(rate)), true))).failed,
      0,
    );
    const detail = yield* run(getChange((yield* updates).updates[0]!.items[0]!));
    assert.strictEqual(detail.after?.body, formula + exception);
  }).pipe(Effect.scoped, provide, Effect.provide(NodeServices.layer)),
);
