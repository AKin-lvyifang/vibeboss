import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  KnowledgeUpdates,
  KnowledgeOverview,
  KnowledgeOrganizeNowResult,
  MessageId,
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
  threadCreatedEvent,
  messageUpdatedEvent,
} from "../../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../../config.ts";
import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import * as Knowledge from "../Knowledge.ts";
import { setSelection } from "../KnowledgeSelection.ts";
import { searchPassages, readDocument } from "../KnowledgeSearch.ts";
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
  ) => {
    const seq = String(++counter);
    const msg = makeMessage(threadId, MessageId.make("m-" + seq), now, {
      role: "user",
      text,
      ...options,
    });
    return sink.commitCommand({
      threadId: msg.threadId,
      commandId: CommandId.make("cmd-" + seq),
      commandType,
      acceptedAt: now,
      events: [messageUpdatedEvent("event-" + seq, msg)],
      effects: [],
    });
  };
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
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "cancels a stale authorization even after re-enabling, keeps new messages and serializes clicks",
  () =>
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
      assert.strictEqual((yield* Fiber.join(task)).status, "disabled");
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
