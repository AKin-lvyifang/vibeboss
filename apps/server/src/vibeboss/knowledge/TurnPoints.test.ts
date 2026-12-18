import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { RunAttemptId, RunId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import { ensureVibeBossSchema } from "../VibeBossSchema.ts";
import * as TurnMemory from "../TurnMemory.ts";
import { digest, renderGenerated, type Header } from "./GeneratedFormat.ts";
import { identifyLibrary, rebuild } from "./GeneratedIndex.ts";
import { prepare } from "./TurnDelivery.ts";
import { candidates, pack } from "./TurnPoints.ts";

const services = Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }));
const setup = Effect.gen(function* () {
  yield* ensureVibeBossSchema();
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "turn-points-" }));
  const library = yield* identifyLibrary(root);
  const write = Effect.fn(function* (
    title: string,
    body: string,
    options: {
      category?: string;
      aliases?: string[];
      scope?: string;
      id?: string;
      revision?: number;
      sources?: Header["sources"];
    } = {},
  ) {
    const dir = root + "/" + (options.category ?? "业务知识") + "/生成文档/知识点";
    yield* fs.makeDirectory(dir, { recursive: true });
    const result = renderGenerated(
      {
        kind: "point",
        title,
        type: "口径",
        aliases: options.aliases ?? [],
        scope: options.scope ?? "酒店",
        revision: options.revision ?? 1,
        ...(options.id ? { id: options.id } : {}),
        sources: options.sources ?? [
          {
            kind: "conversation",
            threadId: "business",
            messageId: "message-1",
            quote: "不放进提示的原话",
          },
        ],
      },
      body,
    );
    const path = dir + "/" + title + ".md";
    yield* fs.writeFileString(path, result.text);
    return { ...result, path };
  });
  const find = (text: string, judge = false, categories = ["业务知识"], previous = "") =>
    candidates({ library, categories }, text, previous, judge);
  return { sql, fs, root, write, library, find };
});

it.effect(
  "matches normalized phrases and boundaries, suppresses negation and disambiguates within the grant",
  () =>
    Effect.gen(function* () {
      const { write, find, root } = yield* setup;
      const hotel = yield* write("取消率", "间夜数口径", {
        aliases: ["退订比例", "CR", "取消", "率"],
      });
      yield* write("流量", "浏览数", { aliases: ["PV"] });
      yield* write("取消率", "机票数口径", {
        category: "交通",
        scope: "机票",
        aliases: ["退订比例"],
      });
      yield* rebuild(root);
      for (const text of [
        "请看退 订 比 例",
        "本周 ＣＲ 如何",
        "前文".repeat(900) + "退订比例怎么算？",
      ]) {
        assert.deepStrictEqual(
          (yield* find(text)).map((g) => g.id),
          [hotel.id],
        );
      }
      for (const text of [
        "SCORE CRX ipv6",
        "不看取消率，只算成交额",
        "率",
        "间夜数",
        "退订比例先不用",
      ]) {
        assert.lengthOf(yield* find(text), 0);
      }
      assert.lengthOf(yield* find("间夜数", true), 1);
      assert.lengthOf(yield* find("退订比例", false, []), 0);
      const all = ["业务知识", "交通"];
      assert.lengthOf(yield* find("退订比例", false, all), 0);
      assert.strictEqual((yield* find("酒店退订比例", false, all))[0]?.id, hotel.id);
      assert.strictEqual((yield* find("退订比例", false, all, "先对比酒店"))[0]?.id, hotel.id);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "replaces a retired name, adds the outgoing constraint atomically and refuses missing or conflicted evidence",
  () =>
    Effect.gen(function* () {
      const { fs, root, write, find } = yield* setup;
      const old = yield* write("旧撤单率", "失效口径");
      const exception = yield* write("排除项", "不含测试订单");
      const current = yield* write(
        "取消率",
        `取消订单除以总订单\n取代 → [[${old.id}]]\n约束 → [[${exception.id}]]`,
      );
      yield* rebuild(root);
      const groups = yield* find("旧撤单率");
      const full = pack(groups, new Map(), 1600, 9999);
      assert.deepStrictEqual(
        full.selected.map((p) => p.entry_id),
        [current.id, exception.id],
      );
      assert.include(full.note, "不含测试订单");
      assert.notInclude(full.note, "失效口径");
      assert.notInclude(full.note, "不放进提示的原话");
      assert.isEmpty(pack(groups, new Map(), full.note.length - 1, 9999).selected);
      assert.isEmpty(
        pack(groups, new Map(), 1600, new TextEncoder().encode(full.note).length - 1).selected,
      );
      yield* fs.writeFileString(exception.path + ".md", exception.text);
      assert.lengthOf(yield* find("旧撤单率"), 0);
      yield* fs.remove(exception.path + ".md");
      yield* fs.remove(exception.path);
      assert.lengthOf(yield* find("旧撤单率"), 0);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "never exposes a stale original or follows a replacement outside the current category",
  () =>
    Effect.gen(function* () {
      const { fs, root, write, find } = yield* setup;
      const old = yield* write("旧口径", "旧口径正文");
      yield* write("新口径", `新口径正文\n取代 → [[${old.id}]]`, { category: "隔离" });
      const doc = "业务知识/手册.md";
      const text = "仅含成功支付的订单。";
      yield* fs.writeFileString(root + "/" + doc, text);
      yield* write("支付规则", text, {
        sources: [
          { kind: "document", path: doc, revision: "sha256:" + digest(text), quote: text, page: 3 },
        ],
      });
      yield* rebuild(root);
      assert.lengthOf(yield* find("旧口径"), 0);
      assert.lengthOf(yield* find("新口径"), 0);
      assert.include((yield* find("支付规则"))[0]!.points[0]!.cite, "第 3 页");
      yield* fs.remove(root + "/" + doc);
      assert.lengthOf(yield* find("支付规则", true), 0);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "packs at most three direct and five total hits within both shared caps including the separator",
  () =>
    Effect.gen(function* () {
      const { write, root, find } = yield* setup;
      const a = yield* write("限制甲", "不含测试订单");
      const b = yield* write("限制乙", "不含未支付订单");
      const names = ["取消订单口径", "退款率", "拒单率", "支付率"];
      for (const name of names)
        yield* write(name, `有效订单\n约束 → [[${a.id}]]\n约束 → [[${b.id}]]`);
      yield* rebuild(root);
      const groups = yield* find(names.join("、"));
      assert.lengthOf(groups, 4);
      const space = TurnMemory.budget();
      const taste = "偏".repeat(2000);
      const full = pack(groups, new Map(), space.knowledge(taste), 12000);
      assert.lengthOf(full.selected, 5);
      assert.lengthOf(
        full.selected.filter((p) => names.includes(p.title)),
        3,
      );
      const first = pack(groups.slice(0, 1), new Map(), 1600, 12000);
      groups[0]!.points[0]!.body += "文".repeat(1598 - first.note.length);
      const exact = pack(groups.slice(0, 1), new Map(), space.knowledge(taste), 12000);
      assert.strictEqual([taste, exact.note].join("\n\n").length, 3600);
      groups[0]!.points[0]!.body += "字";
      assert.isEmpty(pack(groups.slice(0, 1), new Map(), space.knowledge(taste), 12000).selected);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "only suppresses a version accepted in this native context and retracts the exact retry",
  () =>
    Effect.gen(function* () {
      const { sql, write, library, root, find } = yield* setup;
      const original = yield* write("取消率", "旧版");
      yield* rebuild(root);
      const groups = yield* find("取消率");
      const launch = {
        run: { id: RunId.make("r1"), threadId: ThreadId.make("t1") },
        attemptId: RunAttemptId.make("a1"),
        boundary: 0,
      };
      const target = {
        attemptId: "a1",
        providerThreadId: "provider",
        nativeThreadId: "native",
        compactionId: null,
        resetRunId: null,
      };
      const ready = prepare(sql, library.key, launch, { target }, groups, "name", 0, () => true);
      const send = (yield* ready)!(1600, 5000)!;
      const rows = sql`SELECT entry_id FROM vibeboss_kb_deliveries`;
      assert.isEmpty(yield* rows);
      yield* send.accepted;
      yield* send.accepted;
      assert.lengthOf(yield* rows, 1);
      const next = Effect.fn(function* (
        overrides: Partial<NonNullable<Parameters<typeof prepare>[3]["target"]>> = {},
        priorAttempts: Record<string, string> = { r1: "a1" },
        boundary = 0,
      ) {
        const picks = yield* prepare(
          sql,
          library.key,
          {
            ...launch,
            boundary,
            run: { ...launch.run, id: RunId.make("r2") },
            attemptId: RunAttemptId.make("a2"),
          },
          { priorAttempts, target: { ...target, attemptId: "a2", ...overrides } },
          yield* find("取消率"),
          "name",
          0,
          () => true,
        );
        return picks?.(1600, 5000) ?? null;
      });
      assert.isNull(yield* next());
      assert.isNotNull(yield* next({ nativeThreadId: "new" }));
      assert.isNotNull(yield* next({ providerThreadId: "new" }));
      assert.isNotNull(yield* next({ compactionId: "compacted" }));
      assert.isNotNull(yield* next({ resetRunId: "reset" }));
      assert.isNotNull(yield* next({}, { r1: "other" }));
      assert.isNotNull(yield* next({}, undefined, 1));
      const retry = (yield* ready)!(1600, 5000)!;
      yield* retry.accepted;
      yield* send.dropped;
      yield* send.dropped;
      assert.lengthOf(yield* rows, 1);
      assert.isNull(yield* next());
      yield* write("取消率", "新版", { id: original.id, revision: 2 });
      yield* rebuild(root);
      assert.include((yield* next())!.note, "新版");
      yield* retry.dropped;
      yield* retry.accepted;
      assert.isEmpty(yield* rows);
      const pending = (yield* prepare(
        sql,
        library.key,
        launch,
        { target },
        yield* find("取消率"),
        "name",
        0,
        () => true,
      ))!(1600, 5000)!;
      yield* pending.pending!(launch.attemptId);
      assert.isNotNull(yield* next());
      yield* pending.dropped;
      assert.isEmpty(yield* rows);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);
