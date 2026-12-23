import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  KnowledgeChangeDetail,
  KnowledgeUpdates,
  KnowledgeOverview,
  KnowledgeOrganizeNowResult,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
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
  makeThread,
  makeMessage,
  makeRun,
  makeDynamicToolItem,
  turnItemUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  messageUpdatedEvent,
} from "../../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../../testkit/PersistenceLayers.ts";
import * as ServerConfig from "../../config.ts";
import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import * as Knowledge from "../Knowledge.ts";
import { setSelection } from "../KnowledgeSelection.ts";
import { searchPassages, readDocument } from "../KnowledgeSearch.ts";
import { poll } from "./ConversationSchedule.ts";
import { makeRound, startWith } from "./ConversationWorker.ts";
import { candidates, pack } from "./TurnPoints.ts";
import { parseGenerated } from "./GeneratedFormat.ts";
import { recover } from "./GeneratedJournal.ts";
import { getOverview, organizeNow } from "./Conversations.ts";
import { editPoint, editTopic, getChange, listUpdates, undoChange } from "./PointHistory.ts";
import * as Seeds from "./Seeds.ts";
import { split } from "./ShortDocuments.ts";

const isKnowledgeOverview = Schema.is(KnowledgeOverview);
const isChange = Schema.is(KnowledgeChangeDetail);
const isKnowledgeUpdates = Schema.is(KnowledgeUpdates);
const isKnowledgeOrganizeNowResult = Schema.is(KnowledgeOrganizeNowResult);
const services = Effect.provide(makePersistenceLayers().layerAll);
const rate = {
  title: "取消率",
  type: "口径" as const,
  aliases: ["退订比例"],
  scope: "酒店",
  category: "业务知识",
  body: "按入住日计算。",
};
type Input = {
  seeds: { id: number; text: string; role: "user" | "assistant"; truncated?: boolean }[];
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
  const reply = (
    text: string,
    options: {
      threadId?: ThreadId;
      status?: "completed" | "interrupted" | "failed";
      noise?: boolean;
      unphased?: boolean;
    } = {},
  ) =>
    Effect.gen(function* () {
      const id = options.threadId ?? threadId;
      yield* TestClock.adjust("1 second");
      const at = yield* DateTime.now;
      const run = makeRun(id, RunId.make("r-" + counter), at, {
        ordinal: counter,
        userMessageId: MessageId.make("m-" + counter),
        status: options.status ?? "completed",
      });
      const item: Extract<OrchestrationV2TurnItem, { type: "assistant_message" }> = {
        id: TurnItemId.make("i-" + counter),
        threadId: id,
        runId: run.id,
        type: "assistant_message",
        messageId: MessageId.make("a-" + counter),
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        parentItemId: null,
        nativeItemRef: null,
        title: null,
        ordinal: 1,
        text,
        ...(options.unphased ? {} : { phase: "final_answer" as const }),
        streaming: false,
        status: "completed",
        startedAt: at,
        updatedAt: at,
        completedAt: at,
      };
      const noise = options.noise
        ? [
            turnItemUpdatedEvent("comment-" + counter, {
              ...item,
              id: TurnItemId.make("comment-" + counter),
              text: "还在查。",
              phase: "commentary",
              ordinal: 2,
            }),
            turnItemUpdatedEvent(
              "tool-" + counter,
              makeDynamicToolItem(id, TurnItemId.make("tool-" + counter), at, {
                runId: run.id,
                ordinal: 3,
                output: { text: "工具结果。" },
              }),
            ),
            turnItemUpdatedEvent("async-" + counter, {
              ...item,
              id: TurnItemId.make("async-" + counter),
              text: "通知。",
              delivery: "async",
              ordinal: 4,
            }),
            turnItemUpdatedEvent("progress-" + counter, {
              ...item,
              id: TurnItemId.make("progress-" + counter),
              text: "中间结果。",
              phase: "partial_answer",
              ordinal: 5,
            }),
          ]
        : [];
      yield* sink.write({
        events: [
          runEvent("begin-" + counter, "run.created", {
            ...run,
            status: "running",
            completedAt: null,
          }),
          turnItemUpdatedEvent("answer-" + counter, item),
          ...noise,
          runEvent("end-" + counter, "run.updated", run),
        ],
      });
      yield* TestClock.adjust("1 second");
      return run;
    });
  const overview = run(getOverview(scope));
  const updates = run(listUpdates({}));
  return {
    fs,
    path,
    sql,
    folder,
    thread,
    peer,
    run,
    scope,
    send,
    reply,
    select,
    overview,
    updates,
  };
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
        assert.strictEqual(current[0]!.counts.revised, 1);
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

const topicName = "酒店取消规则";
const fieldsFor = (title: string, body: string, category = rate.category, scope = rate.scope) => ({
  ...rate,
  title,
  body,
  category,
  scope,
  aliases: [],
  topic: topicName,
});
const examples = [
  fieldsFor("免费期", "入住前一天可以免费取消。"),
  fieldsFor("逾期费", "逾期取消扣首晚。"),
  fieldsFor("退款时效", "退款三个工作日到账。"),
];

const topicSetup = Effect.gen(function* () {
  const env = yield* setup;
  const { run, scope, select, send } = env;
  yield* select(true);
  let calls = 0;
  const submit = (...points: ReturnType<typeof fieldsFor>[]) =>
    Effect.gen(function* () {
      for (const point of points) yield* send(point.title + "规定" + point.body);
      const result = yield* run(
        organizeNow(scope, (p) => {
          calls++;
          const data = input(p);
          assert.lengthOf(data.seeds, points.length);
          return Effect.succeed(
            answer(
              data,
              points.map((point, i) => ({ ...point, seeds: [data.seeds[i]!.id] })),
            ),
          );
        }),
      );
      assert.strictEqual(result.status, "committed");
      return (yield* run(listUpdates({ updateId: result.updateIds[0]! }))).updates[0]!;
    });
  const state = run(Knowledge.getState(false, true));
  return { ...env, state, submit, calls: () => calls };
});

it.effect(
  "creates one topic at three distinct conversation points, updates and retires it with the members",
  () =>
    Effect.gen(function* () {
      const { submit, run, state, calls, overview, folder, path, fs } = yield* topicSetup;
      const first = yield* submit(...examples.slice(0, 2));
      assert.strictEqual(first.items.length, 2);
      yield* submit(fieldsFor("免费期", "入住前两天可以免费取消。"));
      yield* submit(
        fieldsFor("改期费", "改期另收费用。", "个人知识"),
        fieldsFor("押金", "押金不予退回。", rate.category, "长租"),
      );
      assert.isEmpty((yield* state).docs);
      const third = yield* submit(examples[2]!);
      assert.strictEqual(calls(), 4);
      assert.strictEqual(third.notice, "知识库已更新 2 项");
      const topic = third.items.find((i) => i.kind === "topic")!;
      assert.match(topic.entryId, /^T-/);
      assert.include(topic.path, "业务知识/生成文档/主题/");
      const detail = yield* run(getChange(topic));
      assert.isTrue(isChange(detail));
      assert.lengthOf(detail.topic!.after!.sources, 3);
      const file = path.join(folder, topic.path);
      const text = yield* fs.readFileString(file);
      assert.include(text, "入住前两天可以免费取消。");
      assert.notInclude(text, "押金");
      assert.lengthOf(text.match(/来源 → \[\[K-/gu) ?? [], 3);
      assert.strictEqual((yield* overview).totals.topics, 1);
      const doc = (yield* state).docs[0]!;
      assert.strictEqual(doc.generated!.id, topic.entryId);
      assert.lengthOf(doc.generated!.points, 3);
      assert.strictEqual(
        (yield* run(Knowledge.listDocuments({ query: topicName }))).docs[0]?.path,
        topic.path,
      );
      const member = third.items.find((i) => i.kind === "point")!;
      const changed = yield* run(
        editPoint({
          ...member,
          point: { ...rate, title: "退款时效", aliases: [], body: "退款五个工作日到账。" },
        }),
      );
      assert.include(yield* fs.readFileString(file), "退款五个工作日到账。");
      yield* run(undoChange(changed));
      assert.include(yield* fs.readFileString(file), examples[2]!.body);
      const latest = yield* submit(fieldsFor("免赔", "行程取消可以免赔。"));
      yield* run(undoChange(latest.items.find((i) => i.kind === "point")!));
      assert.notInclude(yield* fs.readFileString(file), "行程取消可以免赔。");
      yield* run(undoChange(first.items.find((i) => i.title === "逾期费")!));
      assert.lengthOf((yield* state).docs[0]!.generated!.points, 2);
      for (const p of (yield* state).docs[0]!.generated!.points)
        yield* fs.remove(path.join(folder, p.path));
      const before = yield* fs.readFileString(file);
      assert.isEmpty((yield* state).docs);
      assert.strictEqual(yield* fs.readFileString(file), before);
      assert.strictEqual((yield* run(getOverview({}))).totals.topics, 0);
      assert.strictEqual((yield* run(organizeNow({}, null))).status, "committed");
      assert.isFalse(yield* fs.exists(file));
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("catches up a restored topic in the undo batch, never in a fresh state read", () =>
  Effect.gen(function* () {
    const { submit, run, state, folder, path, fs } = yield* topicSetup;
    const topic = (yield* submit(...examples)).items.find((item) => item.kind === "topic")!;
    const file = path.join(folder, topic.path);
    const edit = yield* run(editTopic({ ...topic, topic: { title: topicName, body: "手改版。" } }));
    const extra = fieldsFor("免赔", "行程取消可以免赔。");
    yield* submit(extra);
    const restored = yield* run(undoChange(edit));
    const before = yield* fs.readFileString(file);
    const docs = (yield* state).docs;
    assert.strictEqual(yield* fs.readFileString(file), before);
    assert.include(before, extra.body);
    assert.strictEqual(docs[0]?.generated?.updateId, restored.updateId);
    assert.lengthOf(docs[0]!.generated!.points, 4);
    assert.strictEqual((yield* run(getOverview({}))).totals.updates, 4);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "counts a restored topic as one manual revision outside the generating conversation",
  () =>
    Effect.gen(function* () {
      const { submit, run, scope, overview, sql } = yield* topicSetup;
      const batch = yield* submit(...examples);
      const topic = batch.items.find((i) => i.kind === "topic")!;
      const edit = yield* run(
        editTopic({ ...topic, topic: { title: "我的取消规则", body: "手动修改了退款时效。" } }),
      );
      const restored = yield* run(undoChange(edit));
      assert.strictEqual(restored.topic?.after?.revision, 3);
      const updateId = restored.updateId;
      const checkHistory = Effect.gen(function* () {
        const record = (yield* run(listUpdates({ updateId }))).updates[0]!;
        assert.strictEqual(record.source, "manual");
        assert.strictEqual(record.notice, null);
        assert.strictEqual(record.items[0]!.action, "undo");
        assert.strictEqual(record.items[0]!.title, topicName);
        const { threadId, threadTitle, projectId, projectTitle, counts } = record;
        assert.deepStrictEqual(
          { threadId, threadTitle, projectId, projectTitle, counts },
          {
            threadId: null,
            threadTitle: null,
            projectId: null,
            projectTitle: null,
            counts: { added: 0, revised: 1, topics: 1, conflicts: 0, skipped: 0, deferred: 0 },
          },
        );
        assert.isEmpty((yield* run(listUpdates({ ...scope, updateId }))).updates);
        const scoped = yield* overview;
        assert.strictEqual(scoped.totals.updates, 1);
        assert.strictEqual(scoped.lastUpdate?.id, batch.id);
        assert.strictEqual(scoped.totals.topics, 0);
        const global = yield* run(getOverview({}));
        assert.strictEqual(global.totals.updates, 3);
        assert.strictEqual(global.totals.topics, 1);
        assert.strictEqual(global.lastUpdate?.id, updateId);
      });
      yield* checkHistory;
      // Older versions copied the triggering thread onto the manual restore.
      yield* sql`INSERT INTO vibeboss_kb_conversations(library,update_id,thread_id,thread_title,project_id,project_title,deferred,reworded)
        SELECT library,${updateId},thread_id,thread_title,project_id,project_title,0,0
        FROM vibeboss_kb_conversations WHERE update_id=${batch.id}`;
      yield* checkHistory;
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect.each(["external", "editor", "undo"])(
  "protects a topic after %s and keeps its points independent",
  (mode) =>
    Effect.gen(function* () {
      const { submit, run, state, overview, folder, path, fs } = yield* topicSetup;
      const batch = yield* submit(...examples);
      const item = batch.items.find((i) => i.kind === "topic")!;
      const file = path.join(folder, item.path);
      if (mode === "undo") {
        const undo = yield* run(undoChange(item));
        assert.strictEqual(undo.topic?.after, null);
        const [removal] = (yield* run(listUpdates({ updateId: undo.updateId }))).updates;
        assert.strictEqual(removal!.counts.revised, 0);
        assert.isEmpty((yield* state).docs);
        assert.strictEqual((yield* overview).totals.points, 3);
        yield* submit(fieldsFor("保证金", "保证金为三百元。", "个人知识"));
        assert.isEmpty((yield* state).docs);
        yield* submit(fieldsFor("退房", "退房时间为中午。"));
        assert.lengthOf((yield* state).docs, 1);
        return;
      }
      const manual = "方哥手改的主题，保留这段内容。";
      if (mode === "editor") {
        const edit = yield* run(
          editTopic({ ...item, topic: { title: "我的取消规则", body: manual } }),
        );
        assert.strictEqual(edit.topic?.after?.body, manual);
        assert.strictEqual(edit.topic?.before?.revision, 1);
        assert.isTrue(yield* Effect.isFailure(run(editPoint({ ...edit, point: rate }))));
      } else yield* fs.writeFileString(file, (yield* fs.readFileString(file)) + manual);
      const frozen = yield* fs.readFileString(file);
      const next = yield* submit(fieldsFor("退款时效", "改成七个工作日到账。"));
      assert.strictEqual(next.items.find((i) => i.kind === "topic")?.reason, "已手改，未更新");
      assert.strictEqual(next.notice, "知识库已更新 1 项");
      assert.isTrue((yield* state).docs[0]!.generated!.protected);
      assert.strictEqual(yield* fs.readFileString(file), frozen);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect.each(["app", "external"])(
  "keeps a frozen topic visible until its final reference is withdrawn (%s)",
  (editor) =>
    Effect.gen(function* () {
      const { submit, run, state, folder, path, fs } = yield* topicSetup;
      const batch = yield* submit(...examples);
      const item = batch.items.find((i) => i.kind === "topic")!;
      const file = path.join(folder, item.path);
      const manual = "人工保留的特殊条款。";
      if (editor === "app")
        yield* run(editTopic({ ...item, topic: { title: topicName, body: manual } }));
      else yield* fs.writeFileString(file, (yield* fs.readFileString(file)) + manual);
      const frozen = yield* fs.readFileString(file);
      const members = batch.items.filter((i) => i.kind === "point");
      assert.lengthOf(members, 3);
      for (const [i, member] of members.entries()) {
        yield* run(undoChange(member));
        const remaining = members.slice(i + 1);
        const visible = remaining.length ? 1 : 0;
        const docs = (yield* state).docs;
        assert.lengthOf(docs, visible);
        assert.strictEqual((yield* run(getOverview({}))).totals.topics, visible);
        assert.lengthOf((yield* run(Knowledge.listDocuments({ query: topicName }))).docs, visible);
        assert.strictEqual((yield* run(Knowledge.prepareFeishuSync())).pending, visible);
        if (visible) {
          assert.isTrue(docs[0]!.generated!.protected);
          assert.sameMembers(
            docs[0]!.generated!.points.map((p) => p.id),
            remaining.map((p) => p.entryId),
          );
        }
        assert.strictEqual(yield* fs.readFileString(file), frozen);
        const last = (yield* run(listUpdates({ limit: 1 }))).updates[0]!;
        assert.strictEqual(last.items.find((i) => i.kind === "topic")?.reason, "已手改，未更新");
      }
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "uploads only a sanitized topic snapshot and accepts receipts for the exact library version",
  () =>
    Effect.gen(function* () {
      const { submit, run, state, folder, path, fs } = yield* topicSetup;
      const batch = yield* submit(...examples);
      const item = batch.items.find((i) => i.kind === "topic")!;
      const original = path.join(folder, item.path);
      const task = path.join(folder, ".vibeboss", "feishu-sync-task.md");
      const log = path.join(folder, ".vibeboss", "feishu-sync.jsonl");
      const snapshot = Effect.gen(function* () {
        const planned = yield* run(Knowledge.prepareFeishuSync());
        assert.strictEqual(planned.pending, 1);
        const text = yield* fs.readFileString(task);
        assert.notInclude(text, "/知识点/");
        assert.notInclude(text, item.path);
        const file = text.match(/\.vibeboss\/feishu-topics\/[a-f0-9]+\/[a-f0-9]+\.md/u)![0]!;
        const body = yield* fs.readFileString(path.join(folder, file));
        assert.notMatch(
          body,
          /vibeboss:|sources:|threadId:|quote:|messageId:|\[\[|[KT]-[\da-f-]{36}/u,
        );
        return { file, body, text };
      });
      const first = yield* snapshot;
      assert.include(first.text, topicName);
      assert.include(first.body, examples[0]!.body);
      assert.include(yield* fs.readFileString(original), "vibeboss: knowledge/v1");
      const receipt = (file: string) =>
        JSON.stringify({
          path: file,
          url: "https://example.invalid/mock",
          at: "2026-12-17T10:00:00Z",
          token: "token-1",
        }) + "\n";
      yield* submit(fieldsFor("退款时效", "改成七个工作日到账。"));
      yield* fs.writeFileString(log, receipt(first.file));
      const updated = yield* state;
      assert.strictEqual(updated.docs[0]?.feishu, "changed");
      const second = yield* snapshot;
      assert.include(second.text, "token-1");
      assert.notStrictEqual(first.file, second.file);
      assert.include(second.body, "改成七个工作日到账。");
      assert.strictEqual(yield* fs.readFileString(path.join(folder, first.file)), first.body);
      yield* fs.writeFileString(log, receipt(first.file) + receipt(second.file));
      yield* fs.rename(original, path.join(path.dirname(original), "改名.md"));
      const renamed = yield* state;
      assert.strictEqual(renamed.docs[0]?.feishu, "synced");
      assert.strictEqual((yield* run(Knowledge.prepareFeishuSync())).pending, 0);
      assert.lengthOf(renamed.docs, 1);
      yield* fs.writeFileString(log, receipt(second.file) + receipt(first.file));
      assert.strictEqual((yield* state).docs[0]?.feishu, "changed");
      yield* fs.writeFileString(
        original,
        yield* fs.readFileString(path.join(path.dirname(original), "改名.md")),
      );
      assert.strictEqual((yield* run(Knowledge.prepareFeishuSync())).pending, 0);
      assert.isEmpty((yield* state).docs);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect.each(["partial", "complete", "app edit", "external edit", "aliases only"])(
  "waits for originals, then checks topic coverage and new corrections under %s coverage",
  (coverage) =>
    Effect.gen(function* () {
      const { submit, run, state, folder, path, fs, scope, send } = yield* topicSetup;
      const file = "原始规则.md";
      const covered = coverage === "partial" ? examples.slice(0, 2) : examples;
      // Editing only an alias must also preserve coverage for paraphrased points.
      const quote = (p: (typeof examples)[number]) =>
        coverage === "aliases only" && p.title === "逾期费"
          ? "超过时限取消则收取第一晚的费用。"
          : p.body;
      const source = covered.map(quote).join("\n");
      yield* fs.writeFileString(path.join(folder, file), source);
      yield* run(
        Knowledge.organize(
          false,
          () =>
            Effect.succeed(
              JSON.stringify([
                {
                  file,
                  topic: topicName,
                  category: rate.category,
                  group: "酒店",
                  date: "2026-01-03",
                },
              ]),
            ),
          () => Effect.succeed(""),
        ),
      );
      yield* submit(...examples);
      assert.isFalse((yield* state).docs.some((d) => d.generated));
      const splitResult = yield* run(
        split(folder, () =>
          Effect.succeed(
            JSON.stringify({
              points: covered.map((p) => ({
                title: p.title,
                type: p.type,
                aliases: p.aliases,
                scope: p.scope,
                body: p.body,
                quotes: [{ quote: quote(p) }],
              })),
            }),
          ),
        ),
      );
      assert.strictEqual(splitResult.failed, 0);
      if (coverage === "partial") {
        const partial = (yield* run(Knowledge.getState())).docs;
        assert.lengthOf(partial, 2);
        assert.lengthOf(partial.find((d) => d.generated)?.generated?.points ?? [], 3);
        return;
      }
      assert.isFalse((yield* state).docs.some((d) => d.generated));
      if (coverage !== "complete") {
        const latest = (yield* run(listUpdates({ limit: 1 }))).updates[0]!.items.find(
          (i) => i.title === "逾期费",
        )!;
        const current = "逾期取消扣两晚，节假日除外。";
        const target = path.join(folder, latest.path);
        const original = examples[1]!;
        if (coverage === "external edit") {
          // Preserve both the original quote and the YAML revision.
          const text = yield* fs.readFileString(target);
          yield* fs.writeFileString(
            target,
            text.replace("\n" + original.body + "\n", "\n" + current + "\n"),
          );
        } else {
          yield* run(
            editPoint({
              ...latest,
              point: {
                ...rate,
                title: original.title,
                aliases: ["扣费"],
                body: coverage === "aliases only" ? original.body : current,
              },
            }),
          );
        }
        if (coverage === "external edit") {
          assert.isFalse((yield* state).docs.some((d) => d.generated));
          assert.strictEqual((yield* run(organizeNow({}, null))).status, "committed");
        }
        const docs = (yield* state).docs;
        const topics = docs.filter((d) => d.generated);
        assert.lengthOf(topics, coverage === "aliases only" ? 0 : 1);
        assert.strictEqual(
          yield* fs.readFileString(path.join(folder, docs.find((d) => !d.generated)!.path)),
          source,
        );
        if (coverage !== "aliases only") {
          const body = yield* fs.readFileString(path.join(folder, topics[0]!.path));
          assert.include(body, current);
          assert.notInclude(body, original.body);
          assert.include(yield* fs.readFileString(target), original.body);
        }
        return;
      }
      const newer = "逾期费改为扣两晚。";
      yield* send(newer);
      const updated = yield* run(
        organizeNow(scope, (p) => {
          const data = input(p);
          const existing = data.known.find((k) => k.title === "逾期费")!;
          assert.deepStrictEqual(existing.originals, [examples[1]!.body]);
          return Effect.succeed(
            answer(data, [
              {
                ...examples[1]!,
                body: newer,
                seeds: [data.seeds[0]!.id],
                target: existing.id,
                conflict: true,
              },
            ]),
          );
        }),
      );
      assert.strictEqual(updated.status, "committed");
      const next = yield* state;
      assert.lengthOf(next.docs, 2);
      assert.include(
        yield* fs.readFileString(path.join(folder, next.docs.find((d) => !!d.generated)!.path)),
        newer,
      );
      assert.strictEqual(
        yield* fs.readFileString(path.join(folder, next.docs.find((d) => !d.generated)!.path)),
        source,
      );
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "recovers a pending topic and its three points together and never stages uncommitted content",
  () =>
    Effect.gen(function* () {
      const { run, scope, send, folder, path, sql, fs, overview } = yield* topicSetup;
      for (const point of examples) yield* send(point.title + "规定" + point.body);
      yield* sql`CREATE TRIGGER outage BEFORE INSERT ON vibeboss_kb_files WHEN NEW.kind='topic' BEGIN SELECT RAISE(ABORT,'index interrupted'); END`;
      const result = yield* run(
        organizeNow(scope, (p) => {
          const data = input(p);
          return Effect.succeed(
            answer(
              data,
              examples.map((point, i) => ({ ...point, seeds: [data.seeds[i]!.id] })),
            ),
          );
        }),
      );
      assert.strictEqual(result.status, "failed");
      assert.strictEqual((yield* overview).pendingCount, 3);
      assert.strictEqual((yield* run(Knowledge.prepareFeishuSync())).pending, 0);
      yield* sql`DROP TRIGGER outage`;
      const [pending] = yield* sql<{
        path: string;
      }>`SELECT path FROM vibeboss_kb_changes WHERE entry_id LIKE 'T-%'`;
      const file = path.join(folder, pending!.path);
      yield* fs.remove(file);
      assert.isEmpty((yield* run(Knowledge.getState(true, true))).docs);
      assert.isFalse(yield* fs.exists(file));
      assert.strictEqual((yield* overview).pendingCount, 3);
      const finished = yield* run(organizeNow(scope, null));
      assert.strictEqual(finished.status, "committed");
      const latest = (yield* overview).lastUpdate!;
      assert.strictEqual(latest.items.length, 4);
      assert.strictEqual(latest.id, finished.updateIds[0]);
      assert.deepStrictEqual(
        yield* fs.readDirectory(path.join(folder, rate.category, "生成文档", "主题")),
        [path.basename(latest.items.find((i) => i.kind === "topic")!.path)],
      );
      assert.strictEqual((yield* run(Knowledge.prepareFeishuSync())).pending, 1);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("merges topic documents before paging and invalidates the old page after editing", () =>
  Effect.gen(function* () {
    const { submit, run, folder, path, fs } = yield* topicSetup;
    const batch = yield* submit(...examples);
    const item = batch.items.find((i) => i.kind === "topic")!;
    for (let i = 0; i < 48; i++)
      yield* fs.writeFileString(path.join(folder, "原件" + i + ".md"), "原件");
    const page = yield* run(Knowledge.getState(true, true));
    assert.strictEqual(page.summary?.total, 49);
    assert.strictEqual(page.summary?.unorganized, 48);
    assert.strictEqual(page.summary?.unsynced, 1);
    const request = { offset: 48, revision: page.summary!.revision };
    const next = yield* run(Knowledge.listDocuments(request));
    assert.strictEqual(next.docs[0]?.generated?.id, item.entryId);
    yield* run(editTopic({ ...item, topic: { title: "我的规则", body: "手改后的正文。" } }));
    assert.strictEqual((yield* run(Knowledge.listDocuments(request))).offset, 0);
    const found = yield* run(Knowledge.listDocuments({ query: "我的规则" }));
    assert.strictEqual(found.docs[0]?.path, item.path);
    assert.strictEqual(found.docs[0]?.generated?.protected, true);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "only charges the owner of a failed recovery while an independent conversation can publish",
  () =>
    Effect.gen(function* () {
      const { run, send, select, sql, peer, overview } = yield* setup;
      yield* select(true, null, peer.id, true);
      yield* send("取消率改按入住日计算。");
      yield* send("乙的退款按原路退回。", { threadId: peer.id });
      yield* TestClock.adjust("30 minutes");
      const calls: string[] = [];
      const process = yield* makeRound((p) => {
        const data = input(p);
        const s = data.seeds[0]!;
        calls.push(s.text);
        return s.text.startsWith("乙")
          ? Effect.succeed(
              answer(data, [
                { ...rate, title: "退款路径", aliases: [], body: "原路退回。", seeds: [s.id] },
              ]),
            )
          : single(p);
      });
      yield* sql`CREATE TRIGGER outage BEFORE INSERT ON vibeboss_kb_files WHEN NEW.title='取消率' BEGIN SELECT RAISE(ABORT,'one row only'); END`;
      const due = yield* poll();
      yield* run(process([...due].sort((a, b) => a.thread_id.localeCompare(b.thread_id))));
      assert.deepStrictEqual(calls, ["取消率改按入住日计算。", "乙的退款按原路退回。"]);
      assert.deepStrictEqual(yield* sql`SELECT thread_id,attempts FROM vibeboss_kb_schedule`, [
        { thread_id: "business", attempts: 1 },
      ]);
      assert.strictEqual((yield* run(getOverview({ threadId: peer.id }))).pendingCount, 0);
      yield* TestClock.adjust("10 minutes");
      yield* run(process(yield* poll()));
      assert.deepStrictEqual(yield* sql`SELECT attempts FROM vibeboss_kb_schedule`, [
        { attempts: 2 },
      ]);
      yield* sql`DROP TRIGGER outage`;
      yield* TestClock.adjust("30 minutes");
      yield* run(process(yield* poll()));
      assert.strictEqual((yield* overview).pendingCount, 0);
      assert.lengthOf(calls, 2);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("retries valid new input when a deferred excerpt expires during generation", () =>
  Effect.gen(function* () {
    const { run, send, select, overview, scope } = yield* setup;
    yield* select(true);
    yield* send("取消率口径待定。");
    yield* run(organizeNow(scope, (p) => Effect.succeed(answer(input(p), [], ["deferred"]))));
    yield* TestClock.adjust(7 * 86400000 - 31 * 60000);
    const fresh = "取消率按入住日计算。";
    yield* send(fresh);
    yield* TestClock.adjust("30 minutes");
    const started = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const calls: string[][] = [];
    const process = yield* makeRound((p) =>
      Effect.gen(function* () {
        const data = input(p);
        calls.push(data.seeds.map((s) => s.text));
        if (data.seeds.length === 1) return yield* single(p);
        yield* Deferred.succeed(started, undefined);
        yield* Deferred.await(gate);
        return answer(data, [{ ...rate, seeds: [data.seeds[1]!.id] }], ["other", "business"]);
      }),
    );
    const tick = run(poll().pipe(Effect.flatMap(process)));
    const task = yield* tick.pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* TestClock.adjust("1 minute");
    yield* poll();
    yield* Deferred.succeed(gate, undefined);
    yield* Fiber.join(task);
    assert.strictEqual((yield* overview).pendingCount, 1);
    yield* TestClock.adjust("1 minute");
    yield* tick;
    assert.deepStrictEqual(calls, [["取消率口径待定。", fresh], [fresh]]);
    assert.strictEqual((yield* overview).pendingCount, 0);
    assert.strictEqual((yield* overview).lastUpdate?.notice, "知识库已更新 1 项");
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);
it.effect("does not charge a preflight library error before calling the model", () =>
  Effect.gen(function* () {
    const { run, send, select, sql, overview } = yield* setup;
    yield* select(true);
    yield* send("取消率改按入住日计算。");
    yield* TestClock.adjust("30 minutes");
    let calls = 0;
    const round = yield* makeRound((p) => {
      calls++;
      return single(p);
    });
    const tick = run(poll().pipe(Effect.flatMap(round)));
    yield* sql`ALTER TABLE vibeboss_kb_topics RENAME TO unavailable`;
    yield* tick;
    assert.strictEqual(calls, 0);
    assert.deepStrictEqual(yield* sql`SELECT attempts FROM vibeboss_kb_schedule`, [
      { attempts: 0 },
    ]);
    yield* sql`ALTER TABLE unavailable RENAME TO vibeboss_kb_topics`;
    yield* TestClock.adjust("1 minute");
    yield* tick;
    assert.strictEqual(calls, 1);
    assert.strictEqual((yield* overview).pendingCount, 0);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

const policy = { ...rate, type: "规则", title: "担保扣款", aliases: [], body: "逾期扣首晚。" };
const confirm = (prompt: string) => {
  const data = input(prompt);
  const [ai, user] = data.seeds;
  return Effect.succeed(
    answer(
      data,
      [{ ...policy, seeds: [ai!.id], confirmedBy: user!.id }],
      ["business", "confirmation"],
    ),
  );
};

it.effect(
  "publishes a confirmed rule with both quotations and labels search and turn context",
  () =>
    Effect.gen(function* () {
      const { run, scope, send, reply, select, updates, fs, path, folder, overview } = yield* setup;
      yield* select(true);
      yield* send("好");
      yield* reply(policy.body, { noise: true });
      const confirmation = "对，就按这个";
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* send(confirmation);
      const result = yield* run(organizeNow(scope, confirm));
      assert.strictEqual(result.status, "committed");
      const history = yield* updates;
      assert.isTrue(isKnowledgeUpdates(history));
      const item = history.updates[0]!.items[0]!;
      assert.strictEqual(item.origin, "confirmed_ai");
      assert.strictEqual(item.confirmedAt, at);
      assert.deepStrictEqual((yield* overview).lastUpdate?.items[0], item);
      const detail = yield* run(getChange(item));
      assert.isTrue(isChange(detail));
      assert.deepStrictEqual(detail.after?.sources, [
        {
          kind: "conversation",
          role: "assistant",
          threadId: scope.threadId,
          messageId: "a-1",
          quote: policy.body,
          confirmedBy: "m-2",
          confirmedAt: at,
        },
        {
          kind: "conversation",
          role: "user",
          threadId: scope.threadId,
          messageId: "m-2",
          quote: confirmation,
        },
      ]);
      const text = yield* fs.readFileString(path.join(folder, item.path));
      assert.deepStrictEqual(parseGenerated(text)?.header.sources, detail.after?.sources);
      assert.isNull(parseGenerated(text.replace("confirmedBy: m-2", "confirmedBy: missing")));
      const [hit] = (yield* run(searchPassages(policy.title, 5, null))).results;
      assert.include(hit!.cite, "AI 结论，已确认");
      const grant = yield* run(Seeds.threadAccess(scope.threadId));
      const groups = yield* run(candidates(grant!, policy.title, "", false));
      const packed = pack(groups, new Map(), 1600, 6400);
      assert.include(packed.note, "AI 结论，已确认");
      assert.isEmpty(pack(groups, new Map(), packed.note.length - 1, 6400).note);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "keeps an unanswered rule idle across a topic switch and expires it after seven days",
  () =>
    Effect.gen(function* () {
      const { run, scope, send, reply, select, overview, updates, sql } = yield* setup;
      yield* select(true);
      yield* send("好");
      yield* reply(policy.body, { unphased: true });
      assert.strictEqual((yield* overview).deferredCount, 1);
      assert.strictEqual((yield* run(organizeNow(scope, null))).status, "empty");
      assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_schedule`);
      yield* send("明天开会吗？");
      const result = yield* run(
        organizeNow(scope, (prompt) =>
          Effect.succeed(answer(input(prompt), [], ["deferred", "other"])),
        ),
      );
      assert.strictEqual(result.status, "committed");
      assert.isEmpty((yield* updates).updates[0]!.items);
      assert.isEmpty((yield* run(searchPassages(policy.title, 5, null))).results);
      yield* TestClock.adjust("7 days");
      yield* poll();
      assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_seeds`);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("keeps only the owner's correction when an AI rule is refuted", () =>
  Effect.gen(function* () {
    const { run, scope, send, reply, select, updates } = yield* setup;
    yield* select(true);
    yield* send("好");
    yield* reply(policy.body);
    const correction = "不对，逾期扣两晚。";
    yield* send(correction);
    yield* run(
      organizeNow(scope, (prompt) => {
        const data = input(prompt);
        return Effect.succeed(
          answer(
            data,
            [{ ...policy, body: "逾期扣两晚。", seeds: [data.seeds[1]!.id] }],
            ["superseded", "business"],
          ),
        );
      }),
    );
    const item = (yield* updates).updates[0]!.items[0]!;
    assert.strictEqual(item.origin, "user");
    const detail = yield* run(getChange(item));
    assert.strictEqual(detail.after?.body, "逾期扣两晚。");
    assert.deepStrictEqual(
      detail.after?.sources.map((s) => s.kind === "conversation" && s.quote),
      [correction],
    );
    assert.include((yield* run(searchPassages(policy.title, 5, null))).results[0]!.cite, "你说的");
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("combines several turns into a principle only after the last AI claim is confirmed", () =>
  Effect.gen(function* () {
    const { run, scope, send, reply, select, updates } = yield* setup;
    yield* select(true);
    yield* send("好");
    yield* reply("酒店按入住日释放库存。");
    yield* send("那取消率也应该跟着库存统计吗？");
    yield* reply("按入住日计算取消率才对应实际释放的库存。");
    yield* send("对，就是这个原因");
    const organize = (index: number) =>
      run(
        organizeNow(scope, (prompt) => {
          const data = input(prompt);
          assert.deepStrictEqual(
            data.seeds.map((s) => s.role),
            ["assistant", "user", "assistant", "user"],
          );
          const [first, , last] = data.seeds;
          return Effect.succeed(
            answer(
              data,
              [
                {
                  ...rate,
                  type: "原理",
                  body: last!.text,
                  seeds: [first!.id, last!.id],
                  confirmedBy: data.seeds[index]!.id,
                },
              ],
              [
                "business",
                index === 1 ? "confirmation" : "other",
                "business",
                index === 3 ? "confirmation" : "other",
              ],
            ),
          );
        }),
      );
    assert.strictEqual((yield* organize(1)).status, "failed");
    assert.strictEqual((yield* organize(3)).status, "committed");
    const item = (yield* updates).updates[0]!.items[0]!;
    const detail = yield* run(getChange(item));
    assert.strictEqual(detail.after?.type, "原理");
    assert.deepStrictEqual(
      detail.after?.sources.map((s) => s.kind === "conversation" && s.messageId),
      ["a-1", "a-2", "m-3"],
    );
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("does not promote general knowledge on 懂了 or a request to continue", () =>
  Effect.gen(function* () {
    const { run, scope, send, reply, select, updates, overview } = yield* setup;
    yield* select(true);
    yield* send("好");
    yield* reply("百分比就是比值乘以百分之一百。");
    for (const text of ["懂了", "好", "继续"]) yield* send(text);
    assert.strictEqual((yield* overview).deferredCount, 1);
    assert.strictEqual((yield* run(organizeNow(scope, null))).status, "empty");
    assert.isEmpty((yield* updates).updates);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "rejects AI-only evidence and a bare confirmation offered as a fact, keeping both seeds",
  () =>
    Effect.gen(function* () {
      const { run, scope, send, reply, select, updates, sql } = yield* setup;
      yield* select(true);
      yield* send("好");
      yield* reply(policy.body);
      yield* send("对");
      for (const index of [0, 1]) {
        const failure = yield* run(
          organizeNow(scope, (prompt) => {
            const data = input(prompt);
            return Effect.succeed(
              answer(
                data,
                [{ ...policy, seeds: [data.seeds[index]!.id] }],
                index ? ["other", "business"] : ["business", "other"],
              ),
            );
          }),
        );
        assert.strictEqual(failure.status, "failed");
      }
      assert.isEmpty((yield* updates).updates);
      assert.lengthOf(yield* sql`SELECT seq FROM vibeboss_kb_seeds`, 2);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("ignores child threads, guests, imports, interrupted and failed runs", () =>
  Effect.gen(function* () {
    const { thread, send, reply, select, sql } = yield* setup;
    const sink = yield* EventSinkV2;
    const child = makeThread(ThreadId.make("child"), yield* DateTime.now, {
      projectId: thread.projectId,
      lineage: {
        rootThreadId: thread.id,
        parentThreadId: thread.id,
        relationshipToParent: "subagent",
      },
    });
    yield* sink.write({ events: [threadCreatedEvent("child-created", child)] });
    yield* select(true);
    yield* select(true, null, child.id);
    yield* send("子会话的提问。", { threadId: child.id });
    yield* reply("子会话的回答。", { threadId: child.id });
    yield* send("转发。", { senderThreadId: child.id });
    yield* reply("访客的回复。");
    yield* send("导入。", {}, "thread.import");
    yield* reply("导入的回答。");
    for (const status of ["interrupted", "failed"] as const) {
      yield* send("好");
      yield* reply("已停止。", { status });
    }
    assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_seeds`);
    assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_reply_grants`);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("requires permission at dispatch and completion and cannot replay a revoked reply", () =>
  Effect.gen(function* () {
    const { send, reply, select, sql, run, scope } = yield* setup;
    const sink = yield* EventSinkV2;
    yield* select(false);
    yield* send("开关没开。");
    yield* select(true);
    yield* reply("发出时没有权限。");
    yield* send("好");
    yield* select(false);
    const revoked = yield* reply("完成时没有权限。");
    yield* select(true, ["业务知识"]);
    yield* sink.write({ events: [runEvent("repeated", "run.updated", revoked)] });
    assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_seeds`);
    yield* send("好");
    yield* select(true);
    const completed = yield* reply(policy.body);
    yield* sink.write({ events: [runEvent("checkpoint", "run.updated", completed)] });
    const grant = yield* run(Seeds.threadAccess(scope.threadId));
    const seeds = yield* run(Seeds.pending(grant!.library));
    assert.deepStrictEqual(
      seeds.map((s) => [s.role, s.text, s.categories]),
      [["assistant", policy.body, ["业务知识"]]],
    );
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect.each(["OK", "完全正确", "OK，没问题"])(
  "undo excludes the original rule without blocking %s on a different rule",
  (term) =>
    Effect.gen(function* () {
      const { send, reply, select, run, scope, updates, sql } = yield* setup;
      yield* select(true);
      const agree = (body: string) =>
        Effect.gen(function* () {
          yield* send("好");
          yield* reply(body);
          yield* send(term);
          const result = yield* run(
            organizeNow(scope, (prompt) => {
              const data = input(prompt);
              return Effect.succeed(
                answer(
                  data,
                  [{ ...policy, body, seeds: [data.seeds[0]!.id], confirmedBy: data.seeds[1]!.id }],
                  ["business", "confirmation"],
                ),
              );
            }),
          );
          assert.strictEqual(result.status, "committed");
          return (yield* updates).updates[0]!.items;
        });
      const [item] = yield* agree(policy.body);
      yield* run(undoChange(item!));
      assert.lengthOf(yield* sql`SELECT DISTINCT quote_digest FROM vibeboss_kb_exclusions`, 1);
      assert.isEmpty(yield* agree(policy.body));
      assert.isEmpty(yield* sql`SELECT * FROM vibeboss_kb_seeds`);
      const other = "节假日只扣两晚。";
      const [next] = yield* agree(other);
      assert.strictEqual((yield* run(getChange(next!))).after?.body, other);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("moves a reply and every sentence of its owner message across the batch boundary", () =>
  Effect.gen(function* () {
    const { send, reply, select, run, scope, updates } = yield* setup;
    yield* select(true);
    for (const letter of ["甲", "乙", "丙"]) yield* send(letter.repeat(1900));
    yield* reply(policy.body.padEnd(1875, "例"));
    yield* send("我看完了。对，就按这个。");
    const calls: Input[] = [];
    const result = yield* run(
      organizeNow(scope, (prompt) => {
        const data = input(prompt);
        calls.push(data);
        const ai = data.seeds.find((s) => s.role === "assistant");
        const owner = data.seeds.find((s) => s.text === "对，就按这个。");
        return Effect.succeed(
          answer(
            data,
            ai && owner ? [{ ...policy, seeds: [ai.id], confirmedBy: owner.id }] : [],
            data.seeds.map((s) =>
              s === ai && owner
                ? "business"
                : s === owner && ai
                  ? "confirmation"
                  : s.role === "assistant"
                    ? "deferred"
                    : "other",
            ),
          ),
        );
      }),
    );
    assert.strictEqual(result.status, "committed");
    assert.deepStrictEqual(
      calls.map((c) => c.seeds.map((s) => s.text.length)),
      [
        [1900, 1900, 1900],
        [1000, 875, 5, 7],
      ],
    );
    const item = (yield* updates).updates[0]!.items[0]!;
    assert.strictEqual(item.origin, "confirmed_ai");
    assert.strictEqual((yield* run(getChange(item))).after?.sources.at(-1)?.kind, "conversation");
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "defers an oversized pair intact without sending a partial prompt or blocking the next message",
  () =>
    Effect.gen(function* () {
      const { send, reply, run, select, scope, overview } = yield* setup;
      yield* select(true);
      yield* send("好");
      yield* reply(policy.body.padEnd(3000, "例"));
      yield* send("甲".repeat(5400) + "。对。");
      yield* send("取消率按入住日计算。");
      const result = yield* run(
        organizeNow(scope, (prompt) => {
          assert.deepStrictEqual(
            input(prompt).seeds.map((s) => s.text),
            ["取消率按入住日计算。"],
          );
          return single(prompt);
        }),
      );
      assert.strictEqual(result.status, "committed");
      assert.strictEqual((yield* overview).deferredCount, 7);
      assert.strictEqual((yield* overview).totals.points, 1);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("moves an entire reply at the 8000-character batch boundary with its confirmation", () =>
  Effect.gen(function* () {
    const { send, reply, select, run, scope, updates } = yield* setup;
    yield* select(true);
    for (const letter of ["甲", "乙", "丙"]) yield* send(letter.repeat(1900));
    yield* reply(policy.body.padEnd(1930, "例"));
    yield* send("对");
    const calls: Input[] = [];
    const result = yield* run(
      organizeNow(scope, (prompt) => {
        const data = input(prompt);
        calls.push(data);
        if (calls.length === 1)
          return Effect.succeed(
            answer(
              data,
              [],
              data.seeds.map(() => "other"),
            ),
          );
        return Effect.succeed(
          answer(
            data,
            [{ ...policy, seeds: [data.seeds[0]!.id], confirmedBy: data.seeds[2]!.id }],
            ["business", "other", "confirmation"],
          ),
        );
      }),
    );
    assert.strictEqual(result.status, "committed");
    assert.deepStrictEqual(
      calls.map((c) => c.seeds.map((s) => s.role)),
      [
        ["user", "user", "user"],
        ["assistant", "assistant", "user"],
      ],
    );
    assert.strictEqual((yield* updates).updates[0]!.items[0]!.origin, "confirmed_ai");
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect("rejects 完全正确 as sole evidence for an invented owner fact", () =>
  Effect.gen(function* () {
    const { run, scope, send, select, updates } = yield* setup;
    yield* select(true);
    yield* send("完全正确");
    const result = yield* run(
      organizeNow(scope, (prompt) => {
        const data = input(prompt);
        return Effect.succeed(answer(data, [{ ...policy, seeds: [data.seeds[0]!.id] }]));
      }),
    );
    assert.strictEqual(result.status, "failed");
    assert.isEmpty((yield* updates).updates);
    assert.isEmpty((yield* run(searchPassages(policy.title, 5, null))).results);
  }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);

it.effect(
  "caps replies at 3000, defers general reactions until a specific confirmation arrives",
  () =>
    Effect.gen(function* () {
      const { send, reply, select, run, scope, updates, overview } = yield* setup;
      yield* select(true);
      yield* send("好");
      yield* reply(policy.body.padEnd(3000, "例") + "节假日只扣两晚。".padEnd(100, "末"));
      const organize = run(
        organizeNow(scope, (prompt) => {
          const data = input(prompt);
          const ai = data.seeds.filter((s) => s.role === "assistant");
          assert.deepStrictEqual(
            ai.map((s) => [s.text.length, s.truncated]),
            [
              [1000, true],
              [1000, true],
              [1000, true],
            ],
          );
          const confirmation = data.seeds.at(-1)!;
          return Effect.succeed(
            answer(
              data,
              [{ ...policy, seeds: [ai[0]!.id], confirmedBy: confirmation.id }],
              data.seeds.map((s) =>
                s === ai[0] ? "business" : s === confirmation ? "confirmation" : "other",
              ),
            ),
          );
        }),
      );
      for (const term of ["对", "完全正确", "OK，没问题", "确认节假日只扣两晚。"]) {
        yield* send(term);
        const result = yield* organize;
        assert.strictEqual(result.failedCount, 0);
        const state = yield* overview;
        assert.strictEqual(state.totals.points, 0);
        assert.strictEqual(state.pendingCount, 0);
        assert.strictEqual(state.deferredCount, 3);
        assert.isEmpty((yield* updates).updates[0]!.items);
        assert.strictEqual((yield* run(organizeNow(scope, null))).status, "empty");
      }
      yield* send("我确认担保订单逾期扣首晚。");
      assert.strictEqual((yield* organize).status, "committed");
      assert.strictEqual((yield* updates).updates[0]!.truncatedReplies, 1);
    }).pipe(Effect.scoped, services, Effect.provide(NodeServices.layer)),
);
