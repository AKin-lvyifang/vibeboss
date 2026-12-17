import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  KnowledgeUpdates,
  KnowledgeOverview,
  KnowledgeOrganizeNowResult,
  MessageId,
  RunId,
  ThreadId,
  VibeBossError,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import {
  makePersistenceLayers,
  makeThread,
  makeMessage,
  makeRun,
  runEvent,
  threadCreatedEvent,
  messageUpdatedEvent,
} from "../../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../../config.ts";
import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import * as Knowledge from "../Knowledge.ts";
import { setSelection } from "../KnowledgeSelection.ts";
import { searchPassages, readDocument } from "../KnowledgeSearch.ts";
import { poll } from "./ConversationSchedule.ts";
import { makeRound, startWith } from "./ConversationWorker.ts";
import { recover } from "./GeneratedJournal.ts";
import { getOverview, organizeNow } from "./Conversations.ts";
import { getChange, listUpdates, undoChange } from "./PointHistory.ts";
import * as Seeds from "./Seeds.ts";
import { split } from "./ShortDocuments.ts";

const isKnowledgeOverview = Schema.is(KnowledgeOverview);
const isKnowledgeUpdates = Schema.is(KnowledgeUpdates);
const isKnowledgeOrganizeNowResult = Schema.is(KnowledgeOrganizeNowResult);
const services = Effect.provide(makePersistenceLayers().layerAll);
const rate = {
  title: "取消率",
  type: "口径",
  aliases: ["退订比例"],
  scope: "酒店",
  category: "业务知识",
  body: "按入住日计算。",
};
type Input = {
  seeds: { id: number; text: string }[];
  known: { id: string; title: string; originals: string[] }[];
};
const input = (prompt: string): Input => JSON.parse(prompt.split("\n").at(-1)!);
const answer = (
  data: Input,
  points: unknown[],
  kinds: string[] = data.seeds.map(() => "business"),
) =>
  JSON.stringify({ decisions: data.seeds.map((s, i) => ({ id: s.id, kind: kinds[i] })), points });
const single = (prompt: string) => {
  const data = input(prompt);
  return Effect.succeed(answer(data, [{ ...rate, seeds: [data.seeds[0]!.id] }]));
};
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "knowledge-conversations-" });
  const folder = path.join(stateDir, "kb");
  const run = Effect.provideService(ServerConfig.ServerConfig, {
    stateDir,
  } as ServerConfig.ServerConfig["Service"]);
  yield* run(Knowledge.saveConfig({ version: 1, folder }));
  yield* run(Seeds.start());
  const sink = yield* EventSinkV2;
  const now = yield* DateTime.now;
  const thread = makeThread(ThreadId.make("business"), now);
  const peer = makeThread(ThreadId.make("other"), now, { projectId: thread.projectId });
  const threadId = thread.id;
  const scope = { threadId };
  yield* sink.write({
    events: [threadCreatedEvent("main-created", thread), threadCreatedEvent("peer-created", peer)],
  });
  let counter = 0;
  const select = (
    enabled: boolean,
    categories: readonly string[] | null = null,
    id = threadId,
    asProjectDefault = false,
  ) =>
    run(
      setSelection({
        threadId: id,
        projectId: thread.projectId,
        selection: { enabled, categories },
        asProjectDefault,
      }),
    );
  const send = (
    text: string,
    options: Partial<OrchestrationV2ConversationMessage> = {},
    commandType = "message.dispatch",
  ) =>
    Effect.gen(function* () {
      const sentAt = yield* DateTime.now;
      const seq = String(++counter);
      const msg = makeMessage(threadId, MessageId.make("m-" + seq), sentAt, {
        role: "user",
        text,
        ...options,
      });
      return yield* sink.commitCommand({
        threadId: msg.threadId,
        commandId: CommandId.make("cmd-" + seq),
        commandType,
        acceptedAt: sentAt,
        events: [messageUpdatedEvent("event-" + seq, msg)],
        effects: [],
      });
    });
  const overview = run(getOverview(scope));
  const updates = run(listUpdates({}));
  return { fs, path, sql, folder, thread, peer, run, scope, send, select, overview, updates };
});

it.effect("only captures fresh owner messages when a local category was enabled at dispatch", () =>
  Effect.gen(function* () {
    const { sql, run, scope, thread, peer, send, select, overview } = yield* setup;
    yield* send("关闭时的内容。");
    yield* select(true, []);
    yield* send("只有云端。");
    yield* select(true, ["业务知识"]);
    yield* send("关闭时的内容。", { id: MessageId.make("m-1") });
    yield* send("访客代发。", { senderThreadId: peer.id });
    yield* send("导入。", { creationSource: "provider" });
    yield* send("助手总结。", { role: "assistant", createdBy: "agent" });
    yield* send("机器提示。", {}, "thread.import");
    yield* send("密码：示例\n好的。");
    yield* send("取消率按入住日计算。", { creationSource: "mobile" });
    yield* send(
      "取消率按入住日计算。",
      { id: MessageId.make("m-9") },
      "queued-message.promote-to-steer",
    );
    assert.deepStrictEqual(
      (yield* sql`SELECT text FROM vibeboss_kb_seeds`).map((r) => r.text),
      ["取消率按入住日计算。"],
    );
    assert.strictEqual((yield* overview).pendingCount, 1);
    yield* select(true, ["项目资料"]);
    assert.strictEqual((yield* overview).pendingCount, 0);
    yield* select(false);
    assert.strictEqual(
      (yield* run(organizeNow(scope, () => Effect.die("off")))).status,
      "disabled",
    );
    yield* select(true, ["业务知识"]);
    yield* select(false, null, peer.id, true);
    assert.strictEqual((yield* overview).pendingCount, 1);
    assert.strictEqual(thread.id, scope.threadId);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "classifies mixed sentences in one call, publishes the last wording, and excludes undone evidence",
  () =>
    Effect.gen(function* () {
      const { run, scope, send, select, overview, updates, sql } = yield* setup;
      yield* select(true);
      yield* send("取消率按下单日计算。这个标题太大了。项目本周改版。");
      yield* send("取消率改按入住日计算。免费单还在讨论。");
      assert.isTrue(isKnowledgeOverview(yield* overview));
      assert.strictEqual((yield* overview).pendingCount, 5);
      assert.isEmpty((yield* updates).updates);
      assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_files`);
      let calls = 0;
      const result = yield* run(
        organizeNow(scope, (prompt) => {
          calls++;
          const data = input(prompt);
          assert.lengthOf(data.seeds, 5);
          return Effect.succeed(
            answer(
              data,
              [{ ...rate, seeds: [data.seeds[3]!.id] }],
              ["superseded", "taste", "project", "business", "deferred"],
            ),
          );
        }),
      );
      assert.isTrue(isKnowledgeOrganizeNowResult(result));
      assert.strictEqual(result.status, "committed");
      assert.strictEqual(calls, 1);
      const state = yield* overview;
      assert.strictEqual(state.deferredCount, 1);
      assert.strictEqual(state.pendingCount, 0);
      assert.isTrue(state.lastUpdate?.reworded);
      assert.strictEqual(state.lastUpdate?.notice, "知识库已更新 1 项");
      assert.deepStrictEqual(
        (yield* sql`SELECT text FROM vibeboss_kb_seeds`).map((r) => r.text),
        ["免费单还在讨论。"],
      );
      const history = yield* updates;
      assert.isTrue(isKnowledgeUpdates(history));
      const [item] = history.updates[0]!.items;
      assert.strictEqual(history.updates[0]!.id, result.updateIds[0]);
      assert.deepStrictEqual((yield* run(getChange(item!))).after?.sources, [
        {
          kind: "conversation",
          threadId: scope.threadId,
          messageId: "m-2",
          quote: "取消率改按入住日计算。",
        },
      ]);
      const [hit] = (yield* run(searchPassages("退订比例", 5, ["业务知识"]))).results;
      assert.strictEqual(hit?.text, rate.body);
      assert.include(hit!.cite, "m-2");
      yield* run(undoChange(item!));
      yield* send("取消率改按入住日计算。");
      yield* run(
        organizeNow(scope, (prompt) => {
          const data = input(prompt);
          return Effect.succeed(
            answer(data, [{ ...rate, seeds: [data.seeds.at(-1)!.id] }], ["deferred", "business"]),
          );
        }),
      );
      assert.isEmpty((yield* updates).updates[0]!.items);
      assert.isEmpty((yield* run(searchPassages("退订比例", 5, null))).results);
      const exception = "取消率不计入免费订单。";
      yield* send("取消率改按入住日计算。" + exception);
      const mixed = yield* run(
        organizeNow(scope, (prompt) => {
          const data = input(prompt);
          return Effect.succeed(
            answer(
              data,
              [
                {
                  ...rate,
                  body: "取消率按入住日计算，不计入免费订单。",
                  seeds: data.seeds.slice(1).map((s) => s.id),
                },
              ],
              ["deferred", "business", "business"],
            ),
          );
        }),
      );
      assert.strictEqual(mixed.pendingCount, 1);
      assert.isEmpty((yield* run(searchPassages("退订比例", 5, null))).results);
      const retry = yield* run(
        organizeNow(scope, (prompt) => {
          const data = input(prompt);
          assert.deepStrictEqual(
            data.seeds.map((s) => s.text),
            ["免费单还在讨论。", exception],
          );
          return Effect.succeed(
            answer(
              data,
              [{ ...rate, body: exception, seeds: [data.seeds[1]!.id] }],
              ["deferred", "business"],
            ),
          );
        }),
      );
      assert.strictEqual(retry.pendingCount, 0);
      assert.strictEqual(
        (yield* run(searchPassages("退订比例", 5, null))).results[0]?.text,
        exception,
      );
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect.each(["success", "failure"])(
  "cancels a stale authorization even after re-enabling and provider %s",
  (outcome) =>
    Effect.gen(function* () {
      const { scope, send, select, run, overview, updates } = yield* setup;
      yield* select(true);
      yield* send("取消率按入住日计算。");
      const started = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      const task = yield* run(
        organizeNow(scope, (prompt) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(gate);
            if (outcome === "failure") return yield* new VibeBossError({ detail: "服务忙" });
            return yield* single(prompt);
          }),
        ),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      assert.isTrue((yield* overview).running);
      assert.strictEqual(
        (yield* run(organizeNow({}, () => Effect.die("concurrent")))).status,
        "running",
      );
      yield* select(false);
      yield* send("关着说的话。");
      yield* select(true);
      yield* Deferred.succeed(gate, undefined);
      const cancelled = yield* Fiber.join(task);
      assert.strictEqual(cancelled.status, "disabled");
      assert.strictEqual(cancelled.failedCount, 0);
      assert.isEmpty((yield* updates).updates);
      assert.strictEqual((yield* overview).pendingCount, 1);
      const done = yield* run(
        organizeNow(scope, (prompt) =>
          Effect.gen(function* () {
            assert.notInclude(prompt, "关着说的话");
            yield* send("后到的口径。").pipe(Effect.orDie);
            return yield* single(prompt);
          }),
        ),
      );
      assert.strictEqual(done.status, "committed");
      assert.strictEqual(done.pendingCount, 1);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "retains the original after a fabricated id, a model failure and a ten-minute timeout",
  () =>
    Effect.gen(function* () {
      const { scope, send, select, run, overview, updates } = yield* setup;
      yield* select(true, ["业务知识"]);
      yield* send("取消率按入住日计算。");
      const bad = yield* run(
        organizeNow(scope, (p) => Effect.succeed(answer(input(p), [{ ...rate, seeds: [999] }]))),
      );
      assert.strictEqual(bad.status, "failed");
      const denied = yield* run(
        organizeNow(scope, (p) =>
          Effect.succeed(
            answer(input(p), [{ ...rate, category: "个人知识", seeds: [input(p).seeds[0]!.id] }]),
          ),
        ),
      );
      assert.strictEqual(denied.status, "failed");
      assert.strictEqual(
        (yield* run(
          organizeNow(scope, () => Effect.fail(new VibeBossError({ detail: "offline" }))),
        )).status,
        "failed",
      );
      const started = yield* Deferred.make<void>();
      const task = yield* run(
        organizeNow(scope, () =>
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
        ),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* TestClock.adjust("11 minutes");
      assert.strictEqual((yield* Fiber.join(task)).status, "failed");
      assert.isEmpty((yield* updates).updates);
      assert.strictEqual((yield* overview).pendingCount, 1);
      assert.strictEqual((yield* run(organizeNow(scope, single))).status, "committed");
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect.each(["undo", "replacement", "another correction"])(
  "links a correction to its original and removes the active note on %s",
  (mode) =>
    Effect.gen(function* () {
      const { scope, folder, send, select, run, fs, path } = yield* setup;
      const original = "取消率按下单日计算。";
      yield* fs.writeFileString(path.join(folder, "rates.md"), original);
      const imported = yield* run(
        Knowledge.organize(
          false,
          () =>
            Effect.succeed(
              JSON.stringify([
                {
                  file: "rates.md",
                  topic: "口径",
                  category: "业务知识",
                  group: "酒店",
                  date: "2026-01-03",
                },
              ]),
            ),
          () => Effect.succeed(""),
        ),
      );
      const doc = imported.state.log[0]!.moves[0]!.to;
      yield* run(
        split(folder, () =>
          Effect.succeed(
            JSON.stringify({
              points: [
                {
                  title: rate.title,
                  type: rate.type,
                  scope: rate.scope,
                  aliases: rate.aliases,
                  body: original,
                  quotes: [{ quote: original }],
                },
              ],
            }),
          ),
        ),
      );
      yield* select(true, ["业务知识"]);
      yield* send("取消率改按入住日计算。");
      const result = yield* run(
        organizeNow({}, (p) => {
          const data = input(p);
          assert.deepStrictEqual(data.known[0]!.originals, [original]);
          return Effect.succeed(
            answer(data, [
              { ...rate, seeds: [data.seeds[0]!.id], target: data.known[0]!.id, conflict: true },
            ]),
          );
        }),
      );
      assert.strictEqual(result.status, "committed");
      const [record] = (yield* run(listUpdates({ originalPath: doc }))).updates;
      assert.strictEqual(record!.counts.conflicts, 1);
      assert.strictEqual(record!.counts.revised, 1);
      assert.strictEqual(record!.threadId, scope.threadId);
      const changed = yield* run(getChange(record!.items[0]!));
      assert.strictEqual(changed.corrections[0]!.original, original);
      assert.strictEqual(changed.corrections[0]!.replacement, rate.body);
      assert.strictEqual(changed.before?.body, original);
      assert.strictEqual((yield* run(readDocument(changed.path, ["业务知识"]))).text, rate.body);
      assert.strictEqual(yield* fs.readFileString(path.join(folder, doc)), original);
      if (mode === "another correction") {
        const last = "取消率最终按离店日计算。";
        yield* send(last);
        const corrected = yield* run(
          organizeNow(scope, (prompt) => {
            const data = input(prompt);
            assert.deepStrictEqual(data.known[0]!.originals, [original]);
            return Effect.succeed(
              answer(data, [
                {
                  ...rate,
                  body: last,
                  seeds: [data.seeds[0]!.id],
                  target: changed.entryId,
                  conflict: true,
                },
              ]),
            );
          }),
        );
        assert.strictEqual(corrected.status, "committed");
        const active = (yield* run(listUpdates({ originalPath: doc }))).updates;
        assert.lengthOf(active, 1);
        assert.strictEqual(active[0]!.items[0]!.corrections[0]!.replacement, last);
        assert.strictEqual((yield* run(getChange(changed))).corrections[0]!.replacement, rate.body);
        const restored = yield* run(undoChange(active[0]!.items[0]!));
        assert.deepStrictEqual(restored.corrections, changed.corrections);
        const current = (yield* run(listUpdates({ originalPath: doc, ...scope }))).updates;
        assert.lengthOf(current, 1);
        assert.strictEqual(current[0]!.source, "manual");
        assert.strictEqual(current[0]!.notice, null);
        assert.strictEqual(current[0]!.id, restored.updateId);
        assert.strictEqual((yield* run(getOverview(scope))).totals.points, 1);
        const next = "取消率按支付日计算。";
        yield* send(next);
        const again = yield* run(
          organizeNow(scope, (prompt) => {
            const data = input(prompt);
            assert.deepStrictEqual(data.known[0]!.originals, [original]);
            return Effect.succeed(
              answer(data, [
                {
                  ...rate,
                  body: next,
                  seeds: [data.seeds[0]!.id],
                  target: changed.entryId,
                  conflict: true,
                },
              ]),
            );
          }),
        );
        assert.strictEqual(again.status, "committed");
        const latest = (yield* run(listUpdates({ originalPath: doc }))).updates;
        assert.lengthOf(latest, 1);
        assert.strictEqual(latest[0]!.items[0]!.corrections[0]!.replacement, next);
        assert.strictEqual(yield* fs.readFileString(path.join(folder, doc)), original);
        return;
      }
      if (mode === "replacement") {
        yield* fs.writeFileString(path.join(folder, doc), "原件已换版。");
        assert.isEmpty((yield* run(listUpdates({ originalPath: doc }))).updates);
        assert.strictEqual((yield* run(getChange(changed))).corrections[0]!.original, original);
        return;
      }
      yield* run(undoChange(changed));
      assert.isEmpty((yield* run(listUpdates({ originalPath: doc }))).updates);
      assert.strictEqual((yield* run(readDocument(changed.path, ["业务知识"]))).text, original);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "revalidates inherited links when a target disappears during conversation generation",
  () =>
    Effect.gen(function* () {
      const { scope, folder, send, select, run, fs, path, updates } = yield* setup;
      const quote = "取消率按下单日计算。";
      const rule = "退款核验先看账单。";
      yield* fs.writeFileString(path.join(folder, "rates.md"), quote + rule);
      yield* run(
        Knowledge.organize(
          false,
          () =>
            Effect.succeed(
              JSON.stringify([
                {
                  file: "rates.md",
                  topic: "口径",
                  category: rate.category,
                  group: "酒店",
                  date: "2026-01-03",
                },
              ]),
            ),
          () => Effect.succeed(""),
        ),
      );
      const fields = { type: rate.type, scope: rate.scope, aliases: [] };
      yield* run(
        split(folder, () =>
          Effect.succeed(
            JSON.stringify({
              points: [
                {
                  ...fields,
                  title: rate.title,
                  body: quote,
                  quotes: [{ quote }],
                  relations: [{ relation: "约束", title: "退款核验" }],
                },
                { ...fields, title: "退款核验", body: rule, quotes: [{ quote: rule }] },
              ],
            }),
          ),
        ),
      );
      const items = (yield* updates).updates[0]!.items;
      const target = items.find((i) => i.title === "退款核验")!;
      const source = items.find((i) => i.title === rate.title)!;
      const read = fs.readFileString(path.join(folder, source.path));
      assert.include(yield* read, "约束 → [[" + target.entryId + "]]");
      yield* select(true);
      yield* send("取消率改按入住日计算。");
      const result = yield* run(
        organizeNow(scope, (prompt) => {
          const data = input(prompt);
          return fs.remove(path.join(folder, target.path)).pipe(
            Effect.orDie,
            Effect.as(
              answer(data, [
                {
                  ...rate,
                  target: source.entryId,
                  conflict: true,
                  seeds: [data.seeds[0]!.id],
                },
              ]),
            ),
          );
        }),
      );
      assert.strictEqual(result.status, "committed");
      assert.include(yield* read, rate.body);
      assert.notInclude(yield* read, target.entryId);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("uses inherited grants and keeps thread results separate in a global pass", () =>
  Effect.gen(function* () {
    const { scope, peer, select, send, run, sql } = yield* setup;
    yield* select(true, ["业务知识"], peer.id, true);
    yield* send("取消率按入住日计算。", {}, "thread.create");
    yield* send("项目已决定下周上线。", { threadId: peer.id });
    assert.strictEqual((yield* run(getOverview({}))).pendingCount, 2);
    yield* select(false, null, peer.id, true);
    assert.strictEqual((yield* run(getOverview({}))).pendingCount, 0);
    yield* select(true, ["业务知识"], peer.id, true);
    const calls: string[] = [];
    const result = yield* run(
      organizeNow({}, (prompt) => {
        const data = input(prompt);
        assert.lengthOf(data.seeds, 1);
        const text = data.seeds[0]!.text;
        calls.push(text);
        return text.startsWith("项目")
          ? Effect.succeed(answer(data, [], ["project"]))
          : single(prompt);
      }),
    );
    assert.deepStrictEqual(calls, ["取消率按入住日计算。", "项目已决定下周上线。"]);
    assert.strictEqual(result.status, "committed");
    assert.lengthOf(result.updateIds, 2);
    assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_seeds`);
    const one = yield* run(listUpdates({ ...scope, updateId: result.updateIds[0]! }));
    assert.strictEqual(one.updates[0]!.notice, "知识库已更新 1 项");
    assert.isEmpty((yield* run(listUpdates({ ...scope, updateId: result.updateIds[1]! }))).updates);
    const other = yield* run(getOverview({ threadId: peer.id }));
    assert.strictEqual(other.lastUpdate?.notice, null);
    assert.isEmpty(other.lastUpdate!.items);
    assert.strictEqual(other.totals.points, 0);
    assert.strictEqual((yield* run(getOverview({}))).totals.points, 1);
    yield* select(true, ["项目资料"]);
    assert.strictEqual((yield* run(getOverview(scope))).totals.points, 0);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "keeps a failed thread for retry without blocking another, and never cites a project decision",
  () =>
    Effect.gen(function* () {
      const { scope, peer, select, send, run, overview } = yield* setup;
      yield* select(true, ["业务知识"], peer.id, true);
      yield* send("项目已决定下周上线。");
      yield* send("取消率按入住日计算。", { threadId: peer.id });
      const result = yield* run(
        organizeNow({}, (prompt) => {
          const data = input(prompt);
          return data.seeds[0]!.text.startsWith("项目")
            ? Effect.succeed(answer(data, [{ ...rate, seeds: [data.seeds[0]!.id] }], ["project"]))
            : single(prompt);
        }),
      );
      assert.strictEqual(result.status, "partial");
      assert.strictEqual(result.failedCount, 1);
      assert.strictEqual(result.pendingCount, 1);
      assert.lengthOf(result.updateIds, 1);
      assert.strictEqual((yield* overview).lastUpdate, null);
      const retried = yield* run(
        organizeNow(scope, (prompt) => Effect.succeed(answer(input(prompt), [], ["project"]))),
      );
      assert.strictEqual(retried.status, "committed");
      assert.strictEqual(retried.pendingCount, 0);
      assert.strictEqual((yield* overview).lastUpdate?.notice, null);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "discards a waiting thread's old authorization without disturbing an independent thread",
  () =>
    Effect.gen(function* () {
      const { scope, peer, select, send, run } = yield* setup;
      yield* select(true, ["业务知识"]);
      yield* select(true, ["业务知识"], peer.id);
      yield* send("取消率按入住日计算。");
      yield* send("未成年住客另算。", { threadId: peer.id });
      let calls = 0;
      const batch = yield* run(
        organizeNow({}, (prompt) =>
          Effect.gen(function* () {
            calls++;
            yield* select(false, null, peer.id).pipe(Effect.provide(NodeServices.layer));
            yield* select(true, ["业务知识"], peer.id).pipe(Effect.provide(NodeServices.layer));
            return yield* single(prompt);
          }),
        ),
      );
      assert.strictEqual(calls, 1);
      assert.strictEqual(batch.status, "partial");
      assert.strictEqual(batch.failedCount, 0);
      assert.strictEqual((yield* run(getOverview(scope))).pendingCount, 0);
      assert.strictEqual((yield* run(getOverview({ threadId: peer.id }))).pendingCount, 1);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "keeps a formula with the later exception and protects a hand edit from a subsequent correction",
  () =>
    Effect.gen(function* () {
      const { scope, select, send, run, overview, folder, fs, path } = yield* setup;
      yield* select(true, ["业务知识"]);
      yield* send("取消率是取消数除以总订单数。免费单还在讨论。");
      yield* run(
        organizeNow(scope, (prompt) => {
          const data = input(prompt);
          return Effect.succeed(
            answer(
              data,
              [{ ...rate, body: data.seeds[0]!.text, seeds: [data.seeds[0]!.id] }],
              ["business", "deferred"],
            ),
          );
        }),
      );
      assert.strictEqual((yield* run(organizeNow(scope, single))).status, "empty");
      yield* send("结论是免费单不进分母。");
      const result = yield* run(
        organizeNow(scope, (prompt) => {
          const data = input(prompt);
          assert.lengthOf(data.seeds, 2);
          assert.strictEqual(data.known[0]!.title, rate.title);
          return Effect.succeed(
            answer(
              data,
              [
                {
                  ...rate,
                  body: "取消数除以总订单数，免费单不进分母。",
                  seeds: [data.seeds[1]!.id],
                  target: data.known[0]!.id,
                },
              ],
              ["other", "business"],
            ),
          );
        }),
      );
      assert.strictEqual(result.status, "committed");
      const updated = yield* overview;
      assert.strictEqual(updated.deferredCount, 0);
      assert.strictEqual(updated.lastUpdate?.counts.revised, 1);
      assert.strictEqual(updated.lastUpdate?.reworded, false);
      const file = path.join(folder, updated.lastUpdate!.items[0]!.path);
      const text = yield* fs.readFileString(file);
      assert.include(text, "取消数除以总订单数，免费单不进分母。");
      const manual = text + "\n本人另补了一项例外。\n";
      yield* fs.writeFileString(file, manual);
      yield* send("取消率改成按入住日统计。");
      const updatedAgain = yield* run(organizeNow(scope, single));
      assert.strictEqual(updatedAgain.status, "committed");
      const latest = (yield* overview).lastUpdate!;
      assert.strictEqual(latest.counts.skipped, 1);
      assert.strictEqual(latest.notice, null);
      assert.strictEqual(yield* fs.readFileString(file), manual);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "only dispatches after the last answer and waiting run have both been idle for 30 minutes",
  () =>
    Effect.gen(function* () {
      const { run, scope, send, select, overview, sql } = yield* setup;
      yield* select(true);
      yield* send("取消率按入住日计算。");
      const sink = yield* EventSinkV2;
      const waiting = makeRun(scope.threadId, RunId.make("active"), yield* DateTime.now, {
        status: "waiting",
      });
      yield* sink.write({ events: [runEvent("waiting", "run.created", waiting)] });
      let calls = 0;
      const process = yield* makeRound((prompt) => {
        calls++;
        return single(prompt);
      });
      const tick = run(poll().pipe(Effect.flatMap(process)));
      yield* TestClock.adjust("29 minutes");
      assert.isEmpty(yield* poll());
      yield* TestClock.adjust("1 minute");
      yield* tick;
      assert.strictEqual(calls, 0);
      const completedAt = yield* DateTime.now;
      yield* sink.write({
        events: [
          runEvent(
            "done",
            "run.updated",
            { ...waiting, status: "completed", completedAt },
            completedAt,
          ),
        ],
      });
      yield* TestClock.adjust("29 minutes");
      yield* tick;
      assert.strictEqual(calls, 0);
      yield* send("答复。", { role: "assistant", createdBy: "agent" });
      yield* TestClock.adjust("29 minutes");
      yield* tick;
      assert.strictEqual(calls, 0);
      yield* TestClock.adjust("1 minute");
      yield* tick;
      assert.strictEqual(calls, 1);
      assert.strictEqual((yield* overview).lastUpdate?.notice, "知识库已更新 1 项");
      assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_schedule`);
      yield* tick;
      assert.strictEqual(calls, 1);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "retries after 10, 30 and 120 minutes across restarts without blocking a second thread",
  () =>
    Effect.gen(function* () {
      const { run, scope, peer, select, send, overview, sql } = yield* setup;
      yield* select(true, null, peer.id, true);
      yield* send("等待服务恢复。");
      yield* send("取消率按入住日计算。", { threadId: peer.id });
      let calls = 0;
      const restart = Effect.gen(function* () {
        const process = yield* makeRound((prompt) => {
          if (!input(prompt).seeds[0]!.text.includes("恢复")) return single(prompt);
          calls++;
          return Effect.fail(new VibeBossError({ detail: "服务忙" }));
        });
        yield* run(process(yield* poll()));
      }).pipe(Effect.scoped);
      yield* TestClock.adjust("30 minutes");
      yield* restart;
      assert.strictEqual(calls, 1);
      assert.strictEqual((yield* run(getOverview({ threadId: peer.id }))).pendingCount, 0);
      for (const minutes of [10, 30, 120]) {
        const before = calls;
        yield* TestClock.adjust((minutes - 1) * 60_000);
        yield* restart;
        assert.strictEqual(calls, before);
        yield* TestClock.adjust("1 minute");
        yield* restart;
        assert.strictEqual(calls, before + 1);
      }
      yield* TestClock.adjust("9 days");
      yield* restart;
      assert.strictEqual(calls, 4);
      assert.strictEqual((yield* overview).pendingCount, 1);
      assert.deepStrictEqual(yield* sql`SELECT attempts,next_at FROM vibeboss_kb_schedule`, [
        { attempts: 4, next_at: null },
      ]);
      yield* send("继续补充信息。");
      assert.isEmpty(yield* poll());
      yield* TestClock.adjust("30 minutes");
      yield* restart;
      assert.strictEqual(calls, 5);
      const manual = yield* run(
        organizeNow(scope, (p) => Effect.succeed(answer(input(p), [], ["other", "other"]))),
      );
      assert.strictEqual(manual.status, "committed");
      assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_schedule`);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "expires only unresolved excerpts seven days after the first deferral even when switched off",
  () =>
    Effect.gen(function* () {
      const { run, select, send, sql, overview } = yield* setup;
      yield* select(true);
      yield* send("免费单还在讨论。");
      const process = yield* makeRound((p) =>
        Effect.succeed(
          answer(
            input(p),
            [],
            input(p).seeds.map((_, i) => (i === 0 ? "deferred" : "other")),
          ),
        ),
      );
      yield* TestClock.adjust("30 minutes");
      yield* run(process(yield* poll()));
      assert.strictEqual((yield* overview).deferredCount, 1);
      assert.isEmpty(yield* poll());
      yield* TestClock.adjust("6 days");
      yield* send("没有新结论。");
      yield* TestClock.adjust("30 minutes");
      yield* run(process(yield* poll()));
      yield* send("新说法暂时没整理。");
      yield* TestClock.adjust("1409 minutes");
      yield* poll();
      assert.strictEqual((yield* overview).deferredCount, 1);
      yield* select(false);
      yield* TestClock.adjust("1 minute");
      yield* run(process(yield* poll()));
      assert.deepStrictEqual(yield* sql`SELECT text FROM vibeboss_kb_seeds`, [
        { text: "新说法暂时没整理。" },
      ]);
      const count = yield* sql`SELECT count(*) AS n FROM vibeboss_kb_updates`;
      assert.deepStrictEqual(count, [{ n: 2 }]);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "throws away automatic output if activity resumes, but accepts a four-minute idle result",
  () =>
    Effect.gen(function* () {
      const { run, scope, send, select, overview, sql } = yield* setup;
      yield* select(true);
      yield* send("取消率按入住日计算。");
      yield* TestClock.adjust("30 minutes");
      const started = yield* Deferred.make<void>();
      const process = yield* makeRound((p) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Effect.sleep("4 minutes");
          return yield* single(p);
        }),
      );
      const job = yield* run(process(yield* poll())).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      assert.strictEqual((yield* run(organizeNow(scope, single))).status, "running");
      yield* TestClock.adjust("1 minute");
      yield* send("最新回复。", { role: "assistant", createdBy: "agent" });
      yield* TestClock.adjust("3 minutes");
      yield* Fiber.join(job);
      assert.strictEqual((yield* overview).lastUpdate, null);
      assert.deepStrictEqual(yield* sql`SELECT attempts FROM vibeboss_kb_schedule`, [
        { attempts: 0 },
      ]);
      yield* TestClock.adjust("27 minutes");
      const second = yield* Deferred.make<void>();
      const slow = yield* makeRound((p) =>
        Deferred.succeed(second, undefined).pipe(
          Effect.andThen(Effect.sleep("4 minutes")),
          Effect.andThen(single(p)),
        ),
      );
      const retry = yield* run(slow(yield* poll())).pipe(Effect.forkChild);
      yield* Deferred.await(second);
      yield* TestClock.adjust("4 minutes");
      yield* Fiber.join(retry);
      assert.strictEqual((yield* overview).lastUpdate?.notice, "知识库已更新 1 项");
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "stops a server-owned model request on exit and reclaims the original on activation",
  () =>
    Effect.gen(function* () {
      const { run, send, select, overview, sql } = yield* setup;
      yield* select(true);
      yield* send("取消率按入住日计算。");
      yield* TestClock.adjust("30 minutes");
      const started = yield* Deferred.make<void>();
      let stopped = false;
      yield* Effect.gen(function* () {
        yield* run(
          startWith(() =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  stopped = true;
                }),
              ),
            ),
          ),
        );
        yield* Deferred.await(started);
      }).pipe(Effect.scoped);
      assert.isTrue(stopped);
      assert.isFalse((yield* overview).running);
      assert.strictEqual((yield* overview).pendingCount, 1);
      assert.deepStrictEqual(yield* sql`SELECT attempts FROM vibeboss_kb_schedule`, [
        { attempts: 0 },
      ]);
      const process = yield* makeRound(single);
      yield* run(process(yield* poll()));
      assert.strictEqual((yield* overview).pendingCount, 0);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "keeps raw input while a file write is interrupted, then resumes without a second model call",
  () =>
    Effect.gen(function* () {
      const { run, send, select, fs, overview, sql } = yield* setup;
      yield* select(true);
      yield* send("取消率按入住日计算。");
      yield* TestClock.adjust("30 minutes");
      const writing = yield* Deferred.make<void>();
      const stalled = FileSystem.make({
        ...fs,
        link: () => Deferred.succeed(writing, undefined).pipe(Effect.andThen(Effect.never)),
      });
      let calls = 0;
      const process = yield* makeRound((p) => {
        calls++;
        return single(p);
      });
      const job = yield* run(process(yield* poll())).pipe(
        Effect.provideService(FileSystem.FileSystem, stalled),
        Effect.forkChild,
      );
      yield* Deferred.await(writing);
      yield* Fiber.interrupt(job);
      assert.deepStrictEqual(yield* sql`SELECT text FROM vibeboss_kb_seeds`, [
        { text: "取消率按入住日计算。" },
      ]);
      assert.strictEqual((yield* overview).lastUpdate, null);
      yield* run(recover());
      yield* run(process(yield* poll()));
      assert.strictEqual(calls, 1);
      assert.strictEqual((yield* overview).pendingCount, 0);
      assert.strictEqual((yield* overview).lastUpdate?.notice, "知识库已更新 1 项");
      assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_seed_receipts`);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "does not re-open a disabled or switched library every minute, and wakes it on selection changes",
  () =>
    Effect.gen(function* () {
      const { run, select, folder, path, send, overview, sql, fs } = yield* setup;
      yield* select(true);
      yield* send("取消率按入住日计算。");
      yield* TestClock.adjust("30 minutes");
      let reads = 0;
      let calls = 0;
      let enabled = false;
      const counted = FileSystem.make({
        ...fs,
        readFile: (name) => {
          reads++;
          return fs.readFile(name);
        },
      });
      const process = yield* makeRound(
        (p) => {
          calls++;
          return single(p);
        },
        Effect.sync(() => enabled),
      );
      const tick = run(poll().pipe(Effect.flatMap(process))).pipe(
        Effect.provideService(FileSystem.FileSystem, counted),
      );
      yield* tick;
      assert.strictEqual(reads, 0);
      enabled = true;
      yield* select(false);
      yield* tick;
      assert.isAbove(reads, 0);
      const closed = reads;
      yield* tick;
      assert.strictEqual(reads, closed);
      yield* select(true);
      yield* run(Knowledge.saveConfig({ version: 1, folder: path.join(folder, "..", "other") }));
      yield* tick;
      assert.strictEqual(calls, 0);
      assert.deepStrictEqual(yield* sql`SELECT attempts FROM vibeboss_kb_schedule`, [
        { attempts: 0 },
      ]);
      yield* run(Knowledge.saveConfig({ version: 1, folder }));
      yield* tick;
      assert.strictEqual(calls, 1);
      assert.strictEqual((yield* overview).pendingCount, 0);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("keeps a timed-out automatic input and skips a simultaneous manual run", () =>
  Effect.gen(function* () {
    const { run, scope, send, select, overview, sql } = yield* setup;
    yield* select(true);
    yield* send("取消率按入住日计算。");
    yield* TestClock.adjust("30 minutes");
    const started = yield* Deferred.make<void>();
    const process = yield* makeRound(() =>
      Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    );
    const job = yield* run(process(yield* poll())).pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* TestClock.adjust("10 minutes");
    yield* Fiber.join(job);
    assert.strictEqual((yield* overview).pendingCount, 1);
    assert.isEmpty(yield* poll());
    assert.deepStrictEqual(yield* sql`SELECT attempts FROM vibeboss_kb_schedule`, [
      { attempts: 1 },
    ]);
    yield* TestClock.adjust("10 minutes");
    const gate = yield* Deferred.make<void>();
    const manual = yield* run(
      organizeNow(scope, (p) =>
        Deferred.succeed(gate, undefined).pipe(
          Effect.andThen(Effect.sleep("1 minute")),
          Effect.andThen(single(p)),
        ),
      ),
    ).pipe(Effect.forkChild);
    yield* Deferred.await(gate);
    let attempts = 0;
    const auto = yield* makeRound((p) => {
      attempts++;
      return single(p);
    });
    const due = yield* poll();
    assert.lengthOf(due, 1);
    yield* run(auto(due));
    assert.strictEqual(attempts, 0);
    yield* TestClock.adjust("1 minute");
    assert.strictEqual((yield* Fiber.join(manual)).status, "committed");
    assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_schedule`);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("uses the server timer to dispatch exactly once at the first idle minute", () =>
  Effect.gen(function* () {
    const { run, send, select, overview } = yield* setup;
    yield* select(true);
    yield* send("取消率按入住日计算。");
    const started = yield* Deferred.make<void>();
    let calls = 0;
    yield* run(
      startWith(() =>
        Effect.gen(function* () {
          calls++;
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.never;
        }),
      ),
    );
    yield* TestClock.adjust("29 minutes");
    assert.strictEqual(calls, 0);
    yield* TestClock.adjust("1 minute");
    yield* Deferred.await(started);
    yield* TestClock.adjust("2 minutes");
    assert.strictEqual(calls, 1);
    assert.isTrue((yield* overview).running);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect.each(["owner", "other"])("returns recovered update ids only in scope for %s", (who) =>
  Effect.gen(function* () {
    const { run, send, select, sql, overview, scope, peer } = yield* setup;
    yield* select(true, null, peer.id, true);
    yield* send("取消率按入住日计算。");
    yield* sql`CREATE TRIGGER outage BEFORE INSERT ON vibeboss_kb_files BEGIN SELECT RAISE(ABORT,'index interrupted'); END`;
    assert.strictEqual((yield* run(organizeNow(scope, single))).status, "failed");
    yield* sql`DROP TRIGGER outage`;
    const owner = who === "owner";
    const result = yield* run(
      organizeNow(owner ? scope : { threadId: peer.id }, () =>
        Effect.die("unexpected second request"),
      ),
    );
    const id = (yield* overview).lastUpdate!.id;
    assert.strictEqual(result.status, owner ? "committed" : "empty");
    assert.deepStrictEqual(result.updateIds, owner ? [id] : []);
    assert.strictEqual(result.pendingCount, 0);
    assert.strictEqual((yield* run(organizeNow(scope, single))).status, "empty");
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("backs off repeated index recovery failures without asking again", () =>
  Effect.gen(function* () {
    const { run, send, select, sql, overview } = yield* setup;
    yield* select(true);
    yield* send("取消率按入住日计算。");
    yield* TestClock.adjust("30 minutes");
    let calls = 0;
    const process = yield* makeRound((prompt) => {
      calls++;
      return single(prompt);
    });
    const check = run(poll().pipe(Effect.flatMap(process)));
    yield* sql`CREATE TRIGGER outage BEFORE INSERT ON vibeboss_kb_files BEGIN SELECT RAISE(ABORT,'index interrupted'); END`;
    yield* check;
    assert.isEmpty(yield* poll());
    yield* TestClock.adjust("10 minutes");
    yield* check;
    assert.strictEqual((yield* overview).pendingCount, 1);
    assert.isEmpty(yield* poll());
    yield* sql`DROP TRIGGER outage`;
    yield* TestClock.adjust("29 minutes");
    yield* check;
    assert.strictEqual((yield* overview).pendingCount, 1);
    yield* TestClock.adjust("1 minute");
    yield* check;
    assert.strictEqual((yield* overview).pendingCount, 0);
    assert.strictEqual(calls, 1);
    assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_seed_receipts`);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("does not charge a failed automatic request after a folder switch", () =>
  Effect.gen(function* () {
    const { run, send, select, sql, folder, path, overview } = yield* setup;
    yield* select(true);
    yield* send("取消率按入住日计算。");
    yield* TestClock.adjust("30 minutes");
    const started = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const process = yield* makeRound(() =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(gate)),
        Effect.andThen(Effect.fail(new VibeBossError({ detail: "服务忙" }))),
      ),
    );
    const job = yield* run(process(yield* poll())).pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* run(Knowledge.saveConfig({ version: 1, folder: path.join(folder, "..", "other") }));
    yield* Deferred.succeed(gate, undefined);
    yield* Fiber.join(job);
    assert.deepStrictEqual(yield* sql`SELECT attempts FROM vibeboss_kb_schedule`, [
      { attempts: 0 },
    ]);
    yield* run(Knowledge.saveConfig({ version: 1, folder }));
    const retry = yield* makeRound(single);
    yield* run(retry(yield* poll()));
    assert.strictEqual((yield* overview).pendingCount, 0);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);
